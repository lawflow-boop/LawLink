"use server";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { ActionError } from "@/lib/action-error";
import { assertAssignableOwner } from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { resolveRoleUser } from "@/lib/roles/service";
import { auditTx } from "@/server/audit";
import {
  finishOperation,
  replayOrReserveOperation,
} from "./operation-receipt";

const assignSchema = z.object({
  salesLeadId: z.string().cuid(),
  ownerId: z.string().cuid(),
  reason: z.string().trim().min(1).max(500),
  operationId: z.string().uuid(),
});

const bulkAssignSchema = z.object({
  salesLeadIds: z
    .array(z.string().cuid())
    .min(1)
    .max(100)
    .transform((ids) => [...new Set(ids)])
    .pipe(z.array(z.string().cuid()).min(1).max(50)),
  ownerId: z.string().cuid(),
  reason: z.string().trim().min(1).max(500),
});

const protectSchema = z.object({
  salesLeadId: z.string().cuid(),
  until: z.coerce.date(),
  reason: z.string().trim().min(1).max(500),
});

const unprotectSchema = z.object({
  salesLeadId: z.string().cuid(),
  reason: z.string().trim().min(1).max(500),
});

const returnSchema = z.object({
  salesLeadId: z.string().cuid(),
  reason: z.string().trim().min(1).max(500),
  operationId: z.string().uuid(),
});

type OperationResult = { id: string; ownerId?: string };

function parseReplayResult(value: unknown): OperationResult {
  if (
    value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string"
  ) {
    return {
      id: value.id,
      ...("ownerId" in value && typeof value.ownerId === "string"
        ? { ownerId: value.ownerId }
        : {}),
    };
  }
  throw new ActionError("操作结果异常，请刷新后重试");
}

async function validateTargetOwner(ownerId: string) {
  const target = await prisma.user.findUnique({
    where: { id: ownerId },
    select: { active: true, role: true },
  });
  if (!target) throw new ActionError("负责人不存在");
  const resolved = await resolveRoleUser(ownerId, target.role);
  if (!resolved.enabled) throw new ActionError("销售账号已停用");
  assertAssignableOwner({ active: target.active, ...resolved });
}

async function firstFollowUpDueAt(
  tx: Prisma.TransactionClient,
  now: Date,
): Promise<Date> {
  const rule = await tx.leadPoolRule.findUnique({
    where: { id: "default" },
    select: { firstFollowUpHours: true },
  });
  if (!rule) throw new ActionError("公海规则尚未初始化");
  return new Date(now.getTime() + rule.firstFollowUpHours * 3_600_000);
}

export async function assignSalesLead(input: {
  salesLeadId: string;
  ownerId: string;
  reason: string;
  operationId: string;
}) {
  const { session } = await requireCrmSession("crm.pool.assign");
  const data = assignSchema.parse(input);
  await validateTargetOwner(data.ownerId);
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const operation = await replayOrReserveOperation(tx, {
      operationId: data.operationId,
      actorId: session.user.id,
      action: "lead.assign",
      targetId: data.salesLeadId,
      payload: data,
    });
    if (operation.replay) return parseReplayResult(operation.result);

    const lead = await tx.salesLead.findFirst({
      where: { id: data.salesLeadId },
      select: {
        id: true,
        revision: true,
        ownerId: true,
        closedAt: true,
      },
    });
    if (!lead) throw new ActionError("销售机会不存在");
    if (lead.closedAt) throw new ActionError("销售机会已关闭");
    if (lead.ownerId === data.ownerId) {
      throw new ActionError("该销售机会已分配给目标负责人");
    }

    const dueAt = await firstFollowUpDueAt(tx, now);
    const changed = await tx.salesLead.updateMany({
      where: { id: data.salesLeadId, revision: lead.revision, closedAt: null },
      data: {
        ownerId: data.ownerId,
        ownerAssignedAt: now,
        firstFollowUpDueAt: dueAt,
        poolStatus: "OWNED",
        poolEnteredAt: null,
        revision: { increment: 1 },
      },
    });
    if (changed.count !== 1) {
      throw new ActionError("销售机会已被其他人更新，请刷新后重试");
    }

    const ownershipAction = lead.ownerId ? "TRANSFER" : "ASSIGN";
    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: data.salesLeadId,
        action: ownershipAction,
        fromOwnerId: lead.ownerId,
        toOwnerId: data.ownerId,
        actorId: session.user.id,
        reason: data.reason,
      },
    });
    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_SALES_LEAD_ASSIGN",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: {
        ownershipAction,
        fromOwnerId: lead.ownerId,
        toOwnerId: data.ownerId,
        reason: data.reason,
        firstFollowUpDueAt: dueAt.toISOString(),
      },
    });
    await finishOperation(tx, session.user.id, data.operationId, {
      id: data.salesLeadId,
      ownerId: data.ownerId,
    });
    return { id: data.salesLeadId, ownerId: data.ownerId };
  });

  revalidatePath("/crm");
  revalidatePath("/crm/pool");
  revalidatePath(`/crm/leads/${data.salesLeadId}`);
  return { ok: true as const, ...result };
}

