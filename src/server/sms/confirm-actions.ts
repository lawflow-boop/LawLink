"use server";
/**
 * B3 确认与执行（docs/SYSTEM-AUDIT-REMEDIATION-V3-20260920.md §5.4/§6）：
 * 律师对整理建议逐项或批量确认——正式应用前在事务内复核人、权限与目标状态；
 * 同批无冲突建议一次确认，应用原子提交（单项失败整批回滚，可重试）。
 * AI 只准备建议；正式业务变更仅在本 action 生效。缴费类通知只建待办，不自动记财务。
 *
 * 2026-12-23 回归修复：应用逻辑移入内部模块 confirm-core（责任记录只由数据库
 * 触发器建立；事项按身份去重、逐条关联生成记录；程序按案号归属，歧义由律师指定）。
 */
import { reviewInstruction } from "./hearing-review";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { currentActor } from "@/server/intakes/workflow";
import { auditTx } from "@/server/audit";
import { assertCanHandleMatter, assertCanAssociateMatter } from "@/lib/permissions";
import { revalidateMatter } from "@/server/matters/route";
import { revalidatePath } from "next/cache";
import { refreshScheduleReminderAfterSave } from "@/server/reminders/schedule";
import { fileSmsInboundFilesToMatter } from "./inbound-filing";
import { applySuggestionCore, type SuggestionRow } from "./confirm-core";

const decisionInput = z.object({
  ids: z.array(z.string().cuid()).min(1, "请选择要处理的建议").max(50),
  decision: z.enum(["ACCEPTED", "REJECTED"]),
  note: z.string().trim().max(500).optional(),
  /** 多程序案件的事项建议归属：案号无法唯一确定程序时由律师显式指定（P2-8） */
  procedureId: z.string().cuid().optional(),
  /**
   * 逐条指定的程序（建议 id → 程序 id）。同一批多条事项各属不同程序时用。
   * 批级 procedureId 只在单条确认时生效：多条批次若套用同一个程序，会覆盖按案号唯一命中的结果。
   */
  reviews:z.record(z.string().cuid(),reviewInstruction).optional(),
  hearingTimes: z.record(z.string().cuid(),z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).optional(),
  procedureChoices: z.record(z.string().cuid(), z.string().cuid()).optional()
});

/** 建议清单（收件人本人或案件经办可读） */
export async function listSmsSuggestions(smsId: string) {
  const session = await requireSession("matters.write");
  const sms = await prisma.smsMessage.findUnique({ where: { id: smsId }, select: { receivedById: true, matchedMatterId: true } });
  if (!sms) throw new ActionError("来件不存在");
  if (sms.receivedById !== session.user.id) {
    if (!sms.matchedMatterId) throw new ActionError("只能处理本人收到的来件");
    await assertCanAssociateMatter(session.user.id, sms.matchedMatterId);
  }
  return prisma.smsSuggestion.findMany({
    where: { smsId },
    orderBy: [{ status: "asc" }, { createdAt: "asc" }],
    include: { file: { select: { originalName: true, displayName: true, docType: true, analysisState: true } } }
  });
}

/** 分析触发入口（取件后手动/队列调用共用；对象级权限与列表一致） */
export async function analyzeSmsInboundFiles(input: { smsId: string; fileIds?: string[] }) {
  const session = await requireSession("matters.write");
  const sms = await prisma.smsMessage.findUnique({ where: { id: input.smsId }, select: { receivedById: true, matchedMatterId: true } });
  if (!sms) throw new ActionError("来件不存在");
  if (sms.receivedById !== session.user.id) {
    if (!sms.matchedMatterId) throw new ActionError("只能处理本人收到的来件");
    await assertCanAssociateMatter(session.user.id, sms.matchedMatterId);
  }
  const { analyzeInboundFile } = await import("./analysis");
  // 2026-09-20 P3 修复：含 ANALYZING——分析中途崩溃卡死的文件可经本入口手动重跑。
  // 2026-12-23 P1-04：不再排除已入卷文件（documentId 非空）——入卷与阅读分别跟踪，
  // 已入卷材料经案件卷宗存储按当前权限与加密元数据读取（analysis.ts）。
  const files = await prisma.smsInboundFile.findMany({
    where: { smsId: input.smsId, ...(input.fileIds?.length ? { id: { in: input.fileIds } } : {}), state: { in: ["PENDING_REVIEW", "FILED"] }, OR:[{analysisState: { in: ["PENDING", "ANALYZING", "FAILED", "NEEDS_OCR"] }},{analysisState:"ANALYZED",analysisError:{not:null}}] },
    select: { id: true }
  });
  const results: { fileId: string; state: string; suggestionCount: number }[] = [];
  for (const f of files) results.push({ fileId: f.id, ...(await analyzeInboundFile(f.id)) });
  revalidatePath("/inbox");
  return { ok: true, results };
}

