/**
 * B3 建议应用核心（内部模块，非 "use server"——断言与应用逻辑不得成为可直调 RPC 端点）。
 *
 * 2026-12-23 回归修复（P1-01 / P2-6 / P2-8）：
 * - 事项责任记录只由现行数据库触发器（lawlink_assign_work）建立——此前应用层
 *   以 raw SQL 写入 workKind/targetId/matterId 等当前表结构不存在的列，确认开庭/
 *   期限必撞 42703 整批回滚；触发器已按程序主办/案件主办落责任并通知承接。
 * - 幂等守卫从「来件级 generatedHearingId/generatedDeadlineId」改为「按事项身份
 *   （日期+时刻+标题）复用」：同一来件可以有多项开庭/期限，完全重复的事项复用
 *   已生成记录，每条已采纳建议经 targetType/targetId 关联实际生成的记录。
 * - 程序归属按文书案号匹配（lib/sms/procedure-match），歧义时由律师显式指定，
 *   不再默认取排序第一的代理程序。
 */
import { updateExistingHearing, type ReviewInstruction } from "./hearing-review";
import { Prisma, type SmsSuggestion } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { assertMatterWritable } from "@/lib/archive/guard";
import { recordTimelineEvent } from "@/server/timeline/record";
import { noticeTime,parseNoticeTime } from "@/lib/sms/event-time";
import { matchProceduresByCaseNumber,canInferProcedure } from "@/lib/sms/procedure-match";
import {
  buildSmsSourceKey,
  serviceEventMetaSchema,
  type ServiceEventDocType,
  type ServiceEventMeta,
  type ServiceEventSubject
} from "@/lib/service-events/vocab";
import {
  parseServiceEventMeta,
  loadProcedureContext,notifyDraftReviewTx,
  previewCandidatesData,
  registerServiceEventTx,
  type RegisterEventResult
} from "@/server/events/core";

export type SuggestionRow = SmsSuggestion & {
  sms: { id: string; receivedById: string; matchedMatterId: string | null; generatedHearingId: string | null; generatedDeadlineId: string | null };
};

export type ApplyActor = { id: string; role: string };

export type ApplyResult = { matterId?: string; hearingId?: string; deadlineId?: string; reused?: boolean };

