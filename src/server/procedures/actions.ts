"use server";
import type { ProcedureStatus } from "@prisma/client";
import { assertDeadlineAction } from "@/lib/service-events/review";
import {assertMatterReviewCurrent} from "@/server/conflicts/matter-review";
import {assertProcedureCovered} from "@/server/finance/ledger-contracts";
import { approvalTransaction } from "@/lib/approvals/service";
import { changeWorkTx,readWorkRows,responsibilityReady } from "@/server/reminders/responsibility";
import { roleMutation, checkRoleMutation } from "@/lib/roles/service";

import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { refreshScheduleReminderAfterSave, retireScheduleReminders } from "@/server/reminders/schedule";
import { audit } from "@/server/audit";
import { assertMatterWritable } from "@/lib/archive/guard";
import { assertCanHandleMatter, assertCanLeadMatter } from "@/lib/permissions";
import { assertAgencyAllowedForProcedure, normalizeJurisdictionForAgency } from "@/lib/china-regions";
import {
  procedureCreateSchema,
  procedureUpdateSchema,
  deadlineCreateSchema,
  hearingCreateSchema,
  type ProcedureCreateInput,
  type ProcedureUpdateInput,
  type DeadlineCreateInput,
  type HearingCreateInput
} from "./schemas";
import { revalidateMatter } from "@/server/matters/route";
import { recordTimelineEvent } from "@/server/timeline/record";
import { shDayKey, civilFromKey, civilKey } from "@/lib/ui/sh-time";
import { computeDeadlineDate } from "@/lib/deadline-rules";
import { adjustDeadlineForHolidays } from "@/lib/calendar/holidays";
import { ActionError } from "@/lib/action-error";

function emptyToNull<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v === "" ? null : v;
  }
  return out as T;
}

// ============ Procedure ============

export async function addProcedure(input: ProcedureCreateInput) {
  const session = await requireSession("schedule.write");
  const data = procedureCreateSchema.parse(input);
  await assertCanHandleMatter(session.user, data.matterId);
  await assertMatterWritable(data.matterId);
  assertAgencyAllowedForProcedure(data.handlingAgency, data.type);

  const lastOrder = await prisma.matterProcedure.findFirst({
    where: { matterId: data.matterId },
    orderBy: { order: "desc" },
    select: { order: true }
  });

  const workflow=await responsibilityReady(prisma);
  const created = await roleMutation(session.user, "schedule.write", async roleDb => roleDb.matterProcedure.create({
    data: {
      matterId: data.matterId,
      type: data.type,
      customLabel: data.customLabel || null,
      engagement: data.engagement,
      order: (lastOrder?.order ?? 0) + 1,
      caseNumber: data.caseNumber || null,
      jurisdiction: normalizeJurisdictionForAgency(data.handlingAgency, data.jurisdiction),
      handlingAgency: data.handlingAgency || null,
      panel: data.panel || null,
      handler: data.handler || null,
      acceptedAt: data.acceptedAt,
      leadLawyerId: data.isExternalLead ? null : (data.leadLawyerId || null),
      isExternalLead: data.isExternalLead,
      status: data.engagement === "INFORMATIONAL" ? "CONCLUDED" : workflow?"PENDING":"IN_PROGRESS"
    }
  }));

  await roleMutation(session.user, "schedule.write", async roleDb => recordTimelineEvent(roleDb, {
      matterId: data.matterId,
      eventType: "PROCEDURE_ADDED",
      title: `新增程序：${created.customLabel ?? created.type}`,
      occurredAt: new Date(),
      refType: "MatterProcedure",
      refId: created.id
    }));

  await audit({
    userId: session.user.id,
    action: "PROCEDURE_CREATE",
    targetType: "MatterProcedure",
    targetId: created.id,
    detail: { matterId: data.matterId, type: data.type }
  });

  await revalidateMatter(data.matterId);
  return { ok: true, id: created.id };
}