export async function decideSmsSuggestions(input: z.input<typeof decisionInput>) {
  const data = decisionInput.parse(input);
  const session = await requireSession("matters.write");
  const rows = await prisma.smsSuggestion.findMany({
    where: { id: { in: data.ids }, status: "PENDING" },
    include: { sms: { select: { id: true, receivedById: true, matchedMatterId: true, generatedHearingId: true, generatedDeadlineId: true } } }
  });
  if (rows.length !== data.ids.length) throw new ActionError("部分建议已处理或不存在，请刷新");
  // 2026-09-20 第五轮审计 P1-2 修复：一次只允许处理同一条来件的建议，混批直接拒绝。
  if (new Set(rows.map(r => r.smsId)).size > 1) throw new ActionError("一次只能处理同一条来件的建议");
  // 复查修复 P2-1/P3-4：MATTER_MATCH 排最前（稳定排序保持其余相对序），
  // 多条且目标不一致直接拒绝——归属未落库时事项类先执行会整批回滚。
  const matchTargets = new Set(rows.filter(r => r.kind === "MATTER_MATCH").map(r => r.targetId));
  if (matchTargets.size > 1) throw new ActionError("本批包含指向不同案件的匹配建议，请逐条确认归属");
  const ordered = [...rows].sort((a, b) => (a.kind === "MATTER_MATCH" ? 0 : 1) - (b.kind === "MATTER_MATCH" ? 0 : 1));

  const sms = rows[0].sms;
  if (sms.receivedById !== session.user.id && !sms.matchedMatterId) throw new ActionError("只能处理本人收到的来件");
  const targetMatterId = sms.matchedMatterId ?? (rows.find(r => r.kind === "MATTER_MATCH")?.targetId ?? null);
  if (targetMatterId) await assertCanHandleMatter(session.user, targetMatterId);

  const applied = await prisma.$transaction(async tx => {
    await currentActor(tx,session.user.id,"matters.write");
    if (data.decision==="ACCEPTED" && ordered.some(r=>r.kind==="HEARING"||r.kind==="DEADLINE")) {
      await currentActor(tx,session.user.id,"schedule.write");
    }
    const touchedMatters = new Set<string>();
    const createdEvents: { kind: "HEARING" | "DEADLINE"; id: string }[] = [];
    for (const row of ordered) {
      if (data.decision === "REJECTED") {
        await tx.smsSuggestion.update({ where: { id: row.id, status: "PENDING" }, data: { status: "REJECTED", decidedById: session.user.id, decidedAt: new Date() } });
        continue;
      }
      // 应用前复核目标当前状态（条件更新 + 状态守卫）
      const fresh = await tx.smsSuggestion.findUnique({ where: { id: row.id }, select: { status: true, updatedAt:true,sms:{select:{processed:true,matchedMatterId:true}} } });
      if (fresh?.status !== "PENDING" || +fresh.updatedAt!==+row.updatedAt) throw new ActionError("建议已被处理，请刷新后重试");
      if(fresh.sms.processed)throw new ActionError("来件已处理，请刷新");
      if(fresh.sms.matchedMatterId && fresh.sms.matchedMatterId!==targetMatterId)
        throw new ActionError("来件已关联其他案件，请先核对归属");
      let result: Awaited<ReturnType<typeof applySuggestionCore>>;
      try {
        const time=data.hearingTimes?.[row.id];
        const review=data.reviews?.[row.id];
        const corrected=review ? {...row,payload:{...(row.payload as Prisma.JsonObject),dateText:review.dateText,timeText:review.timeText||null,title:review.title,room:review.room||null}} :
          time && row.kind==="HEARING" ? {...row,payload:{...(row.payload as Prisma.JsonObject),timeText:time}} : row;
        result = await applySuggestionCore(tx, corrected as SuggestionRow, {
          actor: { id: session.user.id, role: session.user.role },review,
          procedureId: data.procedureChoices?.[row.id] ?? (data.ids.length === 1 ? data.procedureId : undefined)
        });
      } catch (err) {
        // 同批含「归属案件」建议时，事项所涉案件的程序在归属确认前未知，界面无法提供程序选择：
        // 给出可执行的出路（先单独确认归属），而不是一句无处着力的「请为该事项指定程序」
        const needsProcedure = (row.kind === "HEARING" || row.kind === "DEADLINE") && err instanceof ActionError && err.message.includes("指定程序");
        if (needsProcedure && ordered.some((r) => r.kind === "MATTER_MATCH")) {
          throw new ActionError(`${(err as ActionError).message}。本批含案件匹配建议，归属确认前无法选择程序：请先单独确认「归属案件」，再逐条为事项指定程序`);
        }
        throw err;
      }
      // 每条已采纳的事项建议关联实际生成的记录（复用亦关联，P2-6）
      await tx.smsSuggestion.update({
        where: { id: row.id },
        data: {
          ...(data.reviews?.[row.id]?{payload:{...(row.payload as Prisma.JsonObject),review:data.reviews[row.id]}}:{}),
          status: "ACCEPTED", decidedById: session.user.id, decidedAt: new Date(),
          ...(result?.hearingId ? { targetType: "Hearing", targetId: result.hearingId } : {}),
          ...(result?.deadlineId ? { targetType: "Deadline", targetId: result.deadlineId } : {})
        }
      });
      if (result?.matterId) touchedMatters.add(result.matterId);
      if (result?.hearingId && !result.reused) createdEvents.push({ kind: "HEARING", id: result.hearingId });
      if (result?.deadlineId && !result.reused) createdEvents.push({ kind: "DEADLINE", id: result.deadlineId });
    }
    await auditTx(tx,{
      userId: session.user.id,
      action: data.decision === "ACCEPTED" ? "SMS_SUGGESTIONS_APPLIED" : "SMS_SUGGESTIONS_REJECTED",
      targetType: "SmsMessage",targetId: sms.id,
      detail: { ids: data.ids, note: data.note, hearingTimes:data.hearingTimes, procedureId: data.procedureId,
        ...(data.procedureChoices ? { procedureChoices: data.procedureChoices } : {}) }
    });
    return { touchedMatters: [...touchedMatters], createdEvents };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });

  // MATTER_MATCH 应用后补做文件转正（读盘属事务外 IO；失败不回滚匹配，文件可单独重试转正）
  const matched = rows.find(r => r.kind === "MATTER_MATCH" && r.targetId);
  let filedFiles = 0;
  if (data.decision === "ACCEPTED" && matched?.targetId) {
    filedFiles = await fileSmsInboundFilesToMatter({ smsId: sms.id, matterId: matched.targetId, userId: session.user.id });
  }

  // 全部建议处理完（无 PENDING 残留）时推进 ORGANIZED。仅采纳后推进——全部拒绝时
  // 文件可能仍未处置。2026-12-23 P2-7：文书分类（DOC_TYPE）仅供展示、登记即采纳，
  // 不计入待处理——存量 PENDING 的 DOC_TYPE 也不得卡住「已整理」终态。
  if (data.decision === "ACCEPTED") {
    const remaining = await prisma.smsSuggestion.count({ where: { smsId: sms.id, status: "PENDING", kind: { not: "DOC_TYPE" } } });
    if (remaining === 0 && !await prisma.smsInboundFile.count({where:{smsId:sms.id,OR:[
      {state:{in:["PENDING_REVIEW","FAILED"]}},{analysisState:{in:["FAILED","NEEDS_OCR","PENDING","ANALYZING"]}},{analysisError:{not:null}}
    ]}})) {
      await prisma.smsMessage.updateMany({ where: { id: sms.id, processed: false, processingState: { notIn: ["ORGANIZED", "NO_ACTION_NEEDED"] } }, data: { processingState: "ORGANIZED" } });
    }
  }

  revalidatePath("/inbox");
  revalidatePath("/schedule");
  // 建开庭/期限后同步即时评估日程提醒（此前只靠 2 分钟队列补扫兜底）；逐个刷新触达案件。
  for (const m of applied.touchedMatters) await revalidateMatter(m);
  for (const ev of applied.createdEvents) await refreshScheduleReminderAfterSave(ev.kind === "HEARING" ? "Hearing" : "Deadline", ev.id);
  const receipt=ordered.map(row=>{
    const review=data.reviews?.[row.id];
    return row.kind==="DEADLINE"?"期限待核 · "+(review?.title??row.suggestedValue):
      row.kind==="HEARING"?({NEW:"新增开庭",MOVE:"已改期",ROOM:"地点已变更",CANCEL:"已取消开庭",REUSE:"已关联场次"}[review?.mode??"NEW"]):
      row.kind==="MATTER_MATCH"?"已关联案件":"已处理档案字段";
  });
  return { ok: true, count: rows.length, filedFiles,receipt };
}
/** 预演只读取本人可办案件，实际操作在确认事务里复核。 */
export async function hearingOptions(smsId:string){
  const {user}=await requireSession("schedule.write");
  const sms=await prisma.smsMessage.findUnique({where:{id:smsId},select:{matchedMatterId:true}});
  if(!sms?.matchedMatterId)return [];
  await assertCanHandleMatter(user,sms.matchedMatterId);
  return prisma.hearing.findMany({
    where:{procedure:{matterId:sms.matchedMatterId,engagement:"ENGAGED",status:{not:"CONCLUDED"}},responsibility:{state:"OPEN"}},
    select:{id:true,title:true,room:true,startsAt:true,procedureId:true,updatedAt:true,responsibility:{select:{revision:true}}},
    orderBy:{startsAt:"desc"}
  });
}