/** 单条建议的正式应用（事务内；调用方已做对象级权限）。返回触达案件与新建/复用的 Hearing/Deadline id。 */
export async function applySuggestionCore(
  tx: Prisma.TransactionClient,
  row: SuggestionRow,
  opts: { actor: ApplyActor; procedureId?: string; review?:ReviewInstruction }
): Promise<ApplyResult | undefined> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const guard = { actor: opts.actor, db: tx };

  if (row.kind === "DOC_TYPE") return undefined; // 展示类：分析时已落 file.docType（登记即采纳，不进待确认）

  if (row.kind === "MATTER_MATCH") {
    if (!row.targetId) throw new ActionError("匹配建议缺少目标案件");
    const current = await tx.smsMessage.findUnique({ where: { id: row.smsId }, select: { matchedMatterId: true } });
    if (current?.matchedMatterId && current.matchedMatterId !== row.targetId) {
      throw new ActionError("来件已关联其他案件，请先核对归属");
    }
    // 内层复核与外层 assertCanHandleMatter 同口径（须本人经办），归档拦截由 guard 承担
    await assertMatterWritable(row.targetId, guard);
    await tx.smsMessage.update({ where: { id: row.smsId }, data: { matchedMatterId: row.targetId, matchedBy: "MANUAL" } });
    return { matterId: row.targetId };
  }

  // 归属与事实在事务内重读——同批「先确认归属、后应用事项」时事务外快照仍是 null 会误拒
  const smsNow = await tx.smsMessage.findUnique({
    where: { id: row.smsId },
    select: { matchedMatterId: true, generatedHearingId: true, generatedDeadlineId: true, parsedJson: true }
  });
  const matterId = smsNow?.matchedMatterId ?? null;
  if (!matterId) throw new ActionError("请先确认来件归属案件，再应用档案修正与事项建议");
  await assertMatterWritable(matterId, guard);

  if (row.kind === "FIELD_CHANGE") {
    if (!row.targetId || !row.fieldKey || !row.suggestedValue) throw new ActionError("字段建议不完整");
    const proc = await tx.matterProcedure.findUnique({ where: { id: row.targetId }, select: { matterId: true, caseNumber: true, handlingAgency: true } });
    if (!proc || proc.matterId !== matterId) throw new ActionError("目标程序不再属于本案，请刷新");
    if (!["caseNumber", "handlingAgency"].includes(row.fieldKey)) throw new ActionError(`不支持自动修正字段：${row.fieldKey}`);
    // 复核建议时原值——律师手工改过的案号/法院不被静默覆盖；建议值已生效时跳过（同字段多条建议不互相顶死）
    const current = (row.fieldKey === "caseNumber" ? proc.caseNumber : proc.handlingAgency) ?? "";
    if (current === row.suggestedValue) return { matterId };
    if (current !== (row.currentValue ?? "")) {
      const label = row.fieldKey === "caseNumber" ? "案号" : "法院";
      throw new ActionError(`程序${label}在建议生成后已被修改（现为「${current || "空"}」），请重新检索生成建议`);
    }
    await tx.matterProcedure.update({ where: { id: row.targetId }, data: { [row.fieldKey]: row.suggestedValue } });
    await recordTimelineEvent(tx, { matterId, eventType: "PROCEDURE_UPDATED", title: `来件确认修正：${row.fieldKey === "caseNumber" ? "案号" : "法院"} → ${row.suggestedValue}`, occurredAt: new Date(), refType: "SmsSuggestion", refId: row.id });
    return { matterId };
  }

  if (row.kind === "HEARING" || row.kind === "DEADLINE") {
    const isHearing = row.kind === "HEARING";
    const title = String(payload.title ?? (isHearing ? "法院文书开庭" : "法院文书期限"));

    const caseNumbers = payloadCaseNumbers(payload, smsNow?.parsedJson);
    const procedureId = await resolveEventProcedure(tx, matterId, caseNumbers, opts.procedureId);
    if(opts.review && opts.review.mode!=="NEW") {
      if(!isHearing)throw new ActionError("只有开庭建议可以关联原场次");
      const result=await updateExistingHearing(tx,{review:opts.review,userId:opts.actor.id,matterId,procedureId,smsId:row.smsId});
      if(!smsNow?.generatedHearingId)await tx.smsMessage.update({where:{id:row.smsId},data:{generatedHearingId:result.hearingId}});
      return result;
    }
    const {at:when,day,time} = noticeTime(row.kind,payload);
    const reusedId = await findReusableEvent(tx,row,procedureId,isHearing,when,title);
    if (reusedId) return {matterId,...(isHearing?{hearingId:reusedId}:{deadlineId:reusedId}),reused:true};

    if (isHearing) {
      if (!opts.review && /改期|变更|取消|延期|另行通知/.test(title+" "+String(payload.note??""))) {
        throw new ActionError("疑似变更通知，请明确选择场次和处理方式");
      }
      const hearing = await tx.hearing.create({
        data: { procedureId, title, startsAt: when, room: payload.room ? String(payload.room).slice(0, 200) : null, notes: payload.note ? String(payload.note).slice(0,500) : null }
      });
      // 责任记录由 Hearing_responsibility_create 触发器建立（含有效责任人校验与承接通知）
      if (!smsNow?.generatedHearingId) {
        await tx.smsMessage.update({ where: { id: row.smsId }, data: { generatedHearingId: hearing.id } });
      }
      await recordTimelineEvent(tx, { matterId, eventType: "HEARING_ADDED", title: `来件确认登记开庭：${payload.title ?? ""}`, occurredAt: new Date(), refType: "Hearing", refId: hearing.id });
      return { matterId, hearingId: hearing.id };
    }

    const deadline = await tx.deadline.create({
      data: { procedureId, title, category: "CUSTOM", dueAt: when, confirmStatus:"PENDING",
        basis: `法院来件 · ${day} ${time||"仅日期，未列时刻"} · ${row.sourceExcerpt || "请核对原件"}`,
        calc: {smsId:row.smsId,suggestionId:row.id,fileId:row.fileId,explicitTime:time||null,sourcePage:row.sourcePage} }
    });
    await notifyDraftReviewTx(tx,await loadProcedureContext(tx,procedureId),deadline.id,title,day,["来件建议待核对原文"]);
    if (!smsNow?.generatedDeadlineId) {
      await tx.smsMessage.update({ where: { id: row.smsId }, data: { generatedDeadlineId: deadline.id } });
    }
    await recordTimelineEvent(tx, { matterId, eventType: "DEADLINE_ADDED", title: `来件生成待核期限：${payload.title ?? ""}`, occurredAt: new Date(), refType: "Deadline", refId: deadline.id });
    return { matterId, deadlineId: deadline.id };
  }

  throw new ActionError(`未知建议类型：${row.kind}`);
}

