"use server";

import { revalidatePath } from "next/cache";
import { ActionError } from "@/lib/action-error";
import { evaluateLeadPool } from "@/lib/crm/pool-policy";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { auditTx } from "@/server/audit";
import {
  leadPoolRuleSchema,
  type LeadPoolRuleInput,
} from "./schemas";

const PREVIEW_BATCH_SIZE = 200;

function ruleValues(input: LeadPoolRuleInput) {
  return {
    enabled: input.enabled,
    warningDays: input.warningDays,
    graceDays: input.graceDays,
    firstFollowUpHours: input.firstFollowUpHours,
    maxActiveLeads: input.maxActiveLeads ?? null,
  };
}

export async function getLeadPoolRule() {
  await requireCrmSession("crm.rules.manage");
  return prisma.leadPoolRule.upsert({
    where: { id: "default" },
    create: { id: "default" },
    update: {},
  });
}

export async function saveLeadPoolRule(input: LeadPoolRuleInput) {
  const { session } = await requireCrmSession("crm.rules.manage");
  const data = leadPoolRuleSchema.parse(input);
  const values = ruleValues(data);

  const saved = await prisma.$transaction(async (tx) => {
    const before = await tx.leadPoolRule.findUnique({
      where: { id: "default" },
    });
    if (!before) {
      throw new ActionError("公海规则尚未初始化，请刷新后重试");
    }
    if (before.version !== data.version) {
      throw new ActionError("规则已被其他人更新，请刷新后重试");
    }

    const updated = await tx.leadPoolRule.updateMany({
      where: { id: "default", version: data.version },
      data: {
        ...values,
        updatedById: session.user.id,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      throw new ActionError("规则已被其他人更新，请刷新后重试");
    }

    const nextVersion = before.version + 1;
    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_POOL_RULE_UPDATE",
      targetType: "LeadPoolRule",
      targetId: "default",
      detail: {
        before: {
          version: before.version,
          enabled: before.enabled,
          warningDays: before.warningDays,
          graceDays: before.graceDays,
          firstFollowUpHours: before.firstFollowUpHours,
          maxActiveLeads: before.maxActiveLeads,
        },
        after: {
          version: nextVersion,
          ...values,
        },
      },
    });

    return { version: nextVersion };
  });

  revalidatePath("/crm");
  revalidatePath("/crm/pool");
  revalidatePath("/admin/crm-rules");
  return { ok: true as const, version: saved.version };
}

export async function previewLeadPoolRule(input: LeadPoolRuleInput) {
  await requireCrmSession("crm.rules.manage");
  const rule = leadPoolRuleSchema.parse(input);
  const now = new Date();
  const counts = {
    OWNED: 0,
    WARNING: 0,
    POOL: 0,
    PROTECTED: 0,
    SCHEDULED: 0,
    EXCLUDED: 0,
  };

  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.salesLead.findMany({
      where: { closedAt: null },
      orderBy: { id: "asc" },
      take: PREVIEW_BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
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
    });

    for (const row of rows) {
      const decision = evaluateLeadPool({
        now,
        warningDays: rule.warningDays,
        graceDays: rule.graceDays,
        firstFollowUpHours: rule.firstFollowUpHours,
        ownerAssignedAt: row.ownerAssignedAt,
        lastEffectiveFollowUpAt: row.lastEffectiveFollowUpAt,
        nextFollowUpAt: row.nextFollowUpAt,
        protectionUntil: row.protectionUntil,
        poolStatus: row.poolStatus,
        firstFollowUpDueAt: row.firstFollowUpDueAt,
        hasOpenIntake: Boolean(
          row.intake &&
            row.intake.status !== "DECLINED" &&
            row.intake.status !== "VOID",
        ),
        hasMatter: Boolean(row.intake?.matter),
        closedAt: row.closedAt,
      });

      if (
        decision.status === "OWNED" ||
        decision.status === "WARNING" ||
        decision.status === "POOL" ||
        decision.status === "PROTECTED" ||
        decision.status === "SCHEDULED" ||
        decision.status === "EXCLUDED"
      ) {
        counts[decision.status] += 1;
      }
    }

    if (rows.length < PREVIEW_BATCH_SIZE) break;
    cursor = rows.at(-1)?.id;
    if (!cursor) break;
  }

  return counts;
}