export async function bulkAssignSalesLeads(input: {
  salesLeadIds: string[];
  ownerId: string;
  reason: string;
}) {
  const { session } = await requireCrmSession("crm.pool.assign");
  const data = bulkAssignSchema.parse(input);
  await validateTargetOwner(data.ownerId);
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const leads = await tx.salesLead.findMany({
      where: { id: { in: data.salesLeadIds } },
      select: {
        id: true,
        revision: true,
        ownerId: true,
        closedAt: true,
      },
    });
    if (leads.length !== data.salesLeadIds.length) {
      throw new ActionError("部分销售机会不存在");
    }
    for (const lead of leads) {
      if (lead.closedAt) {
        throw new ActionError(`销售机会 ${lead.id} 已关闭`);
      }
      if (lead.ownerId && lead.ownerId !== data.ownerId) {
        throw new ActionError(`销售机会 ${lead.id} 已由其他负责人管理`);
      }
    }

    const dueAt = await firstFollowUpDueAt(tx, now);
    let changedCount = 0;
    for (const lead of leads.filter((row) => row.ownerId !== data.ownerId)) {
      const changed = await tx.salesLead.updateMany({
        where: { id: lead.id, revision: lead.revision, closedAt: null },
        data: {
          ownerId: data.ownerId,
          ownerAssignedAt: now,
          firstFollowUpDueAt: dueAt,
          poolStatus: "OWNED",
          poolEnteredAt: null,
          revision: { increment: 1 },
        },
      });
      if (changed.count !== 1) {
        throw new ActionError("销售机会已被其他人更新，请刷新后重试");
      }
      await tx.salesLeadOwnershipEvent.create({
        data: {
          salesLeadId: lead.id,
          action: lead.ownerId ? "TRANSFER" : "ASSIGN",
          fromOwnerId: lead.ownerId,
          toOwnerId: data.ownerId,
          actorId: session.user.id,
          reason: data.reason,
        },
      });
      changedCount += 1;
    }

    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_SALES_LEAD_ASSIGN_BULK",
      targetType: "SalesLead",
      targetId: data.ownerId,
      detail: {
        salesLeadIds: data.salesLeadIds,
        ownerId: data.ownerId,
        reason: data.reason,
        changedCount,
      },
    });
    return { count: changedCount };
  });

  revalidatePath("/crm");
  revalidatePath("/crm/pool");
  return { ok: true as const, ...result };
}

export async function protectSalesLead(input: {
  salesLeadId: string;
  until: Date | string;
  reason: string;
}) {
  const { session } = await requireCrmSession("crm.pool.assign");
  const data = protectSchema.parse(input);
  if (data.until <= new Date()) {
    throw new ActionError("保护截止时间必须晚于当前时间");
  }

  const result = await prisma.$transaction(async (tx) => {
    const lead = await tx.salesLead.findFirst({
      where: { id: data.salesLeadId },
      select: {
        id: true,
        revision: true,
        ownerId: true,
        closedAt: true,
      },
    });
    if (!lead) throw new ActionError("销售机会不存在");
    if (lead.closedAt) throw new ActionError("销售机会已关闭");
    if (!lead.ownerId) throw new ActionError("公海销售机会无需设置保护期");

    const changed = await tx.salesLead.updateMany({
      where: { id: data.salesLeadId, revision: lead.revision, closedAt: null },
      data: {
        protectionUntil: data.until,
        protectionReason: data.reason,
        protectedById: session.user.id,
        revision: { increment: 1 },
      },
    });
    if (changed.count !== 1) {
      throw new ActionError("销售机会已被其他人更新，请刷新后重试");
    }
    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: data.salesLeadId,
        action: "PROTECT",
        fromOwnerId: lead.ownerId,
        toOwnerId: lead.ownerId,
        actorId: session.user.id,
        protectedUntil: data.until,
        reason: data.reason,
      },
    });
    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_SALES_LEAD_PROTECT",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: {
        ownerId: lead.ownerId,
        until: data.until.toISOString(),
        reason: data.reason,
      },
    });
    return { id: data.salesLeadId };
  });

  revalidatePath("/crm");
  revalidatePath(`/crm/leads/${data.salesLeadId}`);
  return { ok: true as const, ...result };
}

