"use server";

/**
 * 期限来源确认与人工调整（报告 P0-8）。
 *
 * 规则生成的期限以 PENDING 落库，律师核对起算事实后确认；
 * 人工调整记录调整人与时间（ADJUSTED），调整后的期限不被规则重算静默覆盖。
 * 现阶段没有自动重算引擎——保护规则先行落地：任何批量/规则侧更新
 * 必须跳过 CONFIRMED/ADJUSTED 期限（assertDeadlineRecalcWritable）。
 *
 * 第4步补充：送达事件生成的草稿可带理由忽略（执行 CANCEL）；办结时可关联我方提交事件
 * （同事务校验版本、关联、执行 COMPLETE、记完成时间、停提醒并审计）；人工改期同步追加
 * Deadline.calc.corrections（更正留版本）。
 */
import { assertDeadlineAction } from "@/lib/service-events/review";
import { syncCompanionDates } from "@/server/tasks/companion-dates";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { auditTx } from "@/server/audit";
import { checkRoleMutation } from "@/lib/roles/service";
import { assertCanModifyMatter } from "@/lib/permissions";
import { assertMatterWritable } from "@/lib/archive/guard";
import { refreshScheduleReminderAfterSave, retireScheduleReminders } from "@/server/reminders/schedule";
import { changeWorkTx, responsibilityReady } from "@/server/reminders/responsibility";
import { revalidateMatter } from "@/server/matters/route";
import { ActionError } from "@/lib/action-error";
import { shDayKey } from "@/lib/ui/sh-time";
import { serviceEventMetaSchema, type ServiceEventMeta } from "@/lib/service-events/vocab";

async function loadDeadlineWithGuard(id: string) {
  const deadline = await prisma.deadline.findUnique({
    where: { id },
    include: { origin:{select:{meta:true}}, procedure: { select: { matterId: true } } }
  });
  if (!deadline) throw new ActionError("期限不存在");
  return deadline;
}

const confirmSchema = z.object({ id: z.string().cuid() });

/** 确认规则生成的待定期限（起算事实、规则、结果就此固定） */
export async function confirmDeadline(input: z.infer<typeof confirmSchema>) {
  const session = await requireSession("schedule.write");
  const { id } = confirmSchema.parse(input);
  const deadline = await loadDeadlineWithGuard(id);

  await assertCanModifyMatter(session.user.id, session.user.role, deadline.procedure.matterId);
  await assertMatterWritable(deadline.procedure.matterId);
  if (deadline.confirmStatus !== "PENDING") {
    throw new ActionError("该期限已确认");
  }
  assertDeadlineAction(deadline,"confirm");
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    if (deadline.originId) {
      const [source]=await tx.$queryRaw<{meta:Prisma.JsonValue}[]>`SELECT meta FROM "ServiceEvent" WHERE id=${deadline.originId} FOR SHARE`;
      assertDeadlineAction({...deadline,origin:source},"confirm");
      if(JSON.stringify(source.meta)!==JSON.stringify(deadline.origin?.meta))throw new ActionError("送达记录已更新，请刷新");
    }
    const changed = await tx.deadline.updateMany({
      where: { id, confirmStatus: "PENDING", updatedAt: deadline.updatedAt },
      data: { confirmStatus: "CONFIRMED" }
    });
    if (changed.count !== 1) throw new ActionError("期限已被其他人处理，请刷新后重试");
    await retireScheduleReminders(tx, "Deadline", id);
    // 短信快捷生成的草稿没有送达事件，也有待核通知。
    await tx.notification.updateMany({
      where: { refType: "DeadlineDraft", refId: id, read: false },
      data: { read: true, readAt: now }
    });
    await auditTx(tx, { userId: session.user.id, action: "DEADLINE_CONFIRM", targetType: "Deadline", targetId: id,
      detail: { sourceRuleId: deadline.sourceRuleId, dueAt: deadline.dueAt.toISOString() } });
  });
  await refreshScheduleReminderAfterSave("Deadline", id);
  await revalidateMatter(deadline.procedure.matterId);
  return { ok: true };
}

const adjustSchema = z.object({
  id: z.string().cuid(),
  dueAt: z.coerce.date(),
  reason: z.string().min(1, "请填写调整原因").max(200)
});