/** 文书案号：优先事项载荷（分析时随事项落库），回退短信解析结果 */
function payloadCaseNumbers(payload: Record<string, unknown>, parsedJson: Prisma.JsonValue | null | undefined): string[] {
  const fromPayload = Array.isArray(payload.caseNumbers) ? (payload.caseNumbers as unknown[]).filter((v): v is string => typeof v === "string") : [];
  if (fromPayload.length) return fromPayload;
  const parsed = (parsedJson ?? {}) as Record<string, unknown>;
  return Array.isArray(parsed.caseNumbers) ? (parsed.caseNumbers as unknown[]).filter((v): v is string => typeof v === "string") : [];
}

/**
 * 程序归属：律师显式指定优先（须属本案且在代理）；否则按案号唯一命中；
 * 零命中且仅一个代理程序时用该程序；其余歧义交律师指定（P2-8）。
 */
export async function resolveEventProcedure(
  tx: Prisma.TransactionClient,
  matterId: string,
  caseNumbers: string[],
  explicitProcedureId?: string
): Promise<string> {
  const procs = await tx.matterProcedure.findMany({
    where: { matterId, engagement: "ENGAGED", status:{not:"CONCLUDED"} },
    orderBy: { order: "asc" },
    select: { id: true, caseNumber: true }
  });
  if (!procs.length) throw new ActionError("本案还没有代理程序，请先建立程序再确认事项建议");
  if (explicitProcedureId) {
    if (!procs.some((p) => p.id === explicitProcedureId)) throw new ActionError("指定的程序不属于本案或已解除代理，请刷新后重选");
    return explicitProcedureId;
  }
  const matched = matchProceduresByCaseNumber(procs, caseNumbers);
  if (matched.length === 1) return matched[0].id;
  if (canInferProcedure(procs,caseNumbers)) return procs[0].id;
  throw new ActionError(matched.length > 1
    ? "文书案号对应多个代理程序，请为该事项指定程序后确认"
    : "无法按案号确定代理程序，请为该事项指定程序后确认");
}

/** 同一收件、同一附件、同一程序和义务才可复用。旧首条指针本身不证明事项相同。 */
async function findReusableEvent(tx:Prisma.TransactionClient,row:SuggestionRow,procedureId:string,
  isHearing:boolean,when:Date,title:string):Promise<string|null> {
  const siblings=await tx.smsSuggestion.findMany({
    where:{smsId:row.smsId,fileId:row.fileId,kind:row.kind,status:"ACCEPTED",
      targetType:isHearing?"Hearing":"Deadline",targetId:{not:null},id:{not:row.id}},
    select:{targetId:true,payload:true}
  });
  const payload=(row.payload??{}) as Record<string,unknown>;
  for(const other of siblings){
    const old=(other.payload??{}) as Record<string,unknown>;
    if(!other.targetId || ["dateText","timeText","title","note","room","subject"].some(k=>(old[k]??"")!==(payload[k]??"")))continue;
    const rec=isHearing?await tx.hearing.findUnique({where:{id:other.targetId},select:{id:true,startsAt:true,title:true,procedureId:true,responsibility:{select:{state:true}}}})
      :await tx.deadline.findUnique({where:{id:other.targetId},select:{id:true,dueAt:true,completed:true,title:true,procedureId:true,responsibility:{select:{state:true}}}});
    if(!rec || rec.procedureId!==procedureId || rec.title!==title || rec.responsibility?.state!=="OPEN")continue;
    if("completed" in rec && rec.completed)continue;
    if(+("startsAt" in rec?rec.startsAt:rec.dueAt)===+when)return rec.id;
  }
  return null;
}

export const parseDateTime=parseNoticeTime;

function parseSmsMetaOrNull(value: unknown): ServiceEventMeta | null {
  const r = serviceEventMetaSchema.safeParse(value);
  return r.success ? r.data : null;
}

/** 由文书分类 / 短信文本推断文种（仅作默认候选，由律师核对） */
export function inferServiceDocTypeFromSms(
  docTypeOrText: string | null | undefined,
  smsType?: string | null
): ServiceEventDocType {
  const t = (docTypeOrText ?? "").trim();
  if (/执行异议裁定/.test(t)) return "ENFORCEMENT_OBJECTION_RULING";
  if (/撤销.*仲裁|撤裁裁定/.test(t)) return "SET_ASIDE_RULING";
  if (/支付令/.test(t)) return "PAYMENT_ORDER";
  if (/仲裁裁决/.test(t)) return "AWARD";
  if (/上诉状/.test(t)) return "APPEAL_COPY";
  if (/起诉状/.test(t)) return "COMPLAINT_COPY";
  if (/举证通知/.test(t)) return "EVIDENCE_NOTICE";
  if (/裁定书|裁定/.test(t)) return "RULING";
  if (/判决书|判决/.test(t)) return "JUDGMENT";
  if (smsType === "JUDGMENT_NOTICE") return "JUDGMENT";
  if (smsType === "EVIDENCE_SUBMIT") return "EVIDENCE_NOTICE";
  return "OTHER";
}

