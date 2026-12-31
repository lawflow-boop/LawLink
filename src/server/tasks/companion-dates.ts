import type { Prisma } from "@prisma/client";
import { auditTx } from "@/server/audit";
import { shDayKey } from "@/lib/ui/sh-time";
import { parseCompanionMarker, type CompanionSourceType } from "@/lib/service-events/companion-checklist";

type Db = Prisma.TransactionClient;
export async function lockCompanionSource(db: Db, type: CompanionSourceType, id: string) {
  if (type === "DEADLINE") await db.$queryRaw`SELECT id FROM "Deadline" WHERE id=${id} FOR UPDATE`;
  else await db.$queryRaw`SELECT id FROM "PreservationProperty" WHERE id=${id} FOR UPDATE`;
}

// 主记录已在同一事务中更新并持有行锁。只跟随仍使用原时刻的未结手续。
export async function syncCompanionDates(
  db: Db,
  userId: string,
  matterId: string,
  type: CompanionSourceType,
  id: string,
  previous: Date,
  next: Date,
) {
  if (+previous === +next) return;
  if (type === "PRESERVATION_PROPERTY")
    return flagCompanions(db, userId, matterId, type, id, "已登记新一轮续封，上轮手续日期保留", previous);
  const notices = await db.companionEvidenceLink.findMany({
    where: { state: "NOTICE", evidenceKey: "notice:" + id, task: { completed: false, matterId } },
    select: { taskId: true },
  });
  const tasks = await db.task.findMany({
    where: {
      matterId,
      completed: false,
      OR: [
        { description: { contains: `|source=${type}:${id}]` } },
        { id: { in: notices.map((n) => n.taskId) } },
      ],
    },
    select: { id: true, dueAt: true, description: true, assigneeId: true, title: true },
  });
  for (const task of tasks) {
    const source = parseCompanionMarker(task.description);
    const byNotice = notices.some((n) => n.taskId === task.id);
    if (source?.sourceType !== type || (!byNotice && source.sourceId !== id)) continue;
    const independent = await db.companionEvidenceLink.count({ where: { taskId: task.id, state: "NOTICE" } });
    const follow = (!independent || byNotice) && task.dueAt?.getTime() === +previous;
    if (follow) {
      const open = await db.workResponsibility.findFirst({ where: { taskId: task.id, state: "OPEN" } });
      if (open)
        await db.notification.updateMany({
          where: {
            refType: "WorkResponsibility",
            refId: open.id,
            read: false,
            id: { startsWith: "workreminder_" },
          },
          data: { read: true, readAt: new Date(), title: "手续日期已更新" },
        });
      await db.workResponsibility.updateMany({
        where: { taskId: task.id, state: "OPEN" },
        data: { acceptedAt: null, revision: { increment: 1 } },
      });
      const updated = await db.task.updateMany({
        where: { id: task.id, completed: false, dueAt: previous },
        data: { dueAt: next },
      });
      if (!updated.count) continue;
    }
    if (task.assigneeId)
      await db.notification.create({
        data: {
          userId: task.assigneeId,
          type: "SYSTEM",
          priority: "HIGH",
          refType: "Task",
          refId: task.id,
          href: `/matters/${matterId}`,
          title: follow ? "配套手续已随节点改期" : "节点改期，请复核另定的手续日期",
          content: `${task.title} · 节点改为 ${shDayKey(next)}${follow ? "" : "，手续日期未自动调整"}`,
        },
      });
    await auditTx(db, {
      userId,
      action: "TASK_COMPANION_DATE",
      targetType: "Task",
      targetId: task.id,
      detail: {
        sourceId: id,
        follow,
        previous: previous.toISOString(),
        next: next.toISOString(),
        taskDate: task.dueAt?.toISOString(),
      },
    });
  }
}

// 来源取消时由经办决定保留或取消。续封换轮后，旧手续独立保留原办理日期。
export async function flagCompanions(
  db: Db,
  userId: string,
  matterId: string,
  type: CompanionSourceType,
  id: string,
  reason: string,
  retireRound?: Date,
) {
  const notices =
    type === "DEADLINE"
      ? await db.companionEvidenceLink.findMany({
          where: { state: "NOTICE", evidenceKey: "notice:" + id, task: { matterId, completed: false } },
          select: { id: true, taskId: true },
        })
      : [];
  if (notices.length)
    await db.companionEvidenceLink.updateMany({
      where: { id: { in: notices.map((n) => n.id) } },
      data: { state: "REVIEW" },
    });
  const tasks = await db.task.findMany({
    where: {
      matterId,
      OR: [
        { description: { contains: `|source=${type}:${id}]` } },
        { id: { in: notices.map((n) => n.taskId) } },
      ],
      ...(retireRound ? {} : { completed: false }),
    },
  });
  for (const task of tasks) {
    const marker = parseCompanionMarker(task.description);
    if (
      !marker ||
      marker.previousRound ||
      (marker.sourceId !== id && !notices.some((n) => n.taskId === task.id)) ||
      marker.sourceType !== type
    )
      continue;
    if (retireRound)
      await db.task.update({
        where: { id: task.id },
        data: {
          description: task.description + "\n[历史轮次:" + retireRound.toISOString() + "]",
          ...(!task.completed
            ? { title: ("上轮 " + shDayKey(retireRound) + " · " + task.title).slice(0, 200) }
            : {}),
        },
      });
    if (task.completed) continue;
    if (task.assigneeId)
      await db.notification.create({
        data: {
          userId: task.assigneeId,
          type: "SYSTEM",
          priority: "HIGH",
          refType: "Task",
          refId: task.id,
          href: "/matters/" + matterId + "#procedure-task-" + task.id,
          title: "请复核关联手续",
          content: reason + "，请核对是否继续办理或从日程取消。" + task.title,
        },
      });
    await auditTx(db, {
      userId,
      action: "TASK_COMPANION_REVIEW",
      targetType: "Task",
      targetId: task.id,
      detail: { reason, sourceId: id },
    });
  }
}