/** 人工调整期限到期日：写 ADJUSTED + 调整人/时间，全程留痕 */
export async function adjustDeadline(input: z.infer<typeof adjustSchema>) {
  const session = await requireSession("schedule.write");
  const data = adjustSchema.parse(input);
  const deadline = await loadDeadlineWithGuard(data.id);

  await assertCanModifyMatter(session.user.id, session.user.role, deadline.procedure.matterId);
  await assertMatterWritable(deadline.procedure.matterId);
  assertDeadlineAction(deadline,"adjust");
  const previous = deadline.dueAt;
  const now = new Date();
  const nowIso = now.toISOString();
  // 第4步「更正留版本」：有计算留痕（calc）的期限把每次改期追加到 corrections；复核标记随改期清除
  const calc = readCalc(deadline.calc);
  const nextCalc = calc
    ? {
        ...calc,
        corrections: [
          ...(Array.isArray(calc.corrections) ? calc.corrections : []),
          { at: nowIso, by: session.user.id, from: shDayKey(previous), to: shDayKey(data.dueAt), reason: data.reason }
        ],
        recheck: null
      }
    : null;
  const syncedSiblingIds: string[] = [];
  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    if(deadline.originId){
      const [source]=await tx.$queryRaw<{meta:Prisma.JsonValue}[]>`SELECT meta FROM "ServiceEvent" WHERE id=${deadline.originId} FOR SHARE`;
      assertDeadlineAction({...deadline,origin:source},"adjust");
    }
    const changed = await tx.deadline.updateMany({
      where: { id: data.id, updatedAt: deadline.updatedAt },
      data: {
        dueAt: data.dueAt,
        confirmStatus: "ADJUSTED",
        adjustedById: session.user.id,
        adjustedAt: now,
        ...(nextCalc ? { calc: nextCalc } : {})
      }
    });
    if (changed.count !== 1) throw new ActionError("期限已被其他人修改，请刷新后重试");
    await syncCompanionDates(tx, session.user.id, deadline.procedure.matterId, "DEADLINE", data.id, previous, data.dueAt);
    await retireScheduleReminders(tx, "Deadline", data.id);
    if (deadline.originId || deadline.confirmStatus === "PENDING") {
      await tx.notification.updateMany({
        where: { refType: "DeadlineDraft", refId: data.id, read: false },
        data: { read: true, readAt: now }
      });
    }
    await auditTx(tx, { userId: session.user.id, action: "DEADLINE_ADJUST", targetType: "Deadline", targetId: data.id,
      detail: { previousDueAt: previous.toISOString(), newDueAt: data.dueAt.toISOString(), reason: data.reason, sourceRuleId: deadline.sourceRuleId } });

    // 第4步：一审答辩（含涉外一审答辩）改期时，同一送达事件下的管辖异议同步改期（不独算 15 日）
    if (deadline.originId && deadline.sourceRuleId) {
      const calcRuleCode =
        calc && typeof (calc.ruleVersion as { code?: unknown } | undefined)?.code === "string"
          ? ((calc.ruleVersion as { code: string }).code)
          : (await tx.deadlineRule.findUnique({ where: { id: deadline.sourceRuleId }, select: { code: true } }))?.code;
      if (calcRuleCode === "CIVIL_DEFENSE_FIRST" || calcRuleCode === "FOREIGN_DEFENSE_FIRST") {
        const jurRule = await tx.deadlineRule.findUnique({
          where: { code: "CIVIL_JURISDICTION_OBJECTION" },
          select: { id: true }
        });
        const siblings = jurRule
          ? await tx.deadline.findMany({
              where: {
                originId: deadline.originId,
                id: { not: data.id },
                completed: false,
                sourceRuleId: jurRule.id
              },
              select: { id: true, dueAt: true, confirmStatus: true, sourceRuleId: true, calc: true }
            })
          : [];
        for (const sib of siblings) {
          if (sib.dueAt.getTime() === data.dueAt.getTime()) continue;
          const sibCalc = readCalc(sib.calc);
          assertDeadlineAction({...sib,origin:deadline.origin},"adjust");
          const linkedReason = `联动一审答辩改期：${data.reason}`;
          const nextSibCalc = sibCalc
            ? {
                ...sibCalc,
                suggestedDueAt: shDayKey(data.dueAt),
                corrections: [
                  ...(Array.isArray(sibCalc.corrections) ? sibCalc.corrections : []),
                  { at: nowIso, by: session.user.id, from: shDayKey(sib.dueAt), to: shDayKey(data.dueAt), reason: linkedReason }
                ],
                recheck: null
              }
            : null;
          await tx.deadline.update({
            where: { id: sib.id },
            data: {
              dueAt: data.dueAt,
              ...(sib.confirmStatus !== "PENDING" ? { confirmStatus: "ADJUSTED", adjustedById: session.user.id, adjustedAt: now } : {}),
              ...(nextSibCalc ? { calc: nextSibCalc } : {})
            }
          });
          await syncCompanionDates(tx, session.user.id, deadline.procedure.matterId, "DEADLINE", sib.id, sib.dueAt, data.dueAt);
          await retireScheduleReminders(tx, "Deadline", sib.id);
          await auditTx(tx, {
            userId: session.user.id,
            action: "DEADLINE_ADJUST",
            targetType: "Deadline",
            targetId: sib.id,
            detail: {
              previousDueAt: sib.dueAt.toISOString(),
              newDueAt: data.dueAt.toISOString(),
              reason: linkedReason,
              linkedFromDeadlineId: data.id,
              sourceRuleId: sib.sourceRuleId
            }
          });
          syncedSiblingIds.push(sib.id);
        }
      }
    }
  });
  await refreshScheduleReminderAfterSave("Deadline", data.id);
  for (const sibId of syncedSiblingIds) {
    await refreshScheduleReminderAfterSave("Deadline", sibId);
  }
  await revalidateMatter(deadline.procedure.matterId);
  return { ok: true, syncedSiblingIds };
}

