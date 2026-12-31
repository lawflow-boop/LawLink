"use server";

/**
 * 第4步：文书送达事件的登记、更正、作废与候选规则预览（Server Actions）。
 *
 * 权限：读取按案件详情可见性（经办、同队合伙人、获授权者可读；受限案件仅经办）；
 * 写入须经办（assertCanHandleMatter）且案件未归档。
 * 期限草稿一律 PENDING，须律师确认才生效；本文件不做自动审批、不自动记账。
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { assertCanHandleMatter, assertCanReadMatter } from "@/lib/permissions";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { assertMatterWritable } from "@/lib/archive/guard";
import { checkRoleMutation } from "@/lib/roles/service";
import { refreshScheduleReminderAfterSave } from "@/server/reminders/schedule";
import { revalidateMatter } from "@/server/matters/route";
import { ActionError } from "@/lib/action-error";
import {
  calendarDateSchema,
  serviceEventKindSchema,
  serviceEventMetaSchema,
  serviceEventSubjectSchema,
  type ServiceEventMeta
} from "@/lib/service-events/vocab";
import {
  correctServiceEventTx,
  listServiceEventsData,
  previewCandidatesData,
  registerServiceEventTx,
  voidServiceEventTx
} from "./core";

const idSchema = z.string().min(1).max(60);
/** 时刻：接受 ISO 字符串或 Date；空串与 null 归一为 null */
const instantSchema = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.date().nullish());

