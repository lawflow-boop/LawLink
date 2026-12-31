import type { ApprovalAction, ApprovalSignMode, MatterCategory, SealType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveRoleUser } from "@/lib/roles/service";
import { bindingFields, bindingRequired, unavailableMessage } from "./availability";
import { ActionError } from "@/lib/action-error";
import { approvalSettings, type ApprovalDb } from "./service";
import {
  compileApprovalSteps,
  defaultUnifiedToggles,
  FIRM_DIRECTOR_SETTING_KEY,
  LEGACY_LEGAL_REP_SETTING_KEY,
  matchApprovalRoute,
  parseUnifiedToggles,
  UNIFIED_TOGGLES_SETTING_KEY,
  type CompiledStep,
  type ResolvedItemInput,
  type ResolvedTeamInput,
  type RouteLike,
  type UnifiedApprovalToggles
} from "./unified-types";

export async function getUnifiedApprovalToggles(db: ApprovalDb = prisma): Promise<UnifiedApprovalToggles> {
  if (!db.systemSetting?.findUnique) return defaultUnifiedToggles();
  const row = await db.systemSetting.findUnique({ where: { key: UNIFIED_TOGGLES_SETTING_KEY } });
  return parseUnifiedToggles(row?.value);
}

/**
 * 某事项是否启用统一审批引擎。
 * 若业务库尚未建 ApprovalRoute 表（旧环境或仅 mock 旧表的单元测试），安全回退 false。
 */
export async function isUnifiedApprovalEnabled(action: ApprovalAction, db: ApprovalDb = prisma): Promise<boolean> {
  if (!(db as unknown as { approvalRoute?: { findMany?: unknown } }).approvalRoute?.findMany) {
    return false;
  }
  const toggles = await getUnifiedApprovalToggles(db);
  return toggles[action] === true;
}

export async function isUserRoleEnabled(userId: string, db: ApprovalDb = prisma): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { active: true, role: true, ...bindingFields } });
  if (!user?.active || bindingRequired(user)) return false;
  return (await resolveRoleUser(userId, user.role, db)).enabled;
}

async function approvalCandidates(userIds: string[], db: ApprovalDb) {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (!unique.length) return { ids: [], blocked: false };
  const rows = await db.user.findMany({
    where: { id: { in: unique }, active: true },
    select: { id: true, role: true, ...bindingFields }
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ids: string[] = [];
  let blocked = false;
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) continue;
    const access = await resolveRoleUser(row.id, row.role, db);
    if (!access.enabled) continue;
    if (bindingRequired(row)) blocked = true;
    else ids.push(id);
  }
  return { ids, blocked };
}

export async function filterActiveEnabledUsers(userIds: string[], db: ApprovalDb = prisma) {
  return (await approvalCandidates(userIds, db)).ids;
}

export type DirectorResolution = {
  userIds: string[];
  signMode: ApprovalSignMode;
  source: "DESIGNATED" | "SUPER_ADMIN_FALLBACK";
  configuredUserId: string | null;
};

/**
 * 律所主任解析（2026-12-25 叶森决定）：
 * - 优先取 SystemSetting["firmDirectorUserId"]（兼容读取旧 firmLegalRepUserId）指定的有效人员；
 * - 未指定或指定人已停用时，自动回落取全部有效 SUPER_ADMIN 账号（多超管按 OR 或签处理）。
 */