function readCalc(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseEventMeta(value: unknown): ServiceEventMeta | null {
  const parsed = serviceEventMetaSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const dismissSchema = z.object({
  id: z.string().min(1).max(60),
  reason: z.string().trim().min(1, "请填写忽略理由").max(500)
});

/**
 * 第4步：忽略期限草稿（仅 PENDING）。须写理由并执行 CANCEL：
 * 事项责任启用时经责任面板取消（记录保留），未启用时标记办结并停提醒。
 */
export async function dismissDeadlineDraft(input: z.input<typeof dismissSchema>) {
  const session = await requireSession("schedule.write");
  const data = dismissSchema.parse(input);
  const deadline = await loadDeadlineWithGuard(data.id);

  await assertCanModifyMatter(session.user.id, session.user.role, deadline.procedure.matterId);
  await assertMatterWritable(deadline.procedure.matterId);
  if (deadline.confirmStatus !== "PENDING") throw new ActionError("仅待核期限草稿可忽略；已确认的期限请走办结或取消");
  if (deadline.completed) throw new ActionError("该期限已处置");

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    if (await responsibilityReady(tx)) {
      const rows = await tx.$queryRaw<{ id: string; revision: number; state: string }[]>`
        SELECT id, revision, state::text FROM "WorkResponsibility" WHERE "deadlineId" = ${data.id} FOR UPDATE`;
      const work = rows[0];
      if (!work) throw new ActionError("事项责任缺失");
      if (work.state !== "OPEN") throw new ActionError("事项已结束");
      await changeWorkTx(tx, session.user.id, { id: work.id, revision: work.revision, action: "CANCEL", reason: `忽略期限草稿：${data.reason}` });
    } else {
      await tx.deadline.update({ where: { id: data.id }, data: { completed: true, completedAt: new Date() } });
    }
    await retireScheduleReminders(tx, "Deadline", data.id, new Date(), "CANCELLED");
    await tx.notification.updateMany({
      where: { refType: "DeadlineDraft", refId: data.id, read: false },
      data: { read: true, readAt: new Date(), content: "该期限草稿已忽略，请以案件当前记录为准。" }
    });
    await auditTx(tx, {
      userId: session.user.id,
      action: "DEADLINE_DRAFT_DISMISS",
      targetType: "Deadline",
      targetId: data.id,
      detail: { reason: data.reason, origin: deadline.originId, sourceRuleId: deadline.sourceRuleId }
    });
  });
  await revalidateMatter(deadline.procedure.matterId);
  return { ok: true };
}

