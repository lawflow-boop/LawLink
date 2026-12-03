"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { auditTx } from "@/server/audit";
import {
  finishOperation,
  replayOrReserveOperation,
} from "./operation-receipt";

const claimSchema = z.object({
  salesLeadId: z.string().cuid(),
  operationId: z.string().uuid(),
});

function parseReplayResult(value: unknown) {
  if (
    value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string"
  ) {
    return { id: value.id };
  }
  throw new ActionError("操作结果异常，请刷新后重试");
}

export function assertClaimableLead(lead: {
  poolStatus: "POOL" | "OWNED" | "WARNING" | "CLOSED";
  ownerId: string | null;
  closedAt: Date | null;
}) {
  if (lead.closedAt) throw new ActionError("客户已关闭，不能领取");
  if (lead.poolStatus !== "POOL" || lead.ownerId) {
    throw new ActionError("该客户已被领取或已分配");
  }
}

export async function claimSalesLead(input: {
  salesLeadId: string;
  operationId: string;
}) {
  const { session, scope } = await requireCrmSession("crm.write");
  if (scope !== "OWN") {
    throw new ActionError("仅客户顾问可领取公海客户");
  }
  const data = claimSchema.parse(input);
  const now = new Date();

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const operation = await replayOrReserveOperation(tx, {
          operationId: data.operationId,
          actorId: session.user.id,
          action: "lead.claim",
          targetId: data.salesLeadId,
          payload: data,
        });
        if (operation.replay) {
          return { ok: true as const, ...parseReplayResult(operation.result) };
        }

        const lead = await tx.salesLead.findFirst({
          where: { id: data.salesLeadId },
          select: {
            id: true,
            revision: true,
            poolStatus: true,
            ownerId: true,
            closedAt: true,
          },
        });
        if (!lead) throw new ActionError("销售机会不存在");
        assertClaimableLead(lead);

        const rule = await tx.leadPoolRule.findUnique({
          where: { id: "default" },
          select: { version: true, firstFollowUpHours: true },
        });
        if (!rule) throw new ActionError("公海规则尚未初始化");
        const firstFollowUpDueAt = new Date(
          now.getTime() + rule.firstFollowUpHours * 3_600_000,
        );
        const changed = await tx.salesLead.updateMany({
          where: {
            id: data.salesLeadId,
            revision: lead.revision,
            poolStatus: "POOL",
            ownerId: null,
            closedAt: null,
          },
          data: {
            ownerId: session.user.id,
            ownerAssignedAt: now,
            firstFollowUpDueAt,
            poolStatus: "OWNED",
            poolEnteredAt: null,
            revision: { increment: 1 },
          },
        });
        if (changed.count !== 1) {
          throw new ActionError("该客户刚刚已被其他人领取");
        }

        await tx.salesLeadOwnershipEvent.create({
          data: {
            salesLeadId: data.salesLeadId,
            action: "CLAIM",
            fromOwnerId: null,
            toOwnerId: session.user.id,
            actorId: session.user.id,
            ruleVersion: rule.version,
            reason: "自行领取公海客户",
          },
        });
        await auditTx(tx, {
          userId: session.user.id,
          action: "CRM_POOL_CLAIM",
          targetType: "SalesLead",
          targetId: data.salesLeadId,
          detail: {
            previousRevision: lead.revision,
            ruleVersion: rule.version,
            firstFollowUpDueAt: firstFollowUpDueAt.toISOString(),
          },
        });
        await finishOperation(tx, session.user.id, data.operationId, {
          id: data.salesLeadId,
        });
        return { ok: true as const, id: data.salesLeadId };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15_000,
      },
    );

    revalidatePath("/crm");
    revalidatePath("/crm/pool");
    revalidatePath(`/crm/leads/${data.salesLeadId}`);
    return result;
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    ) {
      throw new ActionError("该客户刚刚已被其他人领取");
    }
    throw error;
  }
}
