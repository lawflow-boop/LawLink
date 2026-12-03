"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import {
  assertAssignableOwner,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";
import { resolveRoleUser } from "@/lib/roles/service";
import { auditTx } from "@/server/audit";
import {
  createSalesLeadSchema,
  salesLeadListQuerySchema,
  type CreateSalesLeadInput,
  type SalesLeadListQuery,
} from "./schemas";
import { ensureClientSource } from "./sources";

export async function listSalesLeads(
  input: Partial<SalesLeadListQuery> = {},
) {
  const { session, scope } = await requireCrmSession("crm.read");
  const query = salesLeadListQuerySchema.parse(input);
  const visibility = salesLeadVisibilityFilter(
    session.user.id,
    session.user.role,
    session.user.rolePermissions,
    session.user.managerAuthorized,
  );
  const where: Prisma.SalesLeadWhereInput = {
    AND: [
      visibility,
      query.scope === "mine" ? { ownerId: session.user.id } : {},
      query.scope === "all" && scope === "OWN"
        ? { ownerId: session.user.id }
        : {},
      query.scope === "pool"
        ? { poolStatus: "POOL", closedAt: null }
        : {},
      query.stage ? { stage: query.stage } : {},
      query.intentLevel ? { intentLevel: query.intentLevel } : {},
      query.ownerId ? { ownerId: query.ownerId } : {},
      query.poolStatus ? { poolStatus: query.poolStatus } : {},
      query.search
        ? {
            OR: [
              {
                title: {
                  contains: query.search,
                  mode: "insensitive",
                },
              },
              {
                client: {
                  name: {
                    contains: query.search,
                    mode: "insensitive",
                  },
                },
              },
              { client: { phone: { contains: query.search } } },
            ],
          }
        : {},
    ],
  };

  const [items, total] = await Promise.all([
    prisma.salesLead.findMany({
      where,
      orderBy: [
        { nextFollowUpAt: { sort: "asc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        client: {
          select: { id: true, name: true, type: true, phone: true },
        },
        owner: { select: { id: true, name: true } },
        source: true,
        _count: { select: { activities: true, followUps: true } },
      },
    }),
    prisma.salesLead.count({ where }),
  ]);

  return {
    items,
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function createSalesLead(input: CreateSalesLeadInput) {
  const { session, scope } = await requireCrmSession("crm.write");
  const data = createSalesLeadSchema.parse(input);
  const ownerId =
    scope === "ALL" && data.ownerId ? data.ownerId : session.user.id;

  const client = await prisma.client.findFirst({
    where: { id: data.clientId, deletedAt: null },
    select: { id: true },
  });
  if (!client) throw new ActionError("客户不存在或已停用");

  if (ownerId !== session.user.id) {
    const target = await prisma.user.findUnique({
      where: { id: ownerId },
      select: { active: true, role: true },
    });
    if (!target) throw new ActionError("负责人不存在");
    const targetRole = await resolveRoleUser(ownerId, target.role);
    if (!targetRole.enabled) throw new ActionError("销售账号已停用");
    assertAssignableOwner({ active: target.active, ...targetRole });
  }

  const source = data.sourceName
    ? await ensureClientSource(data.sourceName, session.user.id)
    : null;

  let lead: { id: string; clientId: string };
  try {
    lead = await prisma.$transaction(async (tx) => {
      const open = await tx.salesLead.findFirst({
        where: { clientId: data.clientId, closedAt: null },
        select: { id: true },
      });
      if (open) throw new ActionError("该客户已有进行中的销售机会");

      const created = await tx.salesLead.create({
        data: {
          clientId: data.clientId,
          title: data.title,
          summary: data.summary || null,
          sourceId: source?.id,
          ownerId,
          createdById: session.user.id,
          stage: data.stage,
          intentLevel: data.intentLevel ?? null,
          ownerAssignedAt: new Date(),
          firstFollowUpDueAt: null,
          nextFollowUpAt: data.nextFollowUpAt ?? null,
          poolStatus: "OWNED",
          poolEnteredAt: null,
        },
        select: { id: true, clientId: true },
      });

      await tx.salesLeadOwnershipEvent.create({
        data: {
          salesLeadId: created.id,
          action: "ASSIGN",
          toOwnerId: ownerId,
          actorId: session.user.id,
          reason: "创建销售机会",
        },
      });
      await auditTx(tx, {
        userId: session.user.id,
        action: "CRM_SALES_LEAD_CREATE",
        targetType: "SalesLead",
        targetId: created.id,
        detail: {
          clientId: created.clientId,
          ownerId,
          title: data.title,
          sourceId: source?.id ?? null,
        },
      });
      return created;
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new ActionError("该客户已有进行中的销售机会");
    }
    throw error;
  }

  revalidatePath("/crm");
  revalidatePath("/clients");
  return { ok: true as const, id: lead.id };
}