const completeWithSubmissionSchema = z.object({
  receiptTaskId:z.string().cuid().optional(),reuseConfirmed:z.boolean().optional(),
  deadlineId: z.string().min(1).max(60),
  eventId: z.string().min(1).max(60),
  expectedEventVersion: z.number().int().min(1),
  note: z.string().trim().max(500).default("")
});

/**
 * 第4步：关联我方提交事件并办结期限。责任律师核提交时间、方式、交邮凭证或回执；
 * 缺件继续追踪（不办结）。同事务：校验事件版本 → 关联 → COMPLETE → 记完成时间 → 停提醒 → 审计。
 */
export async function completeDeadlineWithSubmission(input: z.input<typeof completeWithSubmissionSchema>) {
  const session = await requireSession("schedule.write");
  const data = completeWithSubmissionSchema.parse(input);
  const deadline = await loadDeadlineWithGuard(data.deadlineId);

  await assertCanModifyMatter(session.user.id, session.user.role, deadline.procedure.matterId);
  await assertMatterWritable(deadline.procedure.matterId);
  assertDeadlineAction(deadline,"complete");

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    await (await import("./submission")).finishSubmission(tx,session.user,data);
  });
  await revalidateMatter(deadline.procedure.matterId);
  return { ok: true };
}

// 规则重算可写性守卫已移至 ./recalc-guard（无 "use server" 的内部模块）：
// 断言 helper 在 action 文件里导出会成为可探测状态的无鉴权 RPC 端点。

/** 更正后由经办人显式决定维持或采用建议日，保留原计算和复核理由。 */
export async function resolveDeadlineReview(input:{id:string;eventVersion:number;reason:string;useSuggestion:boolean;expectedReviewAt:string}){
  const {user}=await requireSession("schedule.write");
  const data=z.object({id:z.string().cuid(),eventVersion:z.number().int().positive(),reason:z.string().trim().min(1).max(500),
    useSuggestion:z.boolean(),expectedReviewAt:z.string().min(1)}).parse(input);
  const matterId=await prisma.$transaction(async tx=>{
    await checkRoleMutation(tx,user,"schedule.write");
    const row=await tx.deadline.findUniqueOrThrow({where:{id:data.id},include:{origin:true,procedure:{select:{matterId:true}}}});
    await assertMatterWritable(row.procedure.matterId,{actor:user,db:tx});
    const meta=parseEventMeta(row.origin?.meta);
    const calc=readCalc(row.calc);
    const flag=calc?.recheck as {suggestedDueAt?:string;at?:string}|undefined;
    if(!flag||!meta||flag.at!==data.expectedReviewAt||meta.version!==data.eventVersion)
      throw new ActionError("复核事项已变化，请刷新后重试");
    assertDeadlineAction(row,"review");
    if(data.useSuggestion && !flag.suggestedDueAt)throw new ActionError("没有可采用的建议日期");
    const dueAt=data.useSuggestion?new Date(flag.suggestedDueAt+"T12:00:00+08:00"):row.dueAt;
    const changed=data.useSuggestion&&shDayKey(dueAt)!==shDayKey(row.dueAt);
    const now=new Date();
    const decision={at:now.toISOString(),by:user.id,from:shDayKey(row.dueAt),to:shDayKey(dueAt),reason:data.reason};
    await tx.deadline.update({where:{id:row.id,updatedAt:row.updatedAt},data:{
      ...(changed?{dueAt,confirmStatus:"ADJUSTED" as const,adjustedById:user.id,adjustedAt:now}:{}),
      calc:{...calc,corrections:[...(Array.isArray(calc?.corrections)?calc.corrections:[]),decision],recheck:null} as Prisma.InputJsonValue
    }});
    if(changed)await syncCompanionDates(tx,user.id,row.procedure.matterId,"DEADLINE",row.id,row.dueAt,dueAt);
    await retireScheduleReminders(tx,"Deadline",row.id);
    await auditTx(tx,{userId:user.id,action:"DEADLINE_ADJUST",targetType:"Deadline",targetId:row.id,detail:{...decision,review:true,changed}});
    return row.procedure.matterId;
  },{isolationLevel:"Serializable"});
  await refreshScheduleReminderAfterSave("Deadline",data.id);
  await revalidateMatter(matterId);
}
