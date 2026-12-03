import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import {
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import type { RoleGrant } from "@/lib/roles/catalog";
import { auditTx } from "@/server/audit";
import {
  finishOperation,
  replayOrReserveOperation,
} from "@/server/crm/operation-receipt";
import type { RecordActivityInput } from "@/server/crm/schemas";

const EFFECTIVE_OUTCOMES = new Set([
  "CONNECTED",
  "VISIT_BOOKED",
  "DEFERRED",
  "NO_INTENT",
]);

type ActivityResult = {
  ok: true;
  id: string;
  effective: boolean;
};

function parseReplayResult(value: unknown): ActivityResult {
  if (
    value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "effective" in value &&
    typeof value.effective === "boolean"
  ) {
    return { ok: true, id: value.id, effective: value.effective };
  }
  throw new ActionError("操作结果异常，请刷新后重试");
}

export async function recordSalesLeadActivityTx(
  tx: Prisma.TransactionClient,
  actor: {
    id: string;
    role: string;
    rolePermissions?: RoleGrant[];
    managerAuthorized?: boolean;
  },
  data: RecordActivityInput,
  now = new Date(),
): Promise<ActivityResult> {
  const lead = await tx.salesLead.findFirst({
    where: {
      AND: [
        { id: data.salesLeadId },
        salesLeadVisibilityFilter(
          actor.id,
          actor.role,
          actor.rolePermissions,
          actor.managerAuthorized,
        ),
      ],
    },
    select: {
      id: true,
      clientId: true,
      ownerId: true,
      stage: true,
      intentLevel: true,
      lastEffectiveFollowUpAt: true,
      firstFollowUpDueAt: true,
      revision: true,
    },
  });
  if (!lead) throw new ActionError("销售机会不存在或无权操作");
  if (!canWriteSalesLead(actor, lead)) {
    throw new ActionError("无权操作该销售机会");
  }

  const operation = await replayOrReserveOperation(tx, {
    operationId: data.operationId,
    actorId: actor.id,
    action: "activity.create",
    targetId: data.salesLeadId,
    payload: data,
  });
  if (operation.replay) return parseReplayResult(operation.result);

  if (data.followUpId) {
    const followUp = await tx.clientFollowUp.findFirst({
      where: {
        id: data.followUpId,
        salesLeadId: data.salesLeadId,
        status: "PENDING",
      },
      select: { id: true },
    });
    if (!followUp) {
      throw new ActionError("跟进任务不存在或已处理");
    }
  }

  const activity = await tx.clientActivity.create({
    data: {
      salesLeadId: data.salesLeadId,
      clientId: lead.clientId,
      channel: data.channel,
      direction: data.direction,
      outcome: data.outcome,
      summary: data.summary,
      intentLevel: data.intentLevel ?? null,
      occurredAt: data.occurredAt,
      visitAt: data.visitAt ?? null,
      nextAction: data.nextAction || null,
      nextFollowUpAt: data.nextFollowUpAt ?? null,
      operationId: data.operationId,
      createdById: actor.id,
    },
    select: { id: true },
  });

  const effective = EFFECTIVE_OUTCOMES.has(data.outcome);
  const stage =
    data.outcome === "VISIT_BOOKED"
      ? "VISIT_BOOKED"
      : data.outcome === "NO_INTENT"
        ? "LOST"
        : lead.stage;
  const updated = await tx.salesLead.updateMany({
    where: { id: data.salesLeadId, revision: lead.revision },
    data: {
      lastEffectiveFollowUpAt: effective
        ? data.occurredAt
        : lead.lastEffectiveFollowUpAt,
      nextFollowUpAt: data.nextFollowUpAt ?? null,
      intentLevel: data.intentLevel ?? lead.intentLevel,
      firstFollowUpDueAt: effective ? null : lead.firstFollowUpDueAt,
      stage,
      revision: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    throw new ActionError("销售机会已被其他人更新，请刷新后重试");
  }

  if (data.followUpId) {
    const completed = await tx.clientFollowUp.updateMany({
      where: {
        id: data.followUpId,
        salesLeadId: data.salesLeadId,
        status: "PENDING",
      },
      data: {
        status: "DONE",
        completedAt: data.occurredAt,
        result: data.summary || data.outcome,
      },
    });
    if (completed.count !== 1) {
      throw new ActionError("跟进任务已被其他人处理，请刷新后重试");
    }
  }

  await auditTx(tx, {
    userId: actor.id,
    action: "CRM_SALES_LEAD_ACTIVITY",
    targetType: "SalesLead",
    targetId: data.salesLeadId,
    detail: {
      activityId: activity.id,
      channel: data.channel,
      outcome: data.outcome,
      effective,
      occurredAt: data.occurredAt.toISOString(),
      recordedAt: now.toISOString(),
      previousRevision: lead.revision,
      followUpId: data.followUpId ?? null,
    },
  });
  await finishOperation(tx, actor.id, data.operationId, {
    id: activity.id,
    effective,
  });

  return {
    ok: true,
    id: activity.id,
    effective,
  };
}