export type RegisterSmsServiceEventInput = {
  smsId: string;
  actor: ApplyActor;
  procedureId?: string;
  fileId?: string | null;
  suggestionId?: string | null;
  docType?: ServiceEventDocType;
  subject: ServiceEventSubject;
  servedDate?: string | null;
  signedAt?: Date | null;
  sourcePage?: number | null;
  sourceExcerpt?: string | null;
  receiptRef?: string | null;
  notes?: string | null;
  procedureNote?: string | null;
  resolution?: string;
  ruleIds?: string[];
  /** 调用方是否具备材料读权限（无权限时不关联已入卷 documentId） */
  canLinkDocument?: boolean;
};

/**
 * 法院短信来源登记文书送达事件：
 * - 记录来件（smsId）、附件（smsFileId/documentId）、建议（suggestionId）及原文位置（sourcePage/sourceExcerpt）；
 * - 短信及下载时间仅作线索（verification=UNVERIFIED），草稿一律 PENDING；
 * - 按案号解析程序，歧义时须律师显式指定（resolveEventProcedure）；
 * - 来源明细键防重，跨源同文同人提示合并。
 */
export async function registerSmsServiceEventCore(
  tx: Prisma.TransactionClient,
  input: RegisterSmsServiceEventInput
): Promise<RegisterEventResult & { clueUsed: boolean }> {
  const sms = await tx.smsMessage.findUnique({
    where: { id: input.smsId },
    select: {
      id: true,
      matchedMatterId: true,
      smsType: true,
      rawText: true,
      receivedAt: true,
      parsedJson: true
    }
  });
  if (!sms) throw new ActionError("法院短信不存在");
  if (!sms.matchedMatterId) throw new ActionError("请先确认来件归属案件后再登记文书送达");
  const matterId = sms.matchedMatterId;
  await assertMatterWritable(matterId, { actor: input.actor, db: tx });

  const file = input.fileId
    ? await tx.smsInboundFile.findUnique({
        where: { id: input.fileId },
        select: {
          id: true,
          smsId: true,
          documentId: true,
          docType: true,
          originalName: true,
          displayName: true,
          downloadedAt: true
        }
      })
    : null;
  if (input.fileId && (!file || file.smsId !== sms.id)) {
    throw new ActionError("关联的来件附件不存在或不属于本条短信");
  }

  const suggestion = input.suggestionId
    ? await tx.smsSuggestion.findUnique({
        where: { id: input.suggestionId },
        select: {
          id: true,
          smsId: true,
          fileId: true,
          sourcePage: true,
          sourceExcerpt: true,
          suggestedValue: true,
          payload: true
        }
      })
    : null;
  if (input.suggestionId && (!suggestion || suggestion.smsId !== sms.id || (file && suggestion.fileId!==file.id))) {
    throw new ActionError("关联的整理建议不存在或不属于本条短信");
  }

  const suggestionPayload = (suggestion?.payload ?? {}) as Record<string, unknown>;
  const caseNumbers = payloadCaseNumbers(suggestionPayload, sms.parsedJson);
  const procedureId = await resolveEventProcedure(tx, matterId, caseNumbers, input.procedureId);

  const parsed = (sms.parsedJson ?? {}) as { summary?: unknown };
  const summaryText = typeof parsed.summary === "string" ? parsed.summary : sms.rawText.slice(0, 120);
  const docType =
    input.docType ??
    inferServiceDocTypeFromSms(
      file?.docType ?? file?.displayName ?? file?.originalName ?? summaryText,
      sms.smsType
    );

  // 附件材料引用：仅在调用方具备 documents.read 且材料仍属本案有效时挂接
  let documentId: string | null = null;
  if (input.canLinkDocument && file?.documentId) {
    const doc = await tx.document.findFirst({
      where: { id: file.documentId, matterId, deletedAt: null },
      select: { id: true }
    });
    documentId = doc?.id ?? null;
  }

  const servedDate = input.servedDate ?? null;
  const signedAt = input.signedAt ?? (servedDate ? null : (file?.downloadedAt ?? sms.receivedAt));
  const clueUsed = !servedDate && Boolean(signedAt);

  const excerptRaw =
    input.sourceExcerpt?.trim() ||
    suggestion?.sourceExcerpt?.trim() ||
    suggestion?.suggestedValue?.trim() ||
    summaryText.trim();

  const meta: ServiceEventMeta = {
    subject: input.subject,
    method: "ELECTRONIC",
    docType,
    source: {
      type: "SMS",
      smsId: sms.id,
      smsFileId: file?.id ?? suggestion?.fileId ?? null,
      suggestionId: suggestion?.id ?? null,
      sourcePage: input.sourcePage ?? suggestion?.sourcePage ?? null,
      sourceExcerpt: excerptRaw ? excerptRaw.slice(0, 500) : null,
      documentId,
      receiptRef: input.receiptRef?.trim() || null
    },
    notes: input.notes?.trim() || null,
    verification: {
      status: "UNVERIFIED",
      note: "法院短信及取件时间仅作线索，请对照送达回证或电子送达平台签收时间核实起算日"
    },
    procedureNote: input.procedureNote ?? null,
    version: 1,
    versions: [],
    voided: null
  };

  const sourceKey = buildSmsSourceKey(sms.id, file?.id ?? suggestion?.fileId ?? null, {
    procedureId,
    docType,
    subject: input.subject
  });

  const res = await registerServiceEventTx(
    tx,
    { id: input.actor.id },
    {
      procedureId,
      kind: "INSTITUTION_SERVICE",
      servedDate,
      signedAt,
      meta,
      ruleIds: input.ruleIds ?? [],
      resolution:input.resolution, sourceKey
    },
    parseSmsMetaOrNull
  );

  const warnings = [...res.warnings];
  if (!res.duplicated && clueUsed) {
    warnings.unshift("法院短信时间仅作线索，请对照送达回证或电子送达签收记录核实实际送达日后再确认期限");
  }
  return { ...res, warnings, clueUsed };
}

