"use server";

import { ActionError } from "@/lib/action-error";
import {
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { auditTx } from "@/server/audit";
import {
  finishOperation,
  replayOrReserveOperation,
} from "@/server/crm/operation-receipt";
import {
  recordActivitySchema,
  type RecordActivityInput,
} from "@/server/crm/schemas";

const EFFECTIVE_OUTCOMES = new Set([
  "CONNECTED",
  "VISIT_BOOKED",
  "DEFERRED",
  "NO_INTENT",
]);

type ActivityResult = {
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
    return { id: value.id, effective: value.effective };
  }
  throw new ActionError("操作结果异常，请刷新后重试");
}

export async function recordSalesLeadActivity(input: RecordActivityInput) {
  const { session } = await requireCrmSession("crm.write");
  const data = recordActivitySchema.parse(input);

  return prisma.$transaction(async (tx) => {
    const lead = await tx.salesLead.findFirst({
      where: {
        AND: [
          { id: data.salesLeadId },
          salesLeadVisibilityFilter(
            session.user.id,
            session.user.role,
            session.user.rolePermissions,
            session.user.managerAuthorized,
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
    if (
      !canWriteSalesLead(
        {
          id: session.user.id,
          role: session.user.role,
          rolePermissions: session.user.rolePermissions,
          managerAuthorized: session.user.managerAuthorized,
        },
        lead,
      )
    ) {
      throw new ActionError("无权操作该销售机会");
    }

    const operation = await replayOrReserveOperation(tx, {
      operationId: data.operationId,
      actorId: session.user.id,
      action: "activity.create",
      targetId: data.salesLeadId,
      payload: data,
    });
    if (operation.replay) {
      return { ok: true as const, ...parseReplayResult(operation.result) };
    }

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
        createdById: session.user.id,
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
      userId: session.user.id,
      action: "CRM_SALES_LEAD_ACTIVITY",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: {
        activityId: activity.id,
        channel: data.channel,
        outcome: data.outcome,
        effective,
        occurredAt: data.occurredAt.toISOString(),
        previousRevision: lead.revision,
        followUpId: data.followUpId ?? null,
      },
    });
    await finishOperation(tx, session.user.id, data.operationId, {
      id: activity.id,
      effective,
    });

    return {
      ok: true as const,
      id: activity.id,
      effective,
    };
  });
}
