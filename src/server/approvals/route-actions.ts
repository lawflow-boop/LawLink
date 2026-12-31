"use server";

import { availableApproverWhere, blockedSteps, unavailableMessage } from "@/lib/approvals/availability";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ApprovalAction, ApprovalSignMode, MatterCategory, SealType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { ActionError } from "@/lib/action-error";
import { intakeReadVisibilityFilter, isManager, matterSummaryFilter } from "@/lib/permissions";
import { singleSealSelfConfirm } from "@/lib/approvals/self-confirm";
import { ACTION_LABELS } from "@/lib/approvals/rules";
import { approvalAudit, approvalSettings, approvalTransaction, type ApprovalDb } from "@/lib/approvals/service";
import {
  ALL_APPROVAL_ACTIONS,
  FIRM_DIRECTOR_SETTING_KEY,
  SEAL_TYPE_LABELS,
  SIGN_MODE_LABELS,
  STEP_STAGE_LABELS,
  UNIFIED_TOGGLES_SETTING_KEY,
  parseUnifiedToggles
} from "@/lib/approvals/unified-types";
import {
  getUnifiedApprovalToggles,
  isUnifiedApprovalEnabled,
  resolveApprovalPlan,
  resolveDirectorApprovers
} from "@/lib/approvals/engine";

async function requireSuperAdmin(db: ApprovalDb = prisma): Promise<string> {
  const session = await requireSession();
  const user = await db.user.findUnique({
    where: { id: session.user.id },
    select: { active: true, systemRole: true }
  });
  if (!user?.active || user.systemRole !== "SUPER_ADMIN") {
    throw new ActionError("仅系统超级管理员可以配置统一审批路由");
  }
  return session.user.id;
}

const routeInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    action: z.nativeEnum(ApprovalAction),
    name: z.string().trim().min(1, "请填写规则名称").max(80),
    priority: z.coerce.number().int().min(1).max(9999).default(100),
    isDefault: z.boolean().default(false),
    sealTypes: z.array(z.nativeEnum(SealType)).max(5).default([]),
    sealDocTypeIds: z.array(z.string().min(1)).max(100).default([]),
    matterCategories: z.array(z.nativeEnum(MatterCategory)).max(8).default([]),
    isTeamAffair: z.boolean().nullable().default(null),
    signMode: z.nativeEnum(ApprovalSignMode).default("OR"),
    approverUserIds: z.array(z.string().min(1)).max(50).default([]),
    useDirectorDefault: z.boolean().default(false),
    active: z.boolean().default(true)
  })
  .superRefine((v, ctx) => {
    if (v.useDirectorDefault && v.approverUserIds.length > 0) {
      ctx.addIssue({ code: "custom", message: "使用律所主任默认路由时请清空具体审批人" });
    }
    if (!v.useDirectorDefault && v.approverUserIds.length === 0) {
      ctx.addIssue({ code: "custom", message: "请至少选择一位审批人，或启用律所主任默认路由" });
    }
    if (v.isDefault && (v.sealTypes.length || v.sealDocTypeIds.length || v.matterCategories.length || v.isTeamAffair !== null)) {
      ctx.addIssue({ code: "custom", message: "默认规则不能设置限定条件" });
    }
  });

export type ApprovalRouteInput = z.infer<typeof routeInputSchema>;

const sealDocTypeSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "请填写文书类型名称").max(60),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(100),
  active: z.boolean().default(true)
});

export type SealDocTypeInput = z.infer<typeof sealDocTypeSchema>;

export type ApprovalConfigWarning = {
  level: "warn" | "error";
  message: string;
};

