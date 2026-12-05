"use server";

import { z } from "zod/v3";
import { revalidatePath } from "next/cache";
import { ActionError } from "@/lib/action-error";
import {
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { auditTx } from "@/server/audit";
import { assertCanHandOffSalesLead } from "./conversion";
import {
  finishOperation,
  replayOrReserveOperation,
} from "./operation-receipt";

const handoffSchema = z.object({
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

export async function handOffSalesLead(input: {
  salesLeadId: string;
  operationId: string;
}) {
  const { session } = await requireCrmSession("crm.write");
  const data = handoffSchema.parse(input);

  const result = await prisma.$transaction(async (tx) => {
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
        ownerId: true,
        stage: true,
        closedAt: true,
        revision: true,
      },
    });
    if (!lead) throw new ActionError("销售机会不存在或无权操作");
    if (!canWriteSalesLead(session.user, lead)) {
      throw new ActionError("无权操作该销售机会");
    }
    assertCanHandOffSalesLead(lead);

    const operation = await replayOrReserveOperation(tx, {
      operationId: data.operationId,
      actorId: session.user.id,
      action: "lead.handoff",
      targetId: data.salesLeadId,
      payload: data,
    });
    if (operation.replay) return parseReplayResult(operation.result);

    if (lead.stage !== "HANDED_TO_LAWYER") {
      const changed = await tx.salesLead.updateMany({
        where: {
          id: data.salesLeadId,
          revision: lead.revision,
          closedAt: null,
        },
        data: {
          stage: "HANDED_TO_LAWYER",
          revision: { increment: 1 },
        },
      });
      if (changed.count !== 1) {
        throw new ActionError("销售机会已被其他人更新，请刷新后重试");
      }
    }

    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_LEAD_HANDOFF",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: {
        previousStage: lead.stage,
        previousRevision: lead.revision,
      },
    });
    await finishOperation(tx, session.user.id, data.operationId, {
      id: data.salesLeadId,
    });
    return { id: data.salesLeadId };
  });

  revalidatePath("/crm");
  revalidatePath(`/crm/leads/${data.salesLeadId}`);
  return { ok: true as const, ...result };
}
