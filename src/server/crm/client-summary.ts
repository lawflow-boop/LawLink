import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { salesLeadVisibilityFilter } from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";

export type ClientCrmSummary = {
  id: string;
  title: string;
  stage: string;
  intentLevel: string | null;
  poolStatus: string;
  ownerName: string | null;
  nextFollowUpAt: Date | null;
  lastEffectiveFollowUpAt: Date | null;
  followUps: Array<{
    id: string;
    title: string;
    type: string;
    dueAt: Date;
    status: string;
  }>;
  latestActivity: {
    summary: string;
    outcome: string;
    occurredAt: Date;
  } | null;
};

type ClientCrmSummaryDatabase = Pick<PrismaClient, "salesLead">;

export async function getClientCrmSummary(
  clientId: string,
  deps: {
    requireCrmSession?: typeof requireCrmSession;
    db?: ClientCrmSummaryDatabase;
  } = {},
): Promise<ClientCrmSummary | null> {
  const { session } = await (
    deps.requireCrmSession ?? requireCrmSession
  )("crm.read");
  const db = deps.db ?? prisma;
  const visibility = salesLeadVisibilityFilter(
    session.user.id,
    session.user.role,
    session.user.rolePermissions,
    session.user.managerAuthorized,
  );

  const lead = await db.salesLead.findFirst({
    where: {
      AND: [visibility, { clientId, closedAt: null }],
    },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      stage: true,
      intentLevel: true,
      poolStatus: true,
      nextFollowUpAt: true,
      lastEffectiveFollowUpAt: true,
      owner: { select: { name: true } },
      followUps: {
        where: { status: "PENDING" },
        orderBy: [{ dueAt: "asc" }, { priority: "desc" }],
        take: 5,
        select: {
          id: true,
          title: true,
          type: true,
          dueAt: true,
          status: true,
        },
      },
      activities: {
        orderBy: { occurredAt: "desc" },
        take: 1,
        select: {
          summary: true,
          outcome: true,
          occurredAt: true,
        },
      },
    },
  });

  if (!lead) return null;

  return {
    id: lead.id,
    title: lead.title,
    stage: lead.stage,
    intentLevel: lead.intentLevel,
    poolStatus: lead.poolStatus,
    ownerName: lead.owner?.name ?? null,
    nextFollowUpAt: lead.nextFollowUpAt,
    lastEffectiveFollowUpAt: lead.lastEffectiveFollowUpAt,
    followUps: lead.followUps,
    latestActivity: lead.activities[0] ?? null,
  };
}