export async function getUnifiedApprovalAdminData() {
  await requireSuperAdmin();
  const [routes, sealDocTypes, accounts, settings, toggles, director, blocked, eligible] = await Promise.all([
    prisma.approvalRoute.findMany({
      orderBy: [{ action: "asc" }, { isDefault: "asc" }, { priority: "asc" }, { id: "asc" }]
    }),
    prisma.sealDocType.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    prisma.user.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, role: true, systemRole: true, active: true }
    }),
    approvalSettings(),
    getUnifiedApprovalToggles(),
    resolveDirectorApprovers(),
    prisma.approvalStep.findMany({
      where: blockedSteps(),
      select: {
        assignees: { where: { status: "PENDING", user: { NOT: availableApproverWhere() } }, select: { userId: true } }
      }
    }),
    prisma.user.findMany({ where: availableApproverWhere(), select: { id: true } })
  ]);
  const eligibleIds = new Set(eligible.map(u => u.id));
  const users = accounts.map(u => ({ ...u, available: eligibleIds.has(u.id) }));

  const userMap = new Map(users.map((u) => [u.id, u]));
  const warnings: ApprovalConfigWarning[] = [];
  if (blocked.length) {
    const ids = new Set(blocked.flatMap(step => step.assignees.map(a => a.userId)));
    const names = users.filter(u => ids.has(u.id)).map(u => u.name);
    warnings.push({ level: "error", message:
      `${blocked.length} 个在途审批步骤受阻，涉及 ${names.join("、")}。请核对账号、岗位和双步验证绑定，调整路由不会改派在途单。` });
  }
  for (const route of routes) {
    if (!route.active || !toggles[route.action]) continue;
    const missing = route.useDirectorDefault
      ? !director.userIds.length
      : route.approverUserIds.some(id => !eligibleIds.has(id));
    if (missing) warnings.push({ level: "warn", message: `「${route.name}」${unavailableMessage}` });
  }

  for (const action of ALL_APPROVAL_ACTIONS) {
    if (!toggles[action]) {
      warnings.push({
        level: "warn",
        message: `${ACTION_LABELS[action]} 当前已回退至旧权限组逻辑`
      });
      continue;
    }
    const activeRoutes = routes.filter((r) => r.active && r.action === action);
    const hasDefault = activeRoutes.some((r) => r.isDefault);
    if (!hasDefault) {
      warnings.push({
        level: "error",
        message: `${ACTION_LABELS[action]} 尚未配置启用的默认路由，未命中条件的申请将被阻止提交`
      });
    }
    if (action === "REIMBURSE_APPROVE") {
      const def = activeRoutes.find((r) => r.isDefault);
      if (def) {
        const liveCount = def.useDirectorDefault ? director.userIds.length : def.approverUserIds.filter((id) => userMap.get(id)?.available).length;
        if (liveCount < 2) {
          warnings.push({
            level: "warn",
            message: "报销默认路由有效审批人不足 2 人。报销禁止自审，请增配其他有效审批人，避免申请时无人可审。"
          });
        }
      }
    }
  }

  if (director.source === "SUPER_ADMIN_FALLBACK") {
    const names = director.userIds.map((id) => userMap.get(id)?.name ?? id).join("、");
    warnings.push({
      level: "warn",
      message: names
        ? `尚未指定「律所主任」，主任章默认路由当前自动由系统管理员（${names}）${director.userIds.length > 1 ? "或签" : ""}审批`
        : "尚未指定「律所主任」且无有效系统管理员"
    });
  }

  // 回填为执行资格，不受本人审批开关限制。不可用人选由上面的路由检查提示。
  return {
    routes,
    sealDocTypes,
    users,
    settings,
    toggles,
    director: {
      configuredUserId: director.configuredUserId,
      resolvedUserIds: director.userIds,
      source: director.source
    },
    warnings
  };
}

export async function saveApprovalRoute(input: ApprovalRouteInput) {
  const data = routeInputSchema.parse(input);
  const isSeal = data.action === "SEAL_APPROVE" || data.action === "SEAL_STAMP";
  const normalized = {
    action: data.action,
    name: data.name,
    priority: data.isDefault ? 9999 : data.priority,
    isDefault: data.isDefault,
    sealTypes: isSeal && !data.isDefault ? [...new Set(data.sealTypes)] : [],
    sealDocTypeIds: isSeal && !data.isDefault ? [...new Set(data.sealDocTypeIds)] : [],
    matterCategories: !data.isDefault ? [...new Set(data.matterCategories)] : [],
    isTeamAffair: data.isDefault ? null : data.isTeamAffair,
    signMode: data.useDirectorDefault ? "OR" : data.signMode,
    approverUserIds: data.useDirectorDefault ? [] : [...new Set(data.approverUserIds)],
    useDirectorDefault: data.useDirectorDefault,
    active: data.active
  };

  await approvalTransaction(async (db) => {
    const actorId = await requireSuperAdmin(db);
    if (normalized.active && normalized.useDirectorDefault && !(await resolveDirectorApprovers(db)).userIds.length) {
      throw new ActionError(unavailableMessage);
    }
    if (normalized.approverUserIds.length) {
      const count = await db.user.count({
        where: { ...(normalized.active ? availableApproverWhere() : {}), id: { in: normalized.approverUserIds } }
      });
      if (count !== normalized.approverUserIds.length) throw new ActionError(unavailableMessage);
    }
    if (normalized.active && normalized.isDefault) {
      await db.approvalRoute.updateMany({
        where: {
          action: normalized.action,
          isDefault: true,
          active: true,
          ...(data.id ? { id: { not: data.id } } : {})
        },
        data: { isDefault: false }
      });
    }
    const before = data.id ? await db.approvalRoute.findUnique({ where: { id: data.id } }) : null;
    const saved = data.id
      ? await db.approvalRoute.update({ where: { id: data.id }, data: normalized })
      : await db.approvalRoute.create({ data: normalized });
    await approvalAudit(db, actorId, "APPROVAL_ROUTE_SAVE", saved.id, {
      before: before ? { name: before.name, action: before.action, priority: before.priority, isDefault: before.isDefault, signMode: before.signMode, approverUserIds: before.approverUserIds, useDirectorDefault: before.useDirectorDefault, active: before.active } : null,
      after: normalized
    });
  });
  revalidatePath("/admin/approval-permissions");
  revalidatePath("/approvals");
}