export async function previewSmsCandidatesTx(
  db: Prisma.TransactionClient,
  input: {
    smsId: string;
    procedureId?: string;
    fileId?: string | null;
    docType?: ServiceEventDocType;
    subject: ServiceEventSubject;
    servedDate?: string | null;
    signedAt?: Date | null;
  }
) {
  const sms = await db.smsMessage.findUnique({
    where: { id: input.smsId },
    select: { id: true, matchedMatterId: true, smsType: true, rawText: true, receivedAt: true, parsedJson: true }
  });
  if (!sms) throw new ActionError("法院短信不存在");
  if (!sms.matchedMatterId) throw new ActionError("请先确认来件归属案件");
  const file = input.fileId
    ? await db.smsInboundFile.findUnique({
        where: { id: input.fileId },
        select: { id: true, smsId: true, docType: true, originalName: true, displayName: true, downloadedAt: true }
      })
    : null;
  if (input.fileId && (!file || file.smsId !== sms.id)) {
    throw new ActionError("关联的来件附件不存在或不属于本条短信");
  }
  const caseNumbers = payloadCaseNumbers({}, sms.parsedJson);
  const procedureId = await resolveEventProcedure(db, sms.matchedMatterId, caseNumbers, input.procedureId);
  const docType =
    input.docType ??
    inferServiceDocTypeFromSms(file?.docType ?? file?.displayName ?? file?.originalName ?? sms.rawText.slice(0, 120), sms.smsType);
  const preview = await previewCandidatesData(db, {
    procedureId,
    kind: "INSTITUTION_SERVICE",
    docType,
    subject: input.subject,
    servedDate: input.servedDate ?? null,
    signedAt: input.signedAt ?? (input.servedDate ? null : (file?.downloadedAt ?? sms.receivedAt))
  });
  return { ...preview, procedureId, inferredDocType: docType };
}

export async function assertSmsNotLinkedToServiceEvent(
  db: Prisma.TransactionClient,
  smsId: string,
  matterId: string | null
): Promise<void> {
  if (!matterId) return;
  const rows = await db.serviceEvent.findMany({
    where: { procedure: { matterId } },
    select: { id: true, meta: true }
  });
  for (const row of rows) {
    const meta = parseServiceEventMeta(row.meta, parseSmsMetaOrNull);
    if (meta.source.type === "SMS" && meta.source.smsId === smsId) {
      throw new ActionError("该法院短信已关联文书送达台账，不能删除或改绑，请保留来件凭证");
    }
  }
}