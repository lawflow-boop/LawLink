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
import { crmScopeFor } from "@/lib/roles/catalog";
import { resolveRoleUser } from "@/lib/roles/service";
import {
  createSalesLeadSchema,
  salesLeadListQuerySchema,
  type CreateSalesLeadInput,
  type SalesLeadListQuery,
} from "./schemas";
import { createSalesLeadCore } from "./leads-core";
import { ensureClientSource } from "./sources";

const salesLeadListSelect = {
  id: true,
  title: true,
  contactName: true,
  contactPhone: true,
  ownerId: true,
  stage: true,
  intentLevel: true,
  nextFollowUpAt: true,
  lastEffectiveFollowUpAt: true,
  poolStatus: true,
  client: {
    select: {
      id: true,
      name: true,
      type: true,
      phone: true,
    },
  },
  source: {
    select: { name: true },
  },
} satisfies Prisma.SalesLeadSelect;

type SalesLeadListRow = Prisma.SalesLeadGetPayload<{
  select: typeof salesLeadListSelect;
}>;

function salesLeadListSearchWhere(
  search: string,
  queryScope: SalesLeadListQuery["scope"],
  userId: string,
  writeScope: ReturnType<typeof crmScopeFor>,
): Prisma.SalesLeadWhereInput {
  const textPredicates: Prisma.SalesLeadWhereInput[] = [
    {
      title: {
        contains: search,
        mode: "insensitive",
      },
    },
    {
      client: {
        name: {
          contains: search,
          mode: "insensitive",
        },
      },
    },
  ];
  if (queryScope === "pool") {
    return { OR: textPredicates };
  }

  const ownerGuard =
    queryScope === "mine" || writeScope !== "ALL"
      ? { ownerId: userId }
      : { ownerId: { not: null } };
  return {
    OR: [
      ...textPredicates,
      {
        AND: [
          { poolStatus: { not: "POOL" } },
          ownerGuard,
          {
            OR: [
              { client: { phone: { contains: search } } },
              { contactPhone: { contains: search } },
            ],
          },
        ],
      },
    ],
  };
}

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
  const writeScope = crmScopeFor(session.user, "crm.write");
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
        ? salesLeadListSearchWhere(
            query.search,
            query.scope,
            session.user.id,
            writeScope,
          )
        : {},
    ],
  };

  const [items, total] = await Promise.all([
    prisma.salesLead.findMany({
      where,
      select: salesLeadListSelect,
      orderBy: [
        { nextFollowUpAt: { sort: "asc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.salesLead.count({ where }),
  ]);

  const safeItems = (items as SalesLeadListRow[]).map((lead) => {
    const canViewContact =
      query.scope !== "pool" &&
      lead.poolStatus !== "POOL" &&
      lead.ownerId !== null &&
      (lead.ownerId === session.user.id || writeScope === "ALL");
    return {
      id: lead.id,
      title: lead.title,
      ...(canViewContact
        ? {
            contactName: lead.contactName,
            contactPhone: lead.contactPhone,
          }
        : {}),
      ownerId: lead.ownerId,
      stage: lead.stage,
      intentLevel: lead.intentLevel,
      nextFollowUpAt: lead.nextFollowUpAt,
      lastEffectiveFollowUpAt: lead.lastEffectiveFollowUpAt,
      poolStatus: lead.poolStatus,
      client: {
        id: lead.client.id,
        name: lead.client.name,
        type: lead.client.type,
        ...(canViewContact ? { phone: lead.client.phone } : {}),
      },
      source: lead.source ? { name: lead.source.name } : null,
    };
  });

  return {
    items: safeItems,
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

      return createSalesLeadCore(tx, {
        clientId: data.clientId,
        title: data.title,
        summary: data.summary,
        sourceId: source?.id,
        ownerId,
        createdById: session.user.id,
        stage: data.stage,
        intentLevel: data.intentLevel,
        nextFollowUpAt: data.nextFollowUpAt,
      });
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