export async function retryInboundFiling(id:string){
  const {user}=await requireSession("matters.write");
  const sms=await prisma.smsMessage.findFirst({where:{id,receivedById:user.id,processed:false}});
  if(!sms?.matchedMatterId)throw new ActionError("请先关联本人的待处理来件");
  await assertCanHandleMatter(user,sms.matchedMatterId);
  const count=await fileSmsInboundFilesToMatter({smsId:sms.id,matterId:sms.matchedMatterId,userId:user.id});
  revalidatePath("/inbox");
  await revalidateMatter(sms.matchedMatterId);
  return count;
}

/** 无模型也可从短信人工发起场次核对。只建建议，不写入日程。 */
export async function prepareHearingChange(smsId:string) {
  const {user}=await requireSession("matters.write");
  await requireSession("schedule.write");
  await prisma.$transaction(async tx=>{
    await currentActor(tx,user.id,"schedule.write");
    await currentActor(tx,user.id,"matters.write");
    const sms=await tx.smsMessage.findFirst({where:{id:smsId,receivedById:user.id,processed:false}});
    if(!sms?.matchedMatterId)throw new ActionError("请先关联本人收到的来件");
    await assertCanHandleMatter(user,sms.matchedMatterId);
    const active=await tx.smsSuggestion.findFirst({where:{smsId,kind:"HEARING",status:"PENDING"}});
    if(active)return;
    await tx.smsSuggestion.create({data:{smsId,kind:"HEARING",createdById:user.id,
      payload:{title:"开庭",manual:true},suggestedValue:"人工核对开庭安排",sourceExcerpt:sms.rawText.slice(0,500)}});
    await tx.smsMessage.update({where:{id:smsId},data:{processingState:"READY_FOR_REVIEW"}});
  },{isolationLevel:"Serializable"});
  revalidatePath("/inbox");
}
