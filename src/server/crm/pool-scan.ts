"use server";

import type { Prisma } from "@prisma/client";
import { audit } from "@/server/audit";
import { prisma } from "@/lib/prisma";
import { evaluateLeadPool } from "@/lib/crm/pool-policy";

const BATCH_SIZE = 200;
const leadSelect = {
  id: true,
  revision: true,
  ownerId: true,
  ownerAssignedAt: true,
  lastEffectiveFollowUpAt: true,
  nextFollowUpAt: true,
  firstFollowUpDueAt: true,
  protectionUntil: true,
  poolStatus: true,
  closedAt: true,
  client: { select: { name: true } },
  intake: {
    select: {
      status: true,
      matter: { select: { id: true } },
    },
  },
} satisfies Prisma.SalesLeadSelect;

type LeadRow = Prisma.SalesLeadGetPayload<{ select: typeof leadSelect }>;

export function shouldNotifyPoolWarning(input: {
  lastNotifiedAt: Date | null;
  now: Date;
}): boolean {
  if (!input.lastNotifiedAt) return true;
  return (
    input.lastNotifiedAt.toLocaleDateString("sv-SE", {
      timeZone: "Asia/Shanghai",
    }) !==
    input.now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })
  );
}

async function handleWarning(
  lead: LeadRow,
  decision: Extract<
    ReturnType<typeof evaluateLeadPool>,
    { status: "WARNING" }
  >,
  now: Date,
) {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.salesLead.updateMany({
      where: { id: lead.id, revision: lead.revision, closedAt: null },
      data: {
        poolStatus: "WARNING",
        revision: { increment: 1 },
      },
    });
    if (updated.count !== 1) return "skipped" as const;

    const lastNotification = await tx.notification.findFirst({
      where: {
        userId: lead.ownerId!,
        refType: "SalesLeadPool",
        refId: lead.id,
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (
      shouldNotifyPoolWarning({
        lastNotifiedAt: lastNotification?.createdAt ?? null,
        now,
      })
    ) {
      await tx.notification.create({
        data: {
          userId: lead.ownerId!,
          type: "SYSTEM",
          priority: "NORMAL",
          title: "客户跟进入口预警",
          content: `${lead.client.name} 已连续 ${decision.idleDays} 天无有效跟进`,
          href: `/crm/leads/${lead.id}`,
          refType: "SalesLeadPool",
          refId: lead.id,
        },
      });
    }
    return "warned" as const;
  });
}

async function handleReclaim(input: {
  lead: LeadRow;
  decision: Extract<
    ReturnType<typeof evaluateLeadPool>,
    { status: "POOL" }
  >;
  ruleVersion: number;
  now: Date;
}) {
  const { lead, decision, ruleVersion, now } = input;
  const returnReason =
    decision.reason === "FOLLOW_UP_MISSED"
      ? "首次跟进逾期"
      : `连续 ${decision.idleDays} 天无有效跟进`;

  return prisma.$transaction(async (tx) => {
    const current = await tx.salesLead.findFirst({
      where: { id: lead.id, closedAt: null },
      select: { id: true, revision: true, ownerId: true },
    });
    if (
      !current ||
      current.revision !== lead.revision ||
      !current.ownerId
    ) {
      return "skipped" as const;
    }

    const updated = await tx.salesLead.updateMany({
      where: { id: lead.id, revision: lead.revision, closedAt: null },
      data: {
        ownerId: null,
        lastOwnerId: current.ownerId,
        poolStatus: "POOL",
        poolEnteredAt: now,
        returnReason,
        revision: { increment: 1 },
      },
    });
    if (updated.count !== 1) return "skipped" as const;

    await tx.salesLeadOwnershipEvent.create({
      data: {
        salesLeadId: lead.id,
        action: "RECLAIM",
        fromOwnerId: current.ownerId,
        toOwnerId: null,
        actorId: null,
        ruleVersion,
        reason: returnReason,
      },
    });
    await tx.notification.create({
      data: {
        userId: current.ownerId,
        type: "SYSTEM",
        priority: "HIGH",
        title: "客户已进入公海",
        content: `${lead.client.name}：${returnReason}`,
        href: `/crm/leads/${lead.id}`,
        refType: "SalesLeadPool",
        refId: lead.id,
      },
    });
    await tx.leadPoolRule.update({
      where: { id: "default" },
      data: { lastScannedAt: now },
    });
    return "reclaimed" as const;
  });
}

export async function scanCrmLeadPool(now = new Date()) {
  const counters = {
    warnings: 0,
    reclaimed: 0,
    skipped: 0,
    failed: 0,
  };
  const rule = await prisma.leadPoolRule.findUnique({
    where: { id: "default" },
  });
  if (!rule?.enabled) return counters;

  let cursor: string | undefined;
  for (;;) {
    const leads = await prisma.salesLead.findMany({
      where: {
        closedAt: null,
        poolStatus: { in: ["OWNED", "WARNING"] },
      },
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: leadSelect,
    });

    for (const lead of leads) {
      try {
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

        if (decision.status === "WARNING") {
          if (!lead.ownerId) {
            counters.skipped += 1;
            continue;
          }
          const outcome = await handleWarning(lead, decision, now);
          if (outcome === "warned") counters.warnings += 1;
          else counters.skipped += 1;
          continue;
        }

        if (decision.status === "POOL") {
          const outcome = await handleReclaim({
            lead,
            decision,
            ruleVersion: rule.version,
            now,
          });
          if (outcome === "reclaimed") counters.reclaimed += 1;
          else counters.skipped += 1;
        }
      } catch {
        counters.failed += 1;
      }
    }

    if (leads.length < BATCH_SIZE) break;
    cursor = leads.at(-1)?.id;
    if (!cursor) break;
  }

  await prisma.leadPoolRule.update({
    where: { id: "default" },
    data: { lastScannedAt: now },
  });
  await audit({
    userId: null,
    action: "CRM_POOL_SCAN",
    targetType: "LeadPoolRule",
    targetId: "default",
    detail: {
      ...counters,
      ruleVersion: rule.version,
      scannedAt: now.toISOString(),
    },
  });
  return counters;
}