export async function updateProcedure(input: ProcedureUpdateInput) {
  const session = await requireSession("schedule.write");
  const data = procedureUpdateSchema.parse(input);
  const { id, ...rest } = data;

  const existing = await prisma.matterProcedure.findUnique({
    where: { id },
    select: { matterId: true, type: true, jurisdiction: true, handlingAgency: true,status:true }
  });
  if (!existing) throw new ActionError("程序不存在");
  await assertCanHandleMatter(session.user, existing.matterId);
  await assertMatterWritable(existing.matterId);
  assertAgencyAllowedForProcedure(rest.handlingAgency ?? existing.handlingAgency, rest.type ?? existing.type);

  const normalizedRest = {
    ...rest
  };
  if (rest.jurisdiction !== undefined || rest.handlingAgency !== undefined) {
    normalizedRest.jurisdiction = normalizeJurisdictionForAgency(
      rest.handlingAgency ?? existing.handlingAgency,
      rest.jurisdiction ?? existing.jurisdiction
    ) ?? "";
  }

  // 状态转换门禁先于写入且整体原子（2026-09-20 A 批 P1-3）：事务内 FOR UPDATE 复读当前状态，
  // 首次进入办理时先核合同覆盖与动态冲突复核，条件更新带原状态；门禁失败零写入，
  // 重试不会因状态已落库而跳过首次启动判断。内置岗位与自定义角色走同一事务语义。
  const updated = await prisma.$transaction(async db => {
    await checkRoleMutation(db, session.user, "schedule.write");
    const locked = await db.$queryRaw<{ status: ProcedureStatus; engagement: string; matterId: string }[]>`
      SELECT status::text, engagement::text, "matterId" FROM "MatterProcedure" WHERE id = ${id} FOR UPDATE`;
    const current = locked[0];
    if (!current) throw new ActionError("程序不存在");
    if (current.matterId !== existing.matterId) throw new ActionError("程序归属已变化，请刷新");
    if (rest.status === "IN_PROGRESS" && current.status !== "IN_PROGRESS" && current.engagement === "ENGAGED" && await responsibilityReady(db)) {
      await assertProcedureCovered(db, id);
      await assertMatterReviewCurrent(db, current.matterId);
    }
    const result = await db.matterProcedure.updateMany({ where: { id, status: current.status }, data: emptyToNull(normalizedRest) });
    if (result.count === 0) throw new ActionError("程序状态已变化，请刷新后重试");
    return { matterId: current.matterId };
  }, { isolationLevel: "Serializable", timeout: 20000 });

  await audit({
    userId: session.user.id,
    action: "PROCEDURE_UPDATE",
    targetType: "MatterProcedure",
    targetId: id
  });

  await revalidateMatter(updated.matterId);
  return { ok: true };
}

export async function deleteProcedure(id: string) {
  // 级联删除期限/开庭会撞 WorkResponsibility 的 Restrict 外键（英文 P2003），先按同族入口拦截
  if (await responsibilityReady(prisma) && await prisma.deadline.count({ where: { procedureId: id } }) + await prisma.hearing.count({ where: { procedureId: id } }) > 0) {
    throw new ActionError("该程序含期限/开庭事项，请先在事项责任面板逐项取消后再删除程序");
  }
  // 第4步：文书送达事件是回执台账，记录保留、不随程序级联删除
  if (await prisma.serviceEvent.count({ where: { procedureId: id } }) > 0) {
    throw new ActionError("该程序含文书送达事件记录（台账保留，不随程序删除）；请先处置相关期限并作废事件");
  }
  const session = await requireSession("schedule.write");
  const procedure = await prisma.matterProcedure.findUnique({ where: { id } });
  if (!procedure) return { ok: false };

  await assertCanHandleMatter(session.user, procedure.matterId);
  await assertMatterWritable(procedure.matterId);
  await assertCanLeadMatter(session.user.id, procedure.matterId, "仅案件主办/协办可以删除程序");

  await roleMutation(session.user, "schedule.write", async roleDb => roleDb.matterProcedure.delete({ where: { id } }));
  await audit({
    userId: session.user.id,
    action: "PROCEDURE_DELETE",
    targetType: "MatterProcedure",
    targetId: id,
    detail: { matterId: procedure.matterId }
  });

  await revalidateMatter(procedure.matterId);
  return { ok: true };
}

// ============ Deadline ============

