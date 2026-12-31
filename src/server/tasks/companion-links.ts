import type { Prisma } from "@prisma/client";
import { wrongPurpose } from "@/lib/service-events/companion-evidence";
import { ActionError } from "@/lib/action-error";
import { parseCompanionMarker, companionItemByCode } from "@/lib/service-events/companion-checklist";
import { auditTx } from "@/server/audit";

type Db = Prisma.TransactionClient;

export function companionSource(description: string | null) {
  const mark = parseCompanionMarker(description);
  if (!mark) throw new ActionError("来源手续不存在");
  return [mark.sourceType, mark.sourceId, mark.code, mark.previousRound ?? "current"].join(":");
}

export async function requestSealLink(
  db: Db,
  actorId: string,
  taskId: string,
  matterId: string | null,
  sealId: string,
  procedureId: string | null,
) {
  const task = await db.task.findUniqueOrThrow({
    where: { id: taskId },
    include: { matter: { select: { deletedAt: true, status: true } } },
  });
  const marker = parseCompanionMarker(task.description);
  if (
    !matterId ||
    task.matterId !== matterId ||
    task.completed ||
    task.matter.deletedAt ||
    task.matter.status === "ARCHIVED" ||
    marker?.gate !== "SEAL_BACKFILL"
  )
    throw new ActionError("手续已变化或不属于本案用章");
  const origin =
    marker.sourceType === "DEADLINE"
      ? await db.deadline.findUniqueOrThrow({ where: { id: marker.sourceId } })
      : null;
  const seal = await db.sealRequest.findUniqueOrThrow({
    where: { id: sealId },
    select: { sealType: true, sealTypes: true, documentTitle: true, sealDocTypeLabel: true },
  });
  const sealTypes = seal.sealTypes?.length ? seal.sealTypes : [seal.sealType];
  if (
    sealTypes.some((t) => t === "CONTRACT_SEAL" || t === "FINANCE_SEAL") ||
    wrongPurpose(marker.code, seal.documentTitle + " " + seal.sealDocTypeLabel)
  )
    throw new ActionError("用章类型与手续不符，请核实文件用途");
  if (origin && procedureId && origin.procedureId !== procedureId)
    throw new ActionError("待盖章材料与手续程序不符");
  if (await db.companionEvidenceLink.count({ where: { taskId, state: "REQUESTED" } }))
    throw new ActionError("该手续已有在途用章，请核对原申请");
  await db.companionEvidenceLink.create({
    data: {
      actorId,
      taskId,
      sourceKey: companionSource(task.description),
      state: "REQUESTED",
      evidenceKey: "seal:" + sealId,
      snapshot: { matterId, procedureId: origin?.procedureId ?? null, code: marker.code },
    },
  });
}

export async function recordProof(
  db: Db,
  actorId: string,
  task: { id: string; description: string | null; matterId: string },
  detail: Record<string, unknown>,
) {
  const keys: Record<string, string> = {
    feeEntryId: "fee",
    reimbursementId: "reimbursement",
    serviceEventId: "event",
    documentId: "document",
    eventFileId: "document",
    sealRequestId: "seal",
    stampedDocId: "document",
    paymentRef: "paymentRef",
    receiptRef: "receiptRef",
  };
  const refs = Object.entries(keys).flatMap(([field, prefix]) =>
    detail[field] ? [prefix + ":" + detail[field]] : [],
  );
  if (!refs.length) throw new ActionError("缺少核验凭证");
  const request = await db.companionEvidenceLink.findFirst({ where: { taskId: task.id, state: "REQUESTED" } });
  if (request && !refs.includes(request.evidenceKey))
    throw new ActionError("该手续已关联其他用章申请，请核对原单");
  const snapshot = JSON.parse(JSON.stringify({ ...detail, refs, matterId: task.matterId }));
  await db.companionEvidenceLink.updateMany({
    where: { taskId: task.id, state: { in: ["REVIEW", "VERIFIED", "REQUESTED"] } },
    data: { state: "SUPERSEDED" },
  });
  await db.companionEvidenceLink.createMany({
    data: refs.map((evidenceKey) => ({
      actorId,
      taskId: task.id,
      sourceKey: companionSource(task.description),
      state: "VERIFIED",
      evidenceKey,
      snapshot,
    })),
  });
}
export async function pendingStamp(db: Db, id: string) {
  const link = await db.companionEvidenceLink.findFirst({
    where: { state: "REQUESTED", evidenceKey: "seal:" + id, task: { completed: false } },
    include: { task: { select: { description: true } } },
  });
  const marker = parseCompanionMarker(link?.task.description);
  if (!link || !marker) return null;
  return { taskId: link.taskId, label: companionItemByCode(marker.code)!.label };
}
export async function openPayments(db: Db, matterId: string) {
  const tasks = await db.task.findMany({
    where: { matterId, completed: false, description: { contains: "|gate=FINANCE_PAYMENT|" } },
    orderBy: { dueAt: "asc" },
    select: { id: true, description: true, dueAt: true },
  });
  return tasks.flatMap((task) => {
    const marker = parseCompanionMarker(task.description);
    if (marker?.gate !== "FINANCE_PAYMENT") return [];
    return [{ id: task.id, label: companionItemByCode(marker.code)!.label, dueAt: task.dueAt }];
  });
}

