import type { Prisma } from "@prisma/client";
import { evaluateLeadPool } from "@/lib/crm/pool-policy";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { crmScopeFor } from "@/lib/roles/catalog";

const DAY_MS = 86_400_000;

type AnalyticsScope = "ALL" | "OWN";

function leadScopeWhere(
  scope: AnalyticsScope,
  userId: string,
): Prisma.SalesLeadWhereInput {
  return scope === "ALL"
    ? {}
    : {
        AND: [
          {
            OR: [{ ownerId: userId }, { createdById: userId }],
          },
        ],
      };
}

function eventScopeWhere(
  scope: AnalyticsScope,
  userId: string,
): Prisma.SalesLeadOwnershipEventWhereInput {
  return scope === "ALL"
    ? {}
    : {
        OR: [
          { actorId: userId },
          { fromOwnerId: userId },
          { toOwnerId: userId },
        ],
      };
}

export function rate(numerator: number, denominator: number) {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

export async function getCrmAnalytics(input: {
  from: Date | string;
  to: Date | string;
}) {
  const { session, scope: readScope } = await requireCrmSession("crm.read");
  const from = new Date(input.from);
  const to = new Date(input.to);
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    from >= to
  ) {
    throw new Error("统计时间范围无效");
  }

  const analyticsScope = crmScopeFor(session.user, "crm.analytics");
  const scope: AnalyticsScope =
    readScope === "ALL" || analyticsScope === "ALL" ? "ALL" : "OWN";
  const leadWhere = leadScopeWhere(scope, session.user.id);
  const eventWhere = eventScopeWhere(scope, session.user.id);
  const range = { gte: from, lt: to };
  const now = new Date();

  const [
    leads,
    currentlyPooled,
    activeLeads,
    events,
    poolEntryEvents,
    claimEvents,
    rule,
  ] =
    await Promise.all([
      prisma.salesLead.findMany({
        where: {
          ...leadWhere,
          createdAt: range,
        },
        select: {
          id: true,
          createdAt: true,
          lastEffectiveFollowUpAt: true,
          intentLevel: true,
          stage: true,
          source: { select: { id: true, name: true } },
          intake: { select: { id: true } },
        },
      }),
      prisma.salesLead.count({
        where: {
          ...leadWhere,
          closedAt: null,
          ownerId: null,
          poolStatus: "POOL",
        },
      }),
      prisma.salesLead.findMany({
        where: {
          ...leadWhere,
          closedAt: null,
          ownerId: { not: null },
          poolStatus: { in: ["OWNED", "WARNING"] },
        },
        select: {
          id: true,
          ownerAssignedAt: true,
          lastEffectiveFollowUpAt: true,
          nextFollowUpAt: true,
          firstFollowUpDueAt: true,
          protectionUntil: true,
          poolStatus: true,
          closedAt: true,
          intake: {
            select: {
              status: true,
              matter: { select: { id: true } },
            },
          },
        },
      }),
      prisma.salesLeadOwnershipEvent.groupBy({
        by: ["action"],
        where: {
          ...eventWhere,
          createdAt: range,
          action: {
            in: ["RECLAIM", "MANUAL_RETURN", "CLAIM", "ASSIGN", "TRANSFER"],
          },
        },
        _count: { _all: true },
      }),
      prisma.salesLeadOwnershipEvent.findMany({
        where: {
          ...eventWhere,
          createdAt: range,
          action: { in: ["RECLAIM", "MANUAL_RETURN"] },
        },
        select: {
          salesLeadId: true,
          salesLead: {
            select: {
              intake: { select: { id: true } },
            },
          },
        },
      }),
      prisma.salesLeadOwnershipEvent.findMany({
        where: {
          ...eventWhere,
          createdAt: range,
          action: "CLAIM",
        },
        orderBy: { createdAt: "asc" },
        select: {
          salesLeadId: true,
          createdAt: true,
        },
      }),
      prisma.leadPoolRule.findUnique({
        where: { id: "default" },
        select: {
          warningDays: true,
          graceDays: true,
          firstFollowUpHours: true,
        },
      }),
    ]);

  let averagePoolToClaimHours: number | null = null;
  if (claimEvents.length > 0) {
    const claimLeadIds = [...new Set(claimEvents.map((row) => row.salesLeadId))];
    const entryEvents = await prisma.salesLeadOwnershipEvent.findMany({
      where: {
        salesLeadId: { in: claimLeadIds },
        action: { in: ["RECLAIM", "MANUAL_RETURN"] },
        createdAt: { lt: to },
      },
      orderBy: { createdAt: "asc" },
      select: {
        salesLeadId: true,
        createdAt: true,
      },
    });
    const entriesByLead = new Map<string, Date[]>();
    for (const entry of entryEvents) {
      const dates = entriesByLead.get(entry.salesLeadId) ?? [];
      dates.push(entry.createdAt);
      entriesByLead.set(entry.salesLeadId, dates);
    }
    const durations: number[] = [];
    for (const claim of claimEvents) {
      const entry = (entriesByLead.get(claim.salesLeadId) ?? [])
        .filter((date) => date <= claim.createdAt)
        .at(-1);
      if (entry) {
        durations.push(
          (claim.createdAt.getTime() - entry.getTime()) / 3_600_000,
        );
      }
    }
    if (durations.length > 0) {
      averagePoolToClaimHours =
        Math.round(
          (durations.reduce((sum, hours) => sum + hours, 0) /
            durations.length) *
            10,
        ) / 10;
    }
  }

  const eventCounts = new Map(
    events.map((row) => [row.action, row._count._all]),
  );
  const warningWindowEnd = new Date(now.getTime() + 7 * DAY_MS);
  const warningsNextSevenDays = rule
    ? activeLeads.filter((lead) => {
        const decision = evaluateLeadPool({
          now,
          warningDays: rule.warningDays,
          graceDays: rule.graceDays,
          firstFollowUpHours: rule.firstFollowUpHours,
          ownerAssignedAt: lead.ownerAssignedAt,
          lastEffectiveFollowUpAt: lead.lastEffectiveFollowUpAt,
          nextFollowUpAt: lead.nextFollowUpAt,
          protectionUntil: lead.protectionUntil,
          poolStatus: lead.poolStatus,
          firstFollowUpDueAt: lead.firstFollowUpDueAt,
          hasOpenIntake: Boolean(
            lead.intake &&
              lead.intake.status !== "DECLINED" &&
              lead.intake.status !== "VOID",
          ),
          hasMatter: Boolean(lead.intake?.matter),
          closedAt: lead.closedAt,
        });
        return decision.status === "WARNING" && decision.dueAt <= warningWindowEnd;
      }).length
    : 0;

  const firstResponseCount = leads.filter((lead) => {
    if (!lead.lastEffectiveFollowUpAt) return false;
    const elapsed =
      lead.lastEffectiveFollowUpAt.getTime() - lead.createdAt.getTime();
    return elapsed >= 0 && elapsed <= DAY_MS;
  }).length;

  const intentDistribution = { A: 0, B: 0, C: 0 };
  for (const lead of leads) {
    if (lead.intentLevel) intentDistribution[lead.intentLevel] += 1;
  }

  const sourceRows = new Map<
    string,
    { id: string; name: string; leads: number; intakes: number }
  >();
  for (const lead of leads) {
    if (!lead.source) continue;
    const row =
      sourceRows.get(lead.source.id) ??
      {
        id: lead.source.id,
        name: lead.source.name,
        leads: 0,
        intakes: 0,
      };
    row.leads += 1;
    if (lead.intake) row.intakes += 1;
    sourceRows.set(lead.source.id, row);
  }
  const sources = [...sourceRows.values()]
    .map((row) => ({
      ...row,
      conversionRate: rate(row.intakes, row.leads),
    }))
    .sort((left, right) => right.leads - left.leads);

  const pooledLeadIds = new Set(poolEntryEvents.map((row) => row.salesLeadId));
  const pooledWithIntake = new Set(
    poolEntryEvents
      .filter((row) => Boolean(row.salesLead.intake))
      .map((row) => row.salesLeadId),
  );

  return {
    scope,
    from: from.toISOString(),
    to: to.toISOString(),
    newLeads: leads.length,
    currentlyPooled,
    warningsNextSevenDays,
    automaticReclaims: eventCounts.get("RECLAIM") ?? 0,
    manualReturns: eventCounts.get("MANUAL_RETURN") ?? 0,
    claims: eventCounts.get("CLAIM") ?? 0,
    managerAssignments:
      (eventCounts.get("ASSIGN") ?? 0) + (eventCounts.get("TRANSFER") ?? 0),
    firstResponseRate: rate(firstResponseCount, leads.length),
    averagePoolToClaimHours,
    poolToIntakeConversionRate: rate(pooledWithIntake.size, pooledLeadIds.size),
    intentDistribution,
    sources,
  };
}