export async function addDeadline(input: DeadlineCreateInput) {
  const session = await requireSession("schedule.write");
  const data = deadlineCreateSchema.parse(input);

  const procedureForGuard = await prisma.matterProcedure.findUnique({
    where: { id: data.procedureId },
    select: { matterId: true }
  });
  if (!procedureForGuard) throw new ActionError("程序不存在");
  await assertCanHandleMatter(session.user, procedureForGuard.matterId);
  await assertMatterWritable(procedureForGuard.matterId);

  // 第六轮体检 P2-1：规则生成的期限此前日期值系统自己没算过也没验过。服务端按
  // sourceTriggerDate + 规则重算（上海日历口径，civilFromKey 本地正午载体与
  // 生产客户端同一套 civil 算法，时区无关），与提交值不一致不拒绝（允许人工调整
  // ——表单明示「可再人工调整」），但在 basis 追加提示，确认律师核对时可见。
  let basis = data.basis || null;
  if (data.sourceRuleId && data.sourceTriggerDate) {
    const rule = await prisma.deadlineRule.findUnique({
      where: { id: data.sourceRuleId },
      select: { name: true, periodValue: true, periodUnit: true }
    });
    if (rule) {
      const rawKey = civilKey(computeDeadlineDate(
        civilFromKey(shDayKey(data.sourceTriggerDate)), rule.periodValue, rule.periodUnit
      ));
      // F-5：已配置放假安排时按民诉法第八十五条第三款顺延届满日（未配置/表未建时原样返回）
      const adjusted = await adjustDeadlineForHolidays(rawKey);
      const submittedKey = shDayKey(data.dueAt);
      if (adjusted.key !== submittedKey) {
        // 口径＝提示，不改写 dueAt（第七轮体检 P2-3）：法定休假日顺延在个案中
        // 可能有例外（法院指定期间、当事人另有约定），系统不替律师改日期，
        // 只给出建议值由律师核对后自行调整。文案据此写「建议顺延至」而非「已顺延至」。
        const note = adjusted.adjusted
          ? `；系统按规则「${rule.name}」重算为 ${rawKey}，建议按放假安排顺延至 ${adjusted.key}（${adjusted.reason}），与提交日期 ${submittedKey} 不一致，请核对后自行调整`
          : `；系统按规则「${rule.name}」重算为 ${rawKey}，与提交日期 ${submittedKey} 不一致，请核对`;
        // 截断保护警告本身：此前 `${basis}${note}`.slice(0,300) 从尾部截，
        // 恰好把最该被看见的不一致提示切掉。改为优先保留 note，截原 basis 尾部。
        const LIMIT = 300;
        basis = note.length >= LIMIT
          ? note.slice(0, LIMIT)
          : `${(basis ?? "").slice(0, LIMIT - note.length)}${note}`;
      }
    }
  }

  const created = await roleMutation(session.user, "schedule.write", async roleDb => roleDb.deadline.create({
    data: {
      procedureId: data.procedureId,
      title: data.title,
      category: data.category,
      dueAt: data.dueAt,
      basis,
      remindDays: data.remindDays,
      // v1.x P0-8: 带来源规则的期限为"待确认"（律师核对起算事实后确认）；
      // 人工录入的期限由录入者负责，直接视为已确认。
      sourceRuleId: data.sourceRuleId || null,
      startFact: data.startFact || null,
      sourceDocumentId: data.sourceDocumentId || null,
      confirmStatus: data.sourceRuleId ? "PENDING" : "CONFIRMED"
    }
  }));

  const procedure = await prisma.matterProcedure.findUnique({
    where: { id: data.procedureId },
    select: { matterId: true }
  });

  if (procedure) {
    await audit({
      userId: session.user.id,
      action: "DEADLINE_CREATE",
      targetType: "Deadline",
      targetId: created.id,
      detail: { matterId: procedure.matterId, procedureId: data.procedureId }
    });
    // v0.43 项4：写入案件动态时间线
    await roleMutation(session.user, "schedule.write", async roleDb => recordTimelineEvent(roleDb, {
        matterId: procedure.matterId,
        eventType: "DEADLINE_ADDED",
        title: `新增期限：${data.title}`,
        occurredAt: new Date(),
        refType: "Deadline",
        refId: created.id
      }));
    await revalidateMatter(procedure.matterId);
  }

  await refreshScheduleReminderAfterSave("Deadline", created.id);
  return { ok: true, id: created.id };
}