export async function resolveDirectorApprovers(db: ApprovalDb = prisma): Promise<DirectorResolution> {
  const [directorRow, legacyRow] = await Promise.all([
    db.systemSetting.findUnique({ where: { key: FIRM_DIRECTOR_SETTING_KEY } }),
    db.systemSetting.findUnique({ where: { key: LEGACY_LEGAL_REP_SETTING_KEY } })
  ]);
  const extractId = (val: unknown): string | null => {
    if (typeof val === "string" && val.trim()) return val.trim();
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const v = (val as Record<string, unknown>).value ?? (val as Record<string, unknown>).userId;
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  // 区分「从未配置新键（directorRow === null）」与「管理后台显式清空（directorRow !== null 且值为 null）」：
  // 仅当新键从未保存时才兼容回落读取历史 firmLegalRepUserId。
  const configuredUserId = directorRow !== null
    ? extractId(directorRow.value)
    : extractId(legacyRow?.value);
  if (configuredUserId) {
    const { ids, blocked } = await approvalCandidates([configuredUserId], db);
    // 主任仍在任但未绑定时不得改派给超管。
    if (blocked || ids.length === 1) {
      return { userIds: ids, signMode: "SERIAL", source: "DESIGNATED", configuredUserId };
    }
  }
  const admins = await db.user.findMany({
    where: { active: true, systemRole: "SUPER_ADMIN" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, role: true, ...bindingFields }
  });
  const enabledAdminIds: string[] = [];
  for (const a of admins) {
    if (!bindingRequired(a) && (await resolveRoleUser(a.id, a.role, db)).enabled) enabledAdminIds.push(a.id);
  }
  return {
    userIds: enabledAdminIds,
    signMode: enabledAdminIds.length > 1 ? "OR" : "SERIAL",
    source: "SUPER_ADMIN_FALLBACK",
    configuredUserId
  };
}

/**
 * 团队负责人判定（2026-12-25 审查意见）：
 * - 有案件的取案件所属团队（主办人有效团队，缺失时看登记人）的负责人；
 * - 无案件但有收案的取收案拟主办/创建人有效团队的负责人；
 * - 无案件的取申请人所在有效团队的负责人；
 * - 均无有效团队或申请人本人即该团队负责人时，跳过团队步直入所级。
 */
export async function resolveTeamLeaderForApproval(
  db: ApprovalDb,
  input: {
    matterId?: string | null;
    intakeId?: string | null;
    requesterId: string;
    preferredTeamId?: string | null;
  }
): Promise<ResolvedTeamInput & { leaderName: string | null; leaderBlocked?: boolean }> {
  const findTeamForUser = async (userId: string) => {
    const teamCandidates = new Map<string, { id: string; name: string; leaderId: string; leader: { name: string; role: string; totpEnforced: boolean; totpEnabled: boolean } }>();
    const memberships = await db.teamMember.findMany({
      where: {
        userId,
        active: true,
        team: { active: true, leader: { active: true } }
      },
      orderBy: [{ teamId: "asc" }],
      select: {
        teamId: true,
        team: { select: { id: true, name: true, leaderId: true, leader: { select: { name: true, role: true, ...bindingFields } } } }
      }
    });
    for (const m of memberships) {
      teamCandidates.set(m.team.id, m.team);
    }
    if ((db as unknown as { team?: { findMany?: unknown } }).team?.findMany) {
      const ledTeams = await db.team.findMany({
        where: { active: true, leaderId: userId, leader: { active: true } },
        orderBy: [{ id: "asc" }],
        select: { id: true, name: true, leaderId: true, leader: { select: { name: true, role: true, ...bindingFields } } }
      });
      for (const t of ledTeams) {
        if (!teamCandidates.has(t.id)) teamCandidates.set(t.id, t);
      }
    }
    if (!teamCandidates.size) return null;
    const ordered = [...teamCandidates.values()].sort((a, b) => {
      if (input.preferredTeamId) {
        if (a.id === input.preferredTeamId) return -1;
        if (b.id === input.preferredTeamId) return 1;
      }
      return a.id.localeCompare(b.id);
    });
    for (const candidate of ordered) {
      const leaderRole = await resolveRoleUser(candidate.leaderId, candidate.leader.role, db);
      if (leaderRole.enabled) {
        return {
          teamId: candidate.id,
          teamName: candidate.name,
          leaderId: candidate.leaderId,
          leaderBlocked: bindingRequired(candidate.leader),
          leaderName: candidate.leader.name
        };
      }
    }
    return null;
  };

  let resolved: Awaited<ReturnType<typeof findTeamForUser>> = null;
  if (input.matterId) {
    const matter = await db.matter.findUnique({
      where: { id: input.matterId },
      select: { ownerId: true, registeredById: true }
    });
    if (matter?.ownerId) resolved = await findTeamForUser(matter.ownerId);
    if (!resolved && matter?.registeredById) resolved = await findTeamForUser(matter.registeredById);
  } else if (input.intakeId) {
    const intake = await db.intake.findUnique({
      where: { id: input.intakeId },
      select: { ownerUserId: true, createdById: true }
    });
    if (intake?.ownerUserId) resolved = await findTeamForUser(intake.ownerUserId);
    if (!resolved && intake?.createdById) resolved = await findTeamForUser(intake.createdById);
  } else {
    resolved = await findTeamForUser(input.requesterId);
  }

  if (!resolved) {
    return {
      isTeamAffair: false,
      teamId: null,
      teamName: null,
      leaderId: null,
      leaderName: null,
      skippedBecauseSelf: false
    };
  }
  return {
    isTeamAffair: true,
    leaderBlocked: resolved.leaderBlocked,
    teamId: resolved.teamId,
    teamName: resolved.teamName,
    leaderId: resolved.leaderId,
    leaderName: resolved.leaderName,
    skippedBecauseSelf: resolved.leaderId === input.requesterId
  };
}

export type PlanItemSpec = {
  key: string;
  action: ApprovalAction;
  label: string;
  sealType?: SealType | null;
  sealDocTypeId?: string | null;
  matterCategory?: MatterCategory | null;
};

export type ResolvedApprovalPlan = {
  team: ResolvedTeamInput & { leaderName: string | null };
  items: (ResolvedItemInput & {
    sealType?: SealType | null;
    sealDocTypeId?: string | null;
    matterCategory?: MatterCategory | null;
  })[];
  steps: (CompiledStep & { users: { id: string; name: string }[] })[];
  allowSelfApproval: boolean;
};

export async function resolveApprovalPlan(
  db: ApprovalDb,
  input: {
    requesterId: string;
    matterId?: string | null;
    intakeId?: string | null;
    preferredTeamId?: string | null;
    items: PlanItemSpec[];
  }
): Promise<ResolvedApprovalPlan> {
  if (!input.items.length) throw new ActionError("至少需要一个审批事项");
  const actions = [...new Set(input.items.map((i) => i.action))];
  // 报销无关联案件即所级公共费用，属所级事务，直接走所级指定审批人，不经团队负责人
  const isFirmPublicReimbursement =
    !input.matterId &&
    !input.intakeId &&
    input.items.every((i) => i.action === "REIMBURSE_APPROVE");
  const [settings, team, routes] = await Promise.all([
    approvalSettings(db),
    isFirmPublicReimbursement
      ? Promise.resolve({
          isTeamAffair: false,
          teamId: null,
          teamName: null,
          leaderId: null,
          leaderName: null,
          skippedBecauseSelf: false,
          leaderBlocked: false
        })
      : resolveTeamLeaderForApproval(db, {
          matterId: input.matterId,
          intakeId: input.intakeId,
          requesterId: input.requesterId,
          preferredTeamId: input.preferredTeamId
        }),
    db.approvalRoute.findMany({
      where: { active: true, action: { in: actions } },
      orderBy: [{ isDefault: "asc" }, { priority: "asc" }, { id: "asc" }]
    })
  ]);

  let directorCache: DirectorResolution | null = null;
  const getDirector = async () => {
    if (!directorCache) directorCache = await resolveDirectorApprovers(db);
    return directorCache;
  };

  if (team.leaderBlocked && !team.skippedBecauseSelf) {
    throw new ActionError("团队负责人尚未绑定强制双步验证，请联系管理员处理后再提交。");
  }
  const resolvedItems: ResolvedApprovalPlan["items"] = [];
  for (const spec of input.items) {
    const matched = matchApprovalRoute(routes as RouteLike[], {
      action: spec.action,
      sealType: spec.sealType ?? null,
      sealDocTypeId: spec.sealDocTypeId ?? null,
      matterCategory: spec.matterCategory ?? null,
      isTeamAffair: team.isTeamAffair
    });

    if (!matched) {
      // 主任章兜底：即便路由表未显式建主任章规则，默认仍走律所主任/超管，不因缺规则阻断
      if ((spec.action === "SEAL_APPROVE" || spec.action === "SEAL_STAMP") && spec.sealType === "LEGAL_REP_SEAL") {
        const dir = await getDirector();
        if (!dir.userIds.length) throw new ActionError(unavailableMessage);
        resolvedItems.push({
          ...spec,
          routeId: null,
          routeName: dir.source === "DESIGNATED" ? "主任章默认（律所主任）" : "主任章默认（系统管理员）",
          signMode: dir.signMode,
          approverUserIds: dir.userIds,
          usedDirectorDefault: true
        });
        continue;
      }
      throw new ActionError(`「${spec.label}」未匹配到任何审批路由，请联系管理员在审批设置中配置默认规则`);
    }

    let approverUserIds: string[];
    let signMode: ApprovalSignMode = matched.signMode;
    let usedDirectorDefault = false;

    if (matched.useDirectorDefault) {
      const dir = await getDirector();
      approverUserIds = dir.userIds;
      signMode = dir.signMode;
      usedDirectorDefault = true;
      if (!approverUserIds.length) {
        throw new ActionError(`「${matched.name}」${unavailableMessage}`);
      }
    } else {
      const candidates = await approvalCandidates(matched.approverUserIds, db);
      approverUserIds = candidates.ids;
      if (!approverUserIds.length || (signMode !== "OR" && candidates.blocked)) {
        throw new ActionError(`「${matched.name}」${unavailableMessage}`);
      }
    }

    resolvedItems.push({
      ...spec,
      routeId: matched.id,
      routeName: matched.name,
      signMode,
      approverUserIds,
      usedDirectorDefault
    });
  }

  const compiled = compileApprovalSteps({
    items: resolvedItems,
    requesterId: input.requesterId,
    allowSelfApproval: settings.allowSelfApproval,
    team
  });

  const allUserIds = [...new Set(compiled.flatMap((s) => s.userIds))];
  const users = allUserIds.length
    ? await db.user.findMany({ where: { id: { in: allUserIds } }, select: { id: true, name: true } })
    : [];
  const nameMap = new Map(users.map((u) => [u.id, u.name]));

  return {
    team,
    items: resolvedItems,
    steps: compiled.map((step) => ({
      ...step,
      users: step.userIds.map((id) => ({ id, name: nameMap.get(id) ?? "未知人员" }))
    })),
    allowSelfApproval: settings.allowSelfApproval
  };
}

/** 判断用户当前是否轮到其处理某张统一审批单（仅 ACTIVE 步骤且本人 PENDING 且账号有效）。 */
export async function canUserActOnApprovalRequest(
  userId: string,
  approvalRequestId: string,
  db: ApprovalDb = prisma
): Promise<boolean> {
  if (!(await isUserRoleEnabled(userId, db))) return false;
  const hit = await db.approvalStepAssignee.findFirst({
    where: {
      userId,
      status: "PENDING",
      step: {
        requestId: approvalRequestId,
        status: "ACTIVE",
        request: { status: "PENDING" }
      }
    },
    select: { id: true }
  });
  return Boolean(hit);
}

/**
 * 盖章回填路由解析（支持多章合单）：
 * 对单内每个章种匹配 SEAL_STAMP 路由得到合法回填人集合；
 * 优先取交集（可一次盖全章的人），交集为空时取并集（不造成合单死锁）。
 * 盖章回填是批准后的执行动作，各章种（含律所主任章）统一按 SEAL_STAMP 路由执行。
 */
export async function resolveSealStampEligibleUsers(
  db: ApprovalDb,
  input: {
    sealTypes: SealType[];
    sealDocTypeId?: string | null;
    matterId?: string | null;
    matterCategory?: MatterCategory | null;
    requesterId: string;
  }
): Promise<string[]> {
  const types = input.sealTypes.length ? input.sealTypes : [];
  if (!types.length) return [];
  const [team, routes] = await Promise.all([
    resolveTeamLeaderForApproval(db, { matterId: input.matterId, requesterId: input.requesterId }),
    db.approvalRoute.findMany({
      where: { active: true, action: "SEAL_STAMP" },
      orderBy: [{ isDefault: "asc" }, { priority: "asc" }, { id: "asc" }]
    })
  ]);

  let directorCache: DirectorResolution | null = null;
  const getDirector = async () => {
    if (!directorCache) directorCache = await resolveDirectorApprovers(db);
    return directorCache;
  };

  const perSealSets: Set<string>[] = [];
  for (const sealType of types) {
    const matched = matchApprovalRoute(routes as RouteLike[], {
      action: "SEAL_STAMP",
      sealType,
      sealDocTypeId: input.sealDocTypeId ?? null,
      matterCategory: input.matterCategory ?? null,
      isTeamAffair: team.isTeamAffair
    });
    let ids: string[] = [];
    if (!matched) {
      if (sealType === "LEGAL_REP_SEAL") {
        ids = (await getDirector()).userIds;
      }
    } else if (matched.useDirectorDefault) {
      ids = (await getDirector()).userIds;
    } else {
      ids = await filterActiveEnabledUsers(matched.approverUserIds, db);
    }
    perSealSets.push(new Set(ids));
  }

  if (!perSealSets.length) return [];
  let intersection = new Set(perSealSets[0]);
  for (let i = 1; i < perSealSets.length; i++) {
    intersection = new Set([...intersection].filter((id) => perSealSets[i].has(id)));
  }
  if (intersection.size > 0) return [...intersection];
  const union = new Set<string>();
  for (const s of perSealSets) for (const id of s) union.add(id);
  return [...union];
}