export async function deleteApprovalRoute(id: string) {
  const parsedId = z.string().min(1).parse(id);
  await approvalTransaction(async (db) => {
    const actorId = await requireSuperAdmin(db);
    const existing = await db.approvalRoute.findUnique({ where: { id: parsedId } });
    if (!existing) throw new ActionError("路由规则不存在");
    const used = await db.approvalItem.count({ where: { matchedRouteId: parsedId } });
    if (used > 0) {
      await db.approvalRoute.update({ where: { id: parsedId }, data: { active: false, isDefault: false } });
    } else {
      await db.approvalRoute.delete({ where: { id: parsedId } });
    }
    await approvalAudit(db, actorId, "APPROVAL_ROUTE_DELETE", parsedId, {
      softDisabled: used > 0,
      action: existing.action,
      name: existing.name
    });
  });
  revalidatePath("/admin/approval-permissions");
  revalidatePath("/approvals");
}

export async function reorderApprovalRoutes(action: ApprovalAction, orderedIds: string[]) {
  const validAction = z.nativeEnum(ApprovalAction).parse(action);
  const ids = z.array(z.string().min(1)).min(1).max(200).parse(orderedIds);
  await approvalTransaction(async (db) => {
    const actorId = await requireSuperAdmin(db);
    for (let i = 0; i < ids.length; i++) {
      await db.approvalRoute.updateMany({
        where: { id: ids[i], action: validAction, isDefault: false },
        data: { priority: (i + 1) * 10 }
      });
    }
    await approvalAudit(db, actorId, "APPROVAL_ROUTE_REORDER", validAction, { orderedIds: ids });
  });
  revalidatePath("/admin/approval-permissions");
}

export async function saveSealDocType(input: SealDocTypeInput) {
  const data = sealDocTypeSchema.parse(input);
  await approvalTransaction(async (db) => {
    const actorId = await requireSuperAdmin(db);
    const before = data.id ? await db.sealDocType.findUnique({ where: { id: data.id } }) : null;
    const saved = data.id
      ? await db.sealDocType.update({
          where: { id: data.id },
          data: { name: data.name, sortOrder: data.sortOrder, active: data.active }
        })
      : await db.sealDocType.create({
          data: { name: data.name, sortOrder: data.sortOrder, active: data.active }
        });
    await approvalAudit(db, actorId, "SEAL_DOC_TYPE_SAVE", saved.id, {
      before: before ? { name: before.name, sortOrder: before.sortOrder, active: before.active } : null,
      after: { name: data.name, sortOrder: data.sortOrder, active: data.active }
    });
  });
  revalidatePath("/admin/approval-permissions");
  revalidatePath("/approvals");
}

export async function saveFirmDirector(userId: string | null) {
  const cleanId = userId && userId.trim() ? userId.trim() : null;
  await approvalTransaction(async (db) => {
    const actorId = await requireSuperAdmin(db);
    if (cleanId) {
      const user = await db.user.findFirst({ where: { ...availableApproverWhere(), id: cleanId }, select: { id: true } });
      if (!user) throw new ActionError(unavailableMessage);
    }
    const before = await db.systemSetting.findUnique({ where: { key: FIRM_DIRECTOR_SETTING_KEY } });
    await db.systemSetting.upsert({
      where: { key: FIRM_DIRECTOR_SETTING_KEY },
      create: { key: FIRM_DIRECTOR_SETTING_KEY, value: { value: cleanId } },
      update: { value: { value: cleanId } }
    });
    await approvalAudit(db, actorId, "FIRM_DIRECTOR_SET", FIRM_DIRECTOR_SETTING_KEY, {
      before: before?.value ?? null,
      after: { value: cleanId }
    });
  });
  revalidatePath("/admin/approval-permissions");
  revalidatePath("/approvals");
}

export async function saveUnifiedApprovalToggles(patch: Partial<Record<ApprovalAction, boolean>>) {
  const parsed = z.partialRecord(z.enum(ApprovalAction), z.boolean()).parse(patch);
  await approvalTransaction(async (db) => {
    const actorId = await requireSuperAdmin(db);
    const current = await getUnifiedApprovalToggles(db);
    const next = parseUnifiedToggles({ ...current, ...parsed });
    await db.systemSetting.upsert({
      where: { key: UNIFIED_TOGGLES_SETTING_KEY },
      create: { key: UNIFIED_TOGGLES_SETTING_KEY, value: next },
      update: { value: next }
    });
    await approvalAudit(db, actorId, "UNIFIED_APPROVAL_TOGGLES_SAVE", UNIFIED_TOGGLES_SETTING_KEY, {
      before: current,
      after: next
    });
  });
  revalidatePath("/admin/approval-permissions");
  revalidatePath("/approvals");
}