export async function reviewProof(db: Db, actorId: string, key: string, reason: string) {
  const links = await db.companionEvidenceLink.findMany({
    where: { evidenceKey: key, state: { in: ["VERIFIED", "REQUESTED"] } },
    include: {
      task: {
        include: { responsibility: true, matter: { select: { status: true, ownerId: true, deletedAt: true } } },
      },
    },
  });
  for (const { task } of links) {
    const moved = await db.companionEvidenceLink.updateMany({
      where: { taskId: task.id, state: { in: ["VERIFIED", "REQUESTED"] } },
      data: { state: "REVIEW" },
    });
    if (!moved.count) continue;
    const archived = task.matter.status === "ARCHIVED";
    const work = task.responsibility;
    const marker = parseCompanionMarker(task.description);
    if (!archived && !task.matter.deletedAt && task.completed && marker && work?.state === "DONE") {
      const siblings = await db.task.findMany({
        where: {
          matterId: task.matterId,
          completed: false,
          description: { contains: "|source=" + marker.sourceType + ":" + marker.sourceId + "]" },
        },
        select: { description: true },
      });
      const overlap = siblings.some((s) => {
        const m = parseCompanionMarker(s.description);
        return m?.code === marker.code && m.previousRound === marker.previousRound;
      });
      if (!overlap) {
        await db.workResponsibility.update({
          where: { id: work.id, revision: work.revision },
          data: { state: "OPEN", acceptedAt: null, closedAt: null, reason, revision: { increment: 1 } },
        });
        await db.task.update({ where: { id: task.id }, data: { completed: false, completedAt: null } });
      }
    }
    const recipients = await db.user.findMany({
      where: {
        active: true,
        id: { in: [task.assigneeId, task.matter.ownerId].filter((id): id is string => !!id) },
      },
      select: { id: true },
    });
    for (const person of recipients)
      await db.notification.create({
        data: {
          userId: person.id,
          type: "SYSTEM",
          priority: "HIGH",
          refType: "Task",
          refId: task.id,
          title: "关联凭证变化，请复核",
          content: reason + (archived ? "。原卷保留，请核对补充归档。" : "。请核对原办理结果和关联期限。"),
          href: "/matters/" + task.matterId + (archived ? "" : "#procedure-task-" + task.id),
        },
      });
    await auditTx(db, {
      userId: actorId,
      action: "TASK_COMPANION_REVIEW",
      targetType: "Task",
      targetId: task.id,
      detail: { key, reason, archived },
    });
  }
}

export async function reviewSubmission(db: Db, actorId: string, eventId: string, reason: string) {
  await reviewProof(db, actorId, "event:" + eventId, reason);
  const linked = await db.deadline.findMany({
    where: { completed: true, calc: { path: ["submission", "eventId"], equals: eventId } },
    select: {
      id: true,
      procedure: { select: { matterId: true, matter: { select: { ownerId: true } } } },
      responsibility: { select: { assigneeId: true } },
    },
  });
  for (const d of linked) {
    await db.notification.create({
      data: {
        userId: d.responsibility?.assigneeId ?? d.procedure.matter.ownerId,
        type: "SYSTEM",
        priority: "HIGH",
        refType: "Deadline",
        refId: d.id,
        title: "提交依据已变化，请核对已办结期限",
        content: reason + "。保留原期限处置结果，请核实是否需要重新办理。",
        href: "/matters/" + d.procedure.matterId,
      },
    });
  }
}
