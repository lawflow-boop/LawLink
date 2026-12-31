import { scopeFor, type RoleGrant, type PermissionKey } from "@/lib/roles/catalog";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ActionError } from "@/lib/action-error";

/**
 * 行政职务管理权判定（2026-12-25 方案 A）：只认按人授予的行政职务（User.managerAuthorized），
 * 合伙人岗位（PRINCIPAL_LAWYER）与系统管理身份均不自动获得业务管理权。
 */
export function isManager(user: { managerAuthorized?: boolean | null } | null | undefined): boolean {
  return user?.managerAuthorized === true;
}

/** 内置岗位用户携带全所范围授权（业务管理权合成的 grants）时，按该范围放开可见性。 */
export function hasAllScope(grants: RoleGrant[] | undefined, key: PermissionKey): boolean {
  return scopeFor({ role: "CUSTOM", rolePermissions: grants }, key) === "ALL";
}

/**
 * 实收确认权（2026-09-19 用户确认）：任何人登记的实收都先挂「待确认」，包括主任律师
 * 自己收的案件；只有具备「确认实收到账」（finance.confirm）的财务管理人员才能确认或退回。
 * 内置角色里仅「财务」自带该权限，其余人员由管理后台的自定义角色授予，人选与范围在后台配置。
 */
export function canConfirmReceipt(user: { role: string; rolePermissions?: RoleGrant[] | null }): boolean {
  if (user.role === "CUSTOM") return scopeFor({ role: user.role, rolePermissions: user.rolePermissions ?? undefined }, "finance.confirm") === "ALL";
  return user.role === "FINANCE";
}

/**
 * 财务岗的案件关联豁免（与 assertMatterWritable({allowFinanceRole:true}) 同一判定）：
 * 内置财务岗，或自定义角色具全所范围「维护收付款 / 确认实收到账」之一。
 * 只放开收付登记等场景的案件关联范围（如登记收付时的案件搜索），不改变其他权限语义。
 */
export function financeRoleAssociatesAnyMatter(user: { role: string; rolePermissions?: RoleGrant[] | null }): boolean {
  if (user.role === "FINANCE") return true;
  if (user.role !== "CUSTOM") return false;
  const grants = user.rolePermissions ?? undefined;
  return scopeFor({ role: "CUSTOM", rolePermissions: grants }, "finance.write") === "ALL" ||
    scopeFor({ role: "CUSTOM", rolePermissions: grants }, "finance.confirm") === "ALL";
}

// ============ 案件可见性 ============

/** 列表查询用：返回 Prisma where 片段，AND 到现有 where */
export function matterVisibilityFilter(
  userId: string,
  role: string,
  grants?: RoleGrant[],
  managerAuthorized = false
): Prisma.MatterWhereInput {
  if (role === "CUSTOM") return customMatterFilter(userId, grants, "matters.read", false);
  if (managerAuthorized || role === "FINANCE" || hasAllScope(grants, "matters.read")) return {};
  if (role === "PRINCIPAL_LAWYER" || role === "LAWYER" || role === "INDEPENDENT_LAWYER") {
    return {
      OR: [
        { ownerId: userId },
        { members: { some: { userId } } }
      ]
    };
  }
  // ASSISTANT
  return { members: { some: { userId } } };
}

/** 操作/关联案件用：不因主任律师或财务岗位放大全所范围 */
export function matterAssociationFilter(userId: string): Prisma.MatterWhereInput {
  return {
    OR: [
      { ownerId: userId },
      { members: { some: { userId } } }
    ]
  };
}

// 调用方须先取得实时有效岗位（requireSession 或 resolveRoleUser）。
export const enabledUserWhere = {
  active: true, OR: [{ role: { not: "CUSTOM" } }, { roleDefinition: { active: true } }]
} satisfies Prisma.UserWhereInput;

export function readableTeamFilter(userId: string): Prisma.TeamWhereInput {
  return { active: true, members: { some: { userId, active: true, user: enabledUserWhere } } };
}

function teamSubjectFilter(userId: string, teamId?: string): Prisma.UserWhereInput {
  return { teamMemberships: { some: {
    active: true, team: { ...readableTeamFilter(userId), ...(teamId ? { id: teamId } : {}) }
  } } };
}