export async function listActiveSealDocTypes() {
  await requireSession("approval");
  return prisma.sealDocType.findMany({
    where: { active: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, sortOrder: true }
  });
}

const previewInputSchema = z.object({
  action: z.nativeEnum(ApprovalAction),
  matterId: z.string().nullable().optional(),
  intakeId: z.string().nullable().optional(),
  matterCategory: z.nativeEnum(MatterCategory).nullable().optional(),
  sealTypes: z.array(z.nativeEnum(SealType)).optional(),
  sealDocTypeId: z.string().nullable().optional()
});

export type ApprovalChainPreview = {
  ok: boolean;
  unified: boolean;
  error?: string;
  selfConfirmed?: boolean;
  isTeamAffair?: boolean;
  teamName?: string | null;
  steps: {
    stepOrder: number;
    stageLabel: string;
    signModeLabel: string;
    status: string;
    skipReason: string | null;
    mergedTeamLeader: boolean;
    itemLabels: string[];
    approvers: { id: string; name: string }[];
  }[];
};

/** 发起页实时预演审批链（只读，不落库）。 */
export async function previewApprovalChain(
  input: z.input<typeof previewInputSchema>
): Promise<ApprovalChainPreview> {
  const session = await requireSession("approval");
  const data = previewInputSchema.parse(input);
  const unified = await isUnifiedApprovalEnabled(data.action);
  if (!unified) {
    return { ok: true, unified: false, steps: [] };
  }

  let matterCategory = data.action === "SEAL_APPROVE" ? null : data.matterCategory ?? null;
  if (data.matterId) {
    const m = await prisma.matter.findFirst({
      where: { id: data.matterId, ...matterSummaryFilter(session.user.id) },
      select: { id: true, category: true }
    });
    if (!m) {
      return { ok: false, unified: true, error: "关联案件不存在或无权访问", steps: [] };
    }
    matterCategory = m.category;
  } else if (data.intakeId && data.action !== "SEAL_APPROVE") {
    const i = await prisma.intake.findFirst({
      where: {
        id: data.intakeId,
        ...intakeReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, isManager(session.user))
      },
      select: { id: true, category: true }
    });
    if (!i) {
      return { ok: false, unified: true, error: "关联收案不存在或无权访问", steps: [] };
    }
    if (!matterCategory) matterCategory = i.category;
  }

  const items =
    data.action === "SEAL_APPROVE"
      ? (data.sealTypes?.length ? [...new Set(data.sealTypes)] : []).map((st) => ({
          key: `seal:${st}`,
          action: "SEAL_APPROVE" as const,
          label: SEAL_TYPE_LABELS[st] ?? st,
          sealType: st,
          sealDocTypeId: data.sealDocTypeId ?? null,
          matterCategory
        }))
      : [
          {
            key: data.action,
            action: data.action,
            label: ACTION_LABELS[data.action],
            matterCategory
          }
        ];

  if (!items.length) {
    return { ok: false, unified: true, error: "请先选择至少一种印章", steps: [] };
  }

  try {
    if (data.action === "SEAL_APPROVE" && await singleSealSelfConfirm(
      prisma, [...new Set(data.sealTypes ?? [])], matterCategory, session.user.id
    )) {
      return { ok: true, unified: true, selfConfirmed: true, steps: [] };
    }
    const plan = await resolveApprovalPlan(prisma, {
      requesterId: session.user.id,
      matterId: data.matterId ?? null,
      intakeId: data.intakeId ?? null,
      items
    });
    const labelByKey = new Map(items.map((i) => [i.key, i.label]));
    return {
      ok: true,
      unified: true,
      isTeamAffair: plan.team.isTeamAffair,
      teamName: plan.team.teamName,
      steps: plan.steps.map((s) => ({
        stepOrder: s.stepOrder,
        stageLabel: STEP_STAGE_LABELS[s.stage],
        signModeLabel: s.users.length <= 1 ? "单人审批" : SIGN_MODE_LABELS[s.signMode],
        status: s.status,
        skipReason: s.skipReason,
        mergedTeamLeader: s.mergedTeamLeader,
        itemLabels: s.itemKeys.map((k) => labelByKey.get(k) ?? k),
        approvers: s.users
      }))
    };
  } catch (err) {
    return {
      ok: false,
      unified: true,
      error: err instanceof Error ? err.message : "无法解析审批链",
      steps: []
    };
  }
}