function parseMeta(value: unknown): ServiceEventMeta | null {
  const parsed = serviceEventMetaSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** 手工登记：来源固定为手工，版本与作废状态由服务端维护 */
function manualMeta(input: ServiceEventMeta): ServiceEventMeta {
  return {
    ...input,
    source: {
      type: "MANUAL",
      signedBy: input.source.signedBy?.trim() || null,
      receiptRef: input.source.receiptRef ?? null,
      documentId: input.source.documentId ?? null
    },
    version: 1,
    versions: [],
    voided: null
  };
}

function rethrowFriendly(err: unknown): never {
  if (err && typeof err === "object" && "code" in err && err.code === "P2034") {
    throw new ActionError("送达或期限记录已变更，请刷新后重试");
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("事项须有有效责任人")) {
    throw new ActionError("事项须有有效责任人：请先为该程序指定有效的所内主办，或完成案件主办的责任交接");
  }
  throw err;
}

async function loadMatterId(procedureId: string): Promise<string> {
  const procedure = await prisma.matterProcedure.findUnique({ where: { id: procedureId }, select: { matterId: true } });
  if (!procedure) throw new ActionError("程序不存在");
  return procedure.matterId;
}

const registerSchema = z.object({
  filing:z.object({deadlineId:z.string().min(1).max(60),finish:z.boolean(),receiptTaskId:z.string().cuid().optional()}).optional(),
  procedureId: idSchema,
  kind: serviceEventKindSchema,
  servedDate: calendarDateSchema.nullish(),
  signedAt: instantSchema,
  submittedAt: instantSchema,
  factDate: calendarDateSchema.nullish(),
  meta: serviceEventMetaSchema,
  resolution: z.string().min(1).max(60).optional(),
  ruleIds: z.array(idSchema).max(12).default([])
});

/** 手工登记文书送达事件，并按勾选规则同事务生成 PENDING 期限草稿 */
export async function registerServiceEvent(input: z.input<typeof registerSchema>) {
  const session = await requireSession("schedule.write");
  const data = registerSchema.parse(input);
  const matterId = await loadMatterId(data.procedureId);
  await assertCanHandleMatter(session.user, matterId);
  await assertMatterWritable(matterId);

  const meta = manualMeta(data.meta);
  const result = await prisma
    .$transaction(async (tx) => {
      await checkRoleMutation(tx, session.user, "schedule.write");
      if (meta.source.documentId) {
        await checkRoleMutation(tx, session.user, "documents.read");
      }
      const result=await registerServiceEventTx(tx, { id: session.user.id }, { ...data, meta }, parseMeta);
      if(data.filing){
        if(data.kind!=="OUR_SUBMISSION"||result.duplicated)throw new ActionError("请从原提交记录核对办理结果，不重复登记");
        await (await import("@/server/deadlines/submission")).finishSubmission(tx,session.user,{...data.filing,eventId:result.eventId,expectedEventVersion:1,note:"登记提交时核对"});
      }
      return result;
    },{isolationLevel:"Serializable"})
    .catch(rethrowFriendly);

  if (!result.duplicated) {
    for (const draft of result.drafts) {
      if (!draft.completed) await refreshScheduleReminderAfterSave("Deadline", draft.id);
    }
  }
  await revalidateMatter(matterId);
  return result;
}

const correctSchema = z.object({
  id: idSchema,
  reason: z.string().trim().min(1, "请填写更正原因").max(500),
  servedDate: calendarDateSchema.nullish(),
  factDate: calendarDateSchema.nullish(),
  signedAt: instantSchema,
  submittedAt: instantSchema,
  meta: serviceEventMetaSchema.optional()
});

/** 更正事件（留版本）：待核草稿重算；已确认或已调整的期限仅提示复核 */
export async function correctServiceEvent(input: z.input<typeof correctSchema>) {
  const session = await requireSession("schedule.write");
  const data = correctSchema.parse(input);
  const event = await prisma.serviceEvent.findUnique({ where: { id: data.id }, select: { procedureId: true } });
  if (!event) throw new ActionError("送达事件不存在");
  const matterId = await loadMatterId(event.procedureId);
  await assertCanHandleMatter(session.user, matterId);
  await assertMatterWritable(matterId);

  const result = await prisma
    .$transaction(async (tx) => {
      await checkRoleMutation(tx, session.user, "schedule.write");
      if (data.meta?.source?.documentId) {
        await checkRoleMutation(tx, session.user, "documents.read");
      }
      return correctServiceEventTx(tx, { id: session.user.id }, data, parseMeta);
    }, { isolationLevel: "Serializable" })
    .catch(rethrowFriendly);

  for (const id of result.updatedDraftIds) await refreshScheduleReminderAfterSave("Deadline", id);
  await revalidateMatter(matterId);
  return result;
}

const voidSchema = z.object({
  id: idSchema,
  reason: z.string().trim().min(1, "请填写作废理由").max(500)
});

/** 作废事件：须先处置其生成的未办结期限 */
export async function voidServiceEvent(input: z.input<typeof voidSchema>) {
  const session = await requireSession("schedule.write");
  const data = voidSchema.parse(input);
  const event = await prisma.serviceEvent.findUnique({ where: { id: data.id }, select: { procedureId: true } });
  if (!event) throw new ActionError("送达事件不存在");
  const matterId = await loadMatterId(event.procedureId);
  await assertCanHandleMatter(session.user, matterId);
  await assertMatterWritable(matterId);

  const result = await prisma
    .$transaction(async (tx) => {
      await checkRoleMutation(tx, session.user, "schedule.write");
      return voidServiceEventTx(tx, { id: session.user.id }, data, parseMeta);
    }, { isolationLevel: "Serializable" })
    .catch(rethrowFriendly);
  await revalidateMatter(matterId);
  return result;
}

/** 程序下的文书送达事件及其生成的期限草稿（按 AGENTS.md 第 22–30 行详情可见性过滤；附件 ID 另验材料读权限） */
export async function listServiceEvents(procedureId: string) {
  const session = await requireSession("personal");
  const id = idSchema.parse(procedureId);
  const matterId = await loadMatterId(id);
  await assertCanReadMatter(session.user.id, session.user.role, matterId, session.user.rolePermissions);
  return listServiceEventsData(prisma, id, parseMeta, {
    includeAttachments: hasCustomPermission(session.user, "documents.read")
  });
}

const previewSchema = z.object({
  procedureId: idSchema,
  kind: serviceEventKindSchema,
  docType: z.string().min(1).max(40),
  subject: serviceEventSubjectSchema,
  servedDate: calendarDateSchema.nullish(),
  factDate: calendarDateSchema.nullish(),
  signedAt: instantSchema
});

/** 预览：事件 → 候选规则与建议届满日（只读，不落库；按案件详情可见性校验） */
export async function previewServiceEventRules(input: z.input<typeof previewSchema>) {
  const session = await requireSession("personal");
  const data = previewSchema.parse(input);
  const matterId = await loadMatterId(data.procedureId);
  await assertCanReadMatter(session.user.id, session.user.role, matterId, session.user.rolePermissions);
  return previewCandidatesData(prisma, data);
}

/** 补规则只能使用原事件和服务端保存的主体、日期、凭证，不能借补录改动历史。 */
export async function addServiceRules(input:{eventId:string;version:number;ruleIds:string[]}) {
  const data=z.object({eventId:idSchema,version:z.number().int().positive(),ruleIds:z.array(idSchema).min(1).max(12)}).parse(input);
  const {user}=await requireSession("schedule.write");
  const result=await prisma.$transaction(async tx=>{
    await checkRoleMutation(tx,user,"schedule.write");
    const event=await tx.serviceEvent.findUniqueOrThrow({where:{id:data.eventId},include:{procedure:{select:{matterId:true}}}});
    const matterId=event.procedure.matterId;
    await assertMatterWritable(matterId,{actor:user,db:tx});
    const meta=serviceEventMetaSchema.parse(event.meta);
    if(meta.voided || meta.linkedEventId || meta.version!==data.version || event.kind==="OUR_SUBMISSION")
      throw new ActionError("该记录不可补选或已更正，请刷新后核对主事件");
    const kind=serviceEventKindSchema.parse(event.kind);
    const facts={procedureId:event.procedureId,kind,servedDate:event.servedAt?.toISOString().slice(0,10),
      factDate:event.factDate?.toISOString().slice(0,10),signedAt:event.signedAt};
    const preview=await previewCandidatesData(tx,{...facts,subject:meta.subject,docType:meta.docType});
    if(data.ruleIds.some(id=>!preview.candidates.some(c=>c.ruleId===id&&c.selectable)))
      throw new ActionError("所选规则不适用于当前送达记录");
    const res=await registerServiceEventTx(tx,{id:user.id},{...facts,meta,sourceKey:event.sourceKey,ruleIds:data.ruleIds,
      supplement:{id:event.id,version:data.version}},parseMeta);
    return {matterId,res};
  },{isolationLevel:"Serializable"});
  if(!result.res.duplicated)for(const draft of result.res.drafts)await refreshScheduleReminderAfterSave("Deadline",draft.id);
  await revalidateMatter(result.matterId);
  return result.res.duplicated?0:result.res.drafts.length;
}