export function teamMatterFilter(userId: string, teamId?: string): Prisma.MatterWhereInput {
  const subject = teamSubjectFilter(userId, teamId);
  return { AND: [{ teamAccessRestricted: false }], OR: [{ owner: subject }, { registeredBy: subject }] };
}

export function teamIntakeFilter(userId: string, teamId?: string): Prisma.IntakeWhereInput {
  const subject = teamSubjectFilter(userId, teamId);
  return { OR: [{ ownerUser: subject }, { createdBy: subject }] };
}

export function matterSummaryFilter(userId: string): Prisma.MatterWhereInput {
  return { deletedAt: null, AND: [{ OR: [matterAssociationFilter(userId), { teamAccessRestricted: false }] }] };
}

export function activeReadGrant(userId: string, now = new Date()): Prisma.MatterReadGrantWhereInput {
  return { userId, revokedAt: null, user: enabledUserWhere, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

export function matterReadVisibilityFilter(userId: string, role: string, grants?: RoleGrant[], includeReadGrants = true): Prisma.MatterWhereInput {
  const scope = role === "CUSTOM" ? scopeFor({ role, rolePermissions: grants }, "matters.read") : undefined;
  if (scope === "ALL") return matterSummaryFilter(userId);
  const paths: Prisma.MatterWhereInput[] = [];
  if (includeReadGrants) paths.push({ teamAccessRestricted: false, readGrants: { some: activeReadGrant(userId) } });
  if (role !== "CUSTOM" || scope) paths.push(matterAssociationFilter(userId));
  if (role === "PRINCIPAL_LAWYER" || scope === "TEAM") paths.push(teamMatterFilter(userId));
  else if (role === "LAWYER" || role === "INDEPENDENT_LAWYER") {
    // 负责人必须仍是该团队的有效成员，不能据此读取同时加入的其他团队。
    const subject: Prisma.UserWhereInput = {
      teamMemberships: { some: { active: true, team: { ...readableTeamFilter(userId), leaderId: userId } } }
    };
    paths.push({ teamAccessRestricted: false, OR: [{ owner: subject }, { registeredBy: subject }] });
  }
  return { deletedAt: null, AND: [{ OR: paths }] };
}

export function grantManagerFilter(userId: string, role: string): Prisma.MatterWhereInput {
  return { deletedAt: null, teamAccessRestricted: false, OR: [
    matterAssociationFilter(userId), ...(role === "PRINCIPAL_LAWYER" ? [teamMatterFilter(userId)] : [])
  ] };
}

export function intakeReadVisibilityFilter(userId: string, role: string, grants?: RoleGrant[], managerAuthorized = false): Prisma.IntakeWhereInput {
  if (managerAuthorized) return {};
  if (role === "CUSTOM") {
    const scope = scopeFor({ role, rolePermissions: grants }, "matters.read");
    if (!scope) return { id: { in: [] } };
    if (scope === "ALL") return {};
    const own = intakeVisibilityFilter(userId, "LAWYER");
    return { AND: [scope === "TEAM" ? { OR: [own, teamIntakeFilter(userId)] } : own] };
  }
  if (hasAllScope(grants, "matters.read")) return {};
  return { AND: [intakeVisibilityFilter(userId, role, grants, managerAuthorized)] };
}

export async function canReadMatterDetail(userId: string, role: string, matterId: string, grants?: RoleGrant[]) {
  if (typeof matterId !== "string" || !matterId.trim()) return false;
  return Boolean(await prisma.matter.findFirst({
    where: { id: matterId, ...matterReadVisibilityFilter(userId, role, grants) }, select: { id: true }
  }));
}

export async function assertCanReadMatter(userId: string, role: string, matterId: string, grants?: RoleGrant[]) {
  if (!await canReadMatterDetail(userId, role, matterId, grants)) throw new ActionError("案件不存在");
}

export async function hasMatterBusinessAccess(userId: string, role: string, matterId: string, grants?: RoleGrant[]) {
  if (role === "CUSTOM" && !scopeFor({ role, rolePermissions: grants }, "matters.read")) return false;
  return Boolean(await prisma.matter.findFirst({
    where: { id: matterId, deletedAt: null, ...matterAssociationFilter(userId) }, select: { id: true }
  }));
}

export async function assertCanAccessMatter(userId: string, role: string, matterId: string, grants?: RoleGrant[]) {
  if (!await hasMatterBusinessAccess(userId, role, matterId, grants)) throw new ActionError("案件不存在");
}

/** 财务授权仅用于财务字段，不能作为案件正文或材料访问授权。 */
export async function assertCanAccessMatterFinance(userId: string, role: string, matterId: string, grants?: RoleGrant[], managerAuthorized = false): Promise<void> {
  if (role === "CUSTOM") {
    if (!await prisma.matter.count({ where: { id: matterId, deletedAt: null, ...matterFinanceVisibilityFilter(userId, role, grants) } })) throw new ActionError("案件不存在或无财务权限");
    return;
  }
  if (role === "FINANCE" || managerAuthorized) {
    if (!await prisma.matter.count({ where: { id: matterId, deletedAt: null } })) throw new ActionError("案件不存在");
    return;
  }
  // 与财务列表共用 finance.read 范围，行政职务不扩大案件正文或经办权限。
  const row = await prisma.matter.findFirst({
    where: { id: matterId, deletedAt: null, ...matterFinanceVisibilityFilter(userId, role, grants, managerAuthorized) },
    select: { id: true }
  });
  if (!row) throw new ActionError("案件不存在");
}

/** 只读与经办分离，处理案件必须本人关联。 */
export async function assertCanHandleMatter(
  user: { id: string; role: string; rolePermissions?: RoleGrant[] },
  matterId: string
): Promise<void> {
  if (user.role === "CUSTOM") {
    return assertCanAccessMatter(user.id, user.role, matterId, user.rolePermissions);
  }
  return assertCanAssociateMatter(user.id, matterId);
}

/** 操作/关联断言：只允许主办或案件成员，不因管理角色放开 */
export async function assertCanAssociateMatter(
  userId: string,
  matterId: string
): Promise<void> {
  const row = await prisma.matter.findFirst({
    where: {
      id: matterId,
      deletedAt: null,
      ...matterAssociationFilter(userId)
    },
    select: { id: true }
  });
  if (!row) throw new ActionError("案件不存在或无权关联");
}

/** 案件处理断言（并入 2026-09-20 A 批 assertCanHandleMatter）：均须经办。 */

/** 主办/协办断言：用于归档、团队、核心信息、文书生成等较敏感处理 */
export async function assertCanLeadMatter(
  userId: string,
  matterId: string,
  message = "仅案件主办/协办可操作"
): Promise<void> {
  const row = await prisma.matter.findFirst({
    where: {
      id: matterId,
      deletedAt: null,
      OR: [
        { ownerId: userId },
        { members: { some: { userId, role: { in: ["LEAD", "CO_LEAD"] } } } }
      ]
    },
    select: { id: true }
  });
  if (!row) throw new Error(message);
}

/** 当前主办律师断言：用于变更承办团队、删除案件等所有权级操作 */
export async function assertCanOwnMatter(
  userId: string,
  matterId: string,
  message = "仅案件主办律师可操作"
): Promise<void> {
  const row = await prisma.matter.findFirst({
    where: {
      id: matterId,
      deletedAt: null,
      ownerId: userId
    },
    select: { id: true }
  });
  if (!row) throw new Error(message);
}

/** 修改断言：只允许主办或案件成员，不因管理角色放开 */
export async function assertCanModifyMatter(
  userId: string,
  _role: string,
  matterId: string
): Promise<void> {
  const matter = await prisma.matter.findFirst({
    where: {
      id: matterId,
      deletedAt: null,
      ...matterAssociationFilter(userId)
    },
    select: { id: true }
  });
  if (!matter) throw new ActionError("案件不存在");
}

// ============ 收案可见性 ============

export function intakeVisibilityFilter(
  userId: string,
  role: string,
  grants?: RoleGrant[], managerAuthorized = false
): Prisma.IntakeWhereInput {
  if (managerAuthorized) return {};
  if (role === "CUSTOM") {
    const scope = scopeFor({ role, rolePermissions: grants }, "matters.read");
    if (!scope) return { id: { in: [] } };
    if (scope === "ALL") return {};
  }
  if (hasAllScope(grants, "matters.read")) return {};
  return {
    OR: [
      { createdById: userId },
      { ownerUserId: userId },
      { coUserIds: { has: userId } }
    ]
  };
}

// ============ 客户可见性 ============

/** 客户通过关联的案件判断可见性；行政职务 / 财务看全部 */
export function clientVisibilityFilter(
  userId: string,
  role: string,
  grants?: RoleGrant[],
  managerAuthorized = false
): Prisma.ClientWhereInput {
  if (role === "CUSTOM") {
    const scope = scopeFor({ role, rolePermissions: grants }, "clients.read");
    if (!scope) return { id: { in: [] } };
    if (scope === "ALL") return {};
    const mine = { deletedAt: null, ...matterAssociationFilter(userId) };
    return { AND: [{ OR: [
      { matters: { some: mine } },
      { matterLinks: { some: { matter: mine } } },
      { intakes: { some: intakeVisibilityFilter(userId, "LAWYER") } }
    ] }] };
  }
  if (managerAuthorized || role === "FINANCE" || hasAllScope(grants, "clients.read")) return {};
  return {
    OR: [
      { matters: { some: { deletedAt: null, ...matterVisibilityFilter(userId, role, grants) } } },
      { matterLinks: { some: { matter: { deletedAt: null, ...matterAssociationFilter(userId) } } } },
      { intakes: { some: intakeVisibilityFilter(userId, role) } }
    ]
  };
}

// ============ 通用断言 ============

export function assertManagerOrRole(user: { role: string; managerAuthorized?: boolean | null }, ...allowed: string[]): void {
  if (isManager(user)) return;
  if (allowed.includes(user.role)) return;
  throw new ActionError("权限不足");
}

/** 自定义角色的全所查看只影响读取，不替代案件经办与独立业务授权。 */
export function customMatterFilter(userId: string, grants: RoleGrant[] | undefined, key: PermissionKey, includeTeam: boolean): Prisma.MatterWhereInput {
  const scope = scopeFor({ role: "CUSTOM", rolePermissions: grants }, key);
  if (!scope) return { id: { in: [] } };
  if (scope === "ALL") return {};
  const own = matterAssociationFilter(userId);
  return { AND: [scope === "TEAM" && includeTeam ? { OR: [own, teamMatterFilter(userId)] } : own] };
}
export function matterFinanceVisibilityFilter(userId: string, role: string, grants?: RoleGrant[], managerAuthorized = false): Prisma.MatterWhereInput {
  if (role === "CUSTOM") return customMatterFilter(userId, grants, "finance.read", false);
  if (managerAuthorized || role === "FINANCE" || hasAllScope(grants, "finance.read") || hasAllScope(grants, "matters.read")) return {};
  return matterVisibilityFilter(userId, role, grants);
}

export function scheduleMatterFilter(user: { id: string; role: string; rolePermissions?: RoleGrant[] }): Prisma.MatterWhereInput {
  const detail = matterReadVisibilityFilter(user.id, user.role, user.rolePermissions);
  return user.role === "CUSTOM" ? { AND: [detail, customMatterFilter(user.id, user.rolePermissions, "schedule.read", true)] } : detail;
}

export function matterExportFilter(user: { id: string; role: string; rolePermissions?: RoleGrant[]; managerAuthorized?: boolean | null }): Prisma.MatterWhereInput {
  return { AND: [
    matterReadVisibilityFilter(user.id, user.role, user.rolePermissions),
    user.role === "PRINCIPAL_LAWYER" ? {} : matterAssociationFilter(user.id),
    matterFinanceVisibilityFilter(user.id, user.role, user.rolePermissions, user.managerAuthorized === true),
    ...(user.role === "CUSTOM" ? ["matters.export", "documents.download"].map(key =>
      customMatterFilter(user.id, user.rolePermissions, key as PermissionKey, false)) : [])
  ] };
}