export async function toggleDeadlineCompleted(id: string) {
  const session = await requireSession("schedule.write");
  const current = await prisma.deadline.findUnique({
    where: { id },
    include: { origin:{select:{meta:true}},procedure: { select: { matterId: true } } }
  });
  if (!current) return { ok: false };
  await assertCanHandleMatter(session.user, current.procedure.matterId);
  await assertMatterWritable(current.procedure.matterId);

  if(!current.completed)assertDeadlineAction(current,"complete");
  if(await responsibilityReady(prisma)){
    if(current.completed)throw new ActionError("重新办理请从事项责任面板填写原因");
    await approvalTransaction(async db=>{const w=(await readWorkRows(db)).find(w=>w.kind==='Deadline'&&w.targetId===id);if(!w)throw new ActionError('事项责任缺失');await changeWorkTx(db,session.user.id,{id:w.id,revision:w.revision,action:'COMPLETE',reason:'经办通过完成操作确认已办结'});});
    await revalidateMatter(current.procedure.matterId);return {ok:true};
  }
  const next = !current.completed;
  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    await tx.deadline.update({ where: { id }, data: { completed: next, completedAt: next ? new Date() : null } });
    if (next) await retireScheduleReminders(tx, "Deadline", id, new Date(), "CANCELLED");
  });
  if (!next) await refreshScheduleReminderAfterSave("Deadline", id);

  await audit({
    userId: session.user.id,
    action: next ? "DEADLINE_COMPLETE" : "DEADLINE_REOPEN",
    targetType: "Deadline",
    targetId: id
  });

  await revalidateMatter(current.procedure.matterId);
  return { ok: true };
}

export async function deleteDeadline(id: string) {
  if(await responsibilityReady(prisma))throw new ActionError("请在事项责任面板取消期限并填写原因，原记录保留");
  const session = await requireSession("schedule.write");
  const current = await prisma.deadline.findUnique({
    where: { id },
    include: { procedure: { select: { matterId: true } } }
  });
  if (!current) return { ok: false };
  await assertCanHandleMatter(session.user, current.procedure.matterId);
  await assertMatterWritable(current.procedure.matterId);

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    await tx.deadline.delete({ where: { id } });
    await retireScheduleReminders(tx, "Deadline", id, new Date(), "CANCELLED");
  });
  await audit({
    userId: session.user.id,
    action: "DEADLINE_DELETE",
    targetType: "Deadline",
    targetId: id
  });
  await revalidateMatter(current.procedure.matterId);
  return { ok: true };
}

// ============ Hearing ============

export async function addHearing(input: HearingCreateInput) {
  const session = await requireSession("schedule.write");
  const data = hearingCreateSchema.parse(input);

  const procedureForGuard = await prisma.matterProcedure.findUnique({
    where: { id: data.procedureId },
    select: { matterId: true }
  });
  if (!procedureForGuard) throw new ActionError("程序不存在");
  await assertCanHandleMatter(session.user, procedureForGuard.matterId);
  await assertMatterWritable(procedureForGuard.matterId);

  const created = await roleMutation(session.user, "schedule.write", async roleDb => roleDb.hearing.create({
    data: {
      procedureId: data.procedureId,
      title: data.title,
      startsAt: data.startsAt,
      endsAt: data.endsAt,
      room: data.room || null,
      address: data.address || null,
      judge: data.judge || null,
      contact: data.contact || null,
      notes: data.notes || null
    }
  }));

  const procedure = await prisma.matterProcedure.findUnique({
    where: { id: data.procedureId },
    select: { matterId: true }
  });

  if (procedure) {
    await roleMutation(session.user, "schedule.write", async roleDb => recordTimelineEvent(roleDb, {
        matterId: procedure.matterId,
        eventType: "HEARING_SCHEDULED",
        title: `开庭：${data.title}`,
        occurredAt: data.startsAt,
        refType: "Hearing",
        refId: created.id
      }));

    await audit({
      userId: session.user.id,
      action: "HEARING_CREATE",
      targetType: "Hearing",
      targetId: created.id,
      detail: { matterId: procedure.matterId, procedureId: data.procedureId }
    });
    await revalidateMatter(procedure.matterId);
  }

  await refreshScheduleReminderAfterSave("Hearing", created.id);
  return { ok: true, id: created.id };
}

export async function deleteHearing(id: string) {
  if(await responsibilityReady(prisma))throw new ActionError("请在事项责任面板取消开庭并填写原因，原记录保留");
  const session = await requireSession("schedule.write");
  const current = await prisma.hearing.findUnique({
    where: { id },
    include: { procedure: { select: { matterId: true } } }
  });
  if (!current) return { ok: false };
  await assertCanHandleMatter(session.user, current.procedure.matterId);
  await assertMatterWritable(current.procedure.matterId);

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "schedule.write");
    await tx.hearing.delete({ where: { id } });
    await retireScheduleReminders(tx, "Hearing", id, new Date(), "CANCELLED");
  });
  await audit({
    userId: session.user.id,
    action: "HEARING_DELETE",
    targetType: "Hearing",
    targetId: id
  });
  await revalidateMatter(current.procedure.matterId);
  return { ok: true };
}