export async function unprotectSalesLead(input: {
  salesLeadId: string;
  reason: string;
}) {
  const { session } = await requireCrmSession("crm.pool.assign");
  const data = unprotectSchema.parse(input);

  const result = await prisma.$transaction(async (tx) => {
    const lead = await tx.salesLead.findFirst({
      where: { id: data.salesLeadId },
      select: {
        id: true,
        revision: true,
        ownerId: true,
        closedAt: true,
      },
    });
    if (!lead) throw new ActionError("销售机会不存在");
    if (lead.closedAt) throw new ActionError("销售机会已关闭");

    const changed = await tx.salesLead.updateMany({
      where: { id: data.salesLeadId, revision: lead.revision, closedAt: null },
      data: {
        protectionUntil: null,
        protectionReason: null,
        protectedById: null,
        revision: { increment: 1 },
      },
    });
    if (changed.count !== 1) {
      throw new ActionError("销售机会已被其他人更新，请刷新后重试");
    }
    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: data.salesLeadId,
        action: "UNPROTECT",
        fromOwnerId: lead.ownerId,
        toOwnerId: lead.ownerId,
        actorId: session.user.id,
        reason: data.reason,
      },
    });
    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_SALES_LEAD_UNPROTECT",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: { ownerId: lead.ownerId, reason: data.reason },
    });
    return { id: data.salesLeadId };
  });

  revalidatePath("/crm");
  revalidatePath(`/crm/leads/${data.salesLeadId}`);
  return { ok: true as const, ...result };
}

export async function returnSalesLeadToPool(input: {
  salesLeadId: string;
  reason: string;
  operationId: string;
}) {
  const { session } = await requireCrmSession("crm.write");
  const data = returnSchema.parse(input);
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const operation = await replayOrReserveOperation(tx, {
      operationId: data.operationId,
      actorId: session.user.id,
      action: "lead.return",
      targetId: data.salesLeadId,
      payload: data,
    });
    if (operation.replay) return parseReplayResult(operation.result);

    const lead = await tx.salesLead.findFirst({
      where: { id: data.salesLeadId },
      select: {
        id: true,
        revision: true,
        ownerId: true,
        closedAt: true,
      },
    });
    if (!lead) throw new ActionError("销售机会不存在");
    if (lead.closedAt) throw new ActionError("销售机会已关闭");
    if (lead.ownerId !== session.user.id) {
      throw new ActionError("只能退回本人负责的销售机会");
    }

    await tx.clientFollowUp.updateMany({
      where: { salesLeadId: data.salesLeadId, status: "PENDING" },
      data: { status: "CANCELED" },
    });
    const changed = await tx.salesLead.updateMany({
      where: {
        id: data.salesLeadId,
        revision: lead.revision,
        ownerId: session.user.id,
        closedAt: null,
      },
      data: {
        ownerId: null,
        lastOwnerId: session.user.id,
        poolStatus: "POOL",
        poolEnteredAt: now,
        returnReason: data.reason,
        nextFollowUpAt: null,
        firstFollowUpDueAt: null,
        protectionUntil: null,
        protectionReason: null,
        protectedById: null,
        revision: { increment: 1 },
      },
    });
    if (changed.count !== 1) {
      throw new ActionError("销售机会已被其他人更新，请刷新后重试");
    }
    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: data.salesLeadId,
        action: "MANUAL_RETURN",
        fromOwnerId: session.user.id,
        toOwnerId: null,
        actorId: session.user.id,
        reason: data.reason,
      },
    });
    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_SALES_LEAD_RETURN",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: { reason: data.reason, previousRevision: lead.revision },
    });
    await finishOperation(tx, session.user.id, data.operationId, {
      id: data.salesLeadId,
    });
    return { id: data.salesLeadId };
  });

  revalidatePath("/crm");
  revalidatePath("/crm/pool");
  revalidatePath(`/crm/leads/${data.salesLeadId}`);
  return { ok: true as const, ...result };
}
