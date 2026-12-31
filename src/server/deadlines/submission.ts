import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { auditTx } from "@/server/audit";
import { assertDeadlineAction } from "@/lib/service-events/review";
import { serviceEventMetaSchema } from "@/lib/service-events/vocab";
import { changeWorkTx, responsibilityReady } from "@/server/reminders/responsibility";
import { retireScheduleReminders } from "@/server/reminders/schedule";
import { closeCompanionTaskTx, type CompanionActor } from "@/server/tasks/companion-core";

export async function finishSubmission(
  tx: Prisma.TransactionClient,
  actor: CompanionActor,
  data: {
    deadlineId: string;
    eventId: string;
    expectedEventVersion: number;
    note: string;
    receiptTaskId?: string;
    finish?: boolean;
    reuseConfirmed?: boolean;
  },
) {
  const deadline = await tx.deadline.findUniqueOrThrow({
    where: { id: data.deadlineId },
    include: {
      origin: { select: { meta: true } },
      procedure: { select: { matterId: true, matter: { select: { status: true, deletedAt: true } } } },
    },
  });
  if (deadline.procedure.matter.status === "ARCHIVED" || deadline.procedure.matter.deletedAt)
    throw new ActionError("案件已归档或不可用");
  if (data.finish !== false) assertDeadlineAction(deadline, "complete");
  const event = await tx.serviceEvent.findUnique({
    where: { id: data.eventId },
    select: { id: true, procedureId: true, kind: true, submittedAt: true, meta: true },
  });
  if (!event || event.procedureId !== deadline.procedureId)
    throw new ActionError("提交事件不存在或不属于本程序");
  if (event.kind !== "OUR_SUBMISSION") throw new ActionError("只能关联我方提交事件");
  const meta = serviceEventMetaSchema.safeParse(event.meta).data;
  if (!meta || meta.voided) throw new ActionError("提交事件无法读取或已作废");
  if (meta.version !== data.expectedEventVersion) throw new ActionError("提交事件已变化，请刷新后重试");
  const missing: string[] = [];
  if (!event.submittedAt) missing.push("提交时间");
  if (meta.verification.status === "NEEDS_CHECK") throw new ActionError("交邮或提交事实待复核，请先核实");
  if (
    meta.source.documentId &&
    !(await tx.document.count({
      where: {
        id: meta.source.documentId,
        matterId: deadline.procedure.matterId,
        deletedAt: null,
        isLatest: true,
        OR: [{ procedureId: null }, { procedureId: deadline.procedureId }],
      },
    }))
  )
    throw new ActionError("提交附件已失效或属于其他程序");
  if (!meta.source.receiptRef?.trim() && !meta.source.trackingNo?.trim() && !meta.source.documentId)
    missing.push("交邮凭证或回执");
  if (missing.length) throw new ActionError(`提交事件缺${missing.join("、")}，请先补录后继续追踪`);

  if (data.receiptTaskId)
    await closeCompanionTaskTx(tx, actor, {
      taskId: data.receiptTaskId,
      expectedDeadlineId: data.deadlineId,
      serviceEventId: event.id,
      eventVersion: meta.version,
      note: data.note,
      reuseConfirmed: data.reuseConfirmed,
    });
  if (data.finish === false) return;
  const completedAt = new Date();
  if (await responsibilityReady(tx)) {
    const rows = await tx.$queryRaw<{ id: string; revision: number; state: string }[]>`
        SELECT id, revision, state::text FROM "WorkResponsibility" WHERE "deadlineId" = ${data.deadlineId} FOR UPDATE`;
    const work = rows[0];
    if (!work) throw new ActionError("事项责任缺失");
    if (work.state !== "OPEN") throw new ActionError("事项已结束");
    await changeWorkTx(tx, actor.id, {
      id: work.id,
      revision: work.revision,
      action: "COMPLETE",
      reason: `关联提交事件：${meta.subject.name}（${event.submittedAt?.toISOString().slice(0, 10) ?? "无提交时间"}）`,
    });
  } else {
    await tx.deadline.update({ where: { id: data.deadlineId }, data: { completed: true, completedAt } });
  }
  await retireScheduleReminders(tx, "Deadline", data.deadlineId, completedAt, "CANCELLED");

  const calc =
    deadline.calc && typeof deadline.calc === "object" && !Array.isArray(deadline.calc) ? deadline.calc : {};
  await tx.deadline.update({
    where: { id: data.deadlineId },
    data: {
      calc: {
        ...calc,
        submission: {
          eventId: event.id,
          eventVersion: meta.version,
          submittedAt: event.submittedAt?.toISOString() ?? null,
          method: meta.method,
          receiptRef: meta.source.receiptRef ?? meta.source.trackingNo ?? null,
          linkedAt: completedAt.toISOString(),
          linkedBy: actor.id,
          note: data.note || null,
        },
      },
    },
  });
  await tx.notification.updateMany({
    where: { refType: "DeadlineDraft", refId: data.deadlineId, read: false },
    data: { read: true, readAt: completedAt },
  });
  await auditTx(tx, {
    userId: actor.id,
    action: "DEADLINE_COMPLETE_WITH_SUBMISSION",
    targetType: "Deadline",
    targetId: data.deadlineId,
    detail: {
      eventId: event.id,
      submittedAt: event.submittedAt?.toISOString() ?? null,
      method: meta.method,
      note: data.note || null,
    },
  });
}
