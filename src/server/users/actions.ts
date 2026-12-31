"use server";
import { blockedSteps, notifyApprovalBlock } from "@/lib/approvals/availability";
import { assertCurrentAdmin, requireRemainingAdmin } from "./admin-guard";
import { emptyCounts, totalCounts, responsibilityCounts, recordOffboardingRisk } from "@/server/reminders/offboarding";

import { readBuiltinPresentations } from "@/lib/roles/presentation";
import { roleTablesReady } from "@/lib/roles/service";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession, requireSystemAdmin } from "@/lib/auth/session";
import { approvalTransaction, approvalAudit } from "@/lib/approvals/service";
import { audit } from "@/server/audit";
import { identityDocumentInputSchema } from "@/lib/identity-documents";
import { storeIdentityDocumentFiles } from "@/server/identity-documents/storage";
import { adminProfileSchema } from "./profile-schema";
import { saveBasicProfile } from "./profile-service";
import { CONFLICT_REVIEWER_SETTING_KEY, readDesignatedReviewerIds } from "@/server/conflicts/waiver-authority";
import { ActionError } from "@/lib/action-error";

const userRoleSchema = z.enum([
  "CUSTOM",
  "PRINCIPAL_LAWYER",
  "INDEPENDENT_LAWYER",
  "LAWYER",
  "ASSISTANT",
  "FINANCE"
]);

const userCreateSchema = z.object({
  name: z.string().trim().min(1, "姓名必填").max(40),
  email: z.string().trim().email("邮箱格式不正确"),
  password: z.string().min(8, "密码至少 8 位").max(128),
  role: userRoleSchema,
  roleDefinitionId: z.string().cuid().nullable().optional(),
  phone: z.string().max(30).optional().or(z.literal(""))
}).and(identityDocumentInputSchema);

const userUpdateRoleSchema = z.object({
  id: z.string().cuid(),
  role: userRoleSchema,
  roleDefinitionId: z.string().cuid().nullable().optional(),
  expectedRole: userRoleSchema.optional(),
  expectedRoleDefinitionId: z.string().nullable().optional()
});

const userUpdateSystemRoleSchema = z.object({
  id: z.string().cuid(),
  systemRole: z.enum(["NONE", "SUPER_ADMIN"]),
  expectedSystemRole: z.enum(["NONE", "SUPER_ADMIN"])
});

const resetPasswordSchema = z.object({
  id: z.string().cuid(),
  newPassword: z.string().min(8).max(128)
});

const changeMyPasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128)
});

export type UserCreateInput = z.infer<typeof userCreateSchema>;
export type UserUpdateRoleInput = z.infer<typeof userUpdateRoleSchema>;
export type UserUpdateSystemRoleInput = z.infer<typeof userUpdateSystemRoleSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangeMyPasswordInput = z.infer<typeof changeMyPasswordSchema>;

async function requireAdmin() {
  return requireSystemAdmin();
}

const USER_ADMIN_TITLES_KEY = "userAdminTitles";

async function readUserAdminTitles(db: import("@prisma/client").Prisma.TransactionClient = prisma): Promise<Record<string, string>> {
  const row = await db.systemSetting.findUnique({ where: { key: USER_ADMIN_TITLES_KEY }, select: { value: true } });
  const raw = row?.value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim();
  }
  return out;
}

export async function listUsers() {
  await requireAdmin();
  const users = await prisma.user.findMany({
    orderBy: [{ active: "desc" }, { role: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      systemRole: true,
      managerAuthorized: true,
      phone: true,
      active: true,
      lastLoginAt: true,
      failedLoginAttempts: true,
      lockedUntil: true,
      totpEnabled: true,
      totpEnforced: true,
      createdAt: true,
      updatedAt: true,
      teamMemberships: { where: { active: true, team: { active: true } }, select: { team: { select: { name: true } } } },
      approvalMemberships: { where: { active: true, group: { active: true } }, select: { group: { select: { id: true, name: true } } } },
      _count: { select: { ownedMatters: true, memberships: true } }
    }
  });
  const definitions = await roleTablesReady() ? await prisma.user.findMany({ where: { role: "CUSTOM" }, select: { id: true, roleDefinitionId: true, roleDefinition: { select: { name: true, active: true } } } }) : [];
  const builtinNames = new Map((await readBuiltinPresentations()).map(role => [role.id, role.name]));
  const responsibilities = await responsibilityCounts(prisma);
  // 利益冲突放行复核资格：系统超级管理员默认具备，其余按系统管理员的指定名单（2026-12-24）
  const [designatedReviewers, adminTitles] = await Promise.all([
    readDesignatedReviewerIds(prisma),
    readUserAdminTitles(prisma)
  ]);
  const byUser = new Map(definitions.map(d => [d.id, d]));
  return users.map(user => {
    const custom = byUser.get(user.id);
    const counts = responsibilities.get(user.id) ?? emptyCounts();
    return {
      ...user, counts, openResponsibilityCount: totalCounts(counts),
      adminTitle: user.managerAuthorized ? (adminTitles[user.id] ?? "") : "",
      conflictReviewer: user.systemRole === "SUPER_ADMIN" || designatedReviewers.includes(user.id),
      roleDefinitionId: custom?.roleDefinitionId ?? null,
      roleName: custom?.roleDefinition?.name ?? builtinNames.get(user.role),
      roleActive: user.role !== "CUSTOM" || custom?.roleDefinition?.active === true
    };
  });
}

/**
 * 任意登录用户都可调：拿活跃同事列表，用于收案/案件团队选择。
 * 返回活跃同事及真实业务岗位；系统管理身份不影响业务协作选择。
 */
export async function listActiveColleagues() {
  const session = await requireSession("personal");
  const users = await prisma.user.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, role: true,
      teamMemberships: {
        where: { active: true, team: { active: true,
          members: { some: { userId: session.user.id, active: true } } } },
        select: { teamId: true }
      }
    }
  });
  const customUsers = users.filter(u => u.role === "CUSTOM");
  const customNames = customUsers.length ? await prisma.user.findMany({ where: { id: { in: customUsers.map(u => u.id) } }, select: { id: true, roleDefinition: { select: { name: true, active: true } } } }) : [];
  const customMap = new Map(customNames.map(u => [u.id, u.roleDefinition]));
  const builtinNames = new Map((await readBuiltinPresentations()).map(role => [role.id, role.name]));
  return users.filter(u => u.role !== "CUSTOM" || customMap.get(u.id)?.active).map(({ teamMemberships, ...user }) => ({
    ...user, roleName: customMap.get(user.id)?.name ?? builtinNames.get(user.role), isTeammate: teamMemberships.length > 0
  })).sort((a, b) => Number(b.isTeammate) - Number(a.isTeammate) || a.name.localeCompare(b.name, "zh-CN"));
}

export async function createUser(formData: FormData) {
  const session = await requireAdmin();
  const roleDefinitionId = formData.get("roleDefinitionId");
  const data = userCreateSchema.parse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    role: formData.get("role"),
    roleDefinitionId: typeof roleDefinitionId === "string" && roleDefinitionId ? roleDefinitionId : null,
    phone: formData.get("phone"),
    identityDocumentType: formData.get("identityDocumentType"),
    identityDocumentName: formData.get("identityDocumentName"),
    identityDocumentNumber: formData.get("identityDocumentNumber")
  });
  // 2026-09-13 制度决策：账号开通与证件照片采集解耦——照片可选，
  // 开通后可经「资料 → 身份证件」补充；号码与类型仍必填（身份标识）。
  const files = [formData.get("identityImagePrimary"), formData.get("identityImageSecondary")]
    .filter((file): file is File => file instanceof File && file.size > 0);
  if (files.length > 2) throw new ActionError("最多上传两张证件照片");

  const existingIdentity = await prisma.user.findFirst({ where: {
    identityDocumentType: data.identityDocumentType,
    identityDocumentNumber: data.identityDocumentNumber
  }, select: { id: true } });
  if (existingIdentity) throw new ActionError("该类型的证件号码已登记");

  const passwordHash = await bcrypt.hash(data.password, 12);
  let created: { id: string };
  try {
    created = await approvalTransaction(async db => {
      await assertCurrentAdmin(db, session.user.id);
      const existing = await db.user.findFirst({ where: { email: { equals: data.email, mode: "insensitive" } }, select: { id: true } });
      if (existing) throw new ActionError("邮箱已被使用");
      const assignment = await validateRoleAssignment(db, data);
      const user = await db.user.create({ data: {
        name: data.name,
        email: data.email,
        passwordHash,
        ...assignment,
        phone: data.phone || null,
        identityDocumentType: data.identityDocumentType,
        identityDocumentName: data.identityDocumentType === "OTHER" ? data.identityDocumentName : null,
        identityDocumentNumber: data.identityDocumentNumber,
        active: true
      }, select: { id: true } });
      const identityFiles = files.length
        ? await storeIdentityDocumentFiles({
            userId: user.id,
            uploadedById: session.user.id,
            documentType: data.identityDocumentType,
            files
          })
        : [];
      if (identityFiles.length) {
        await db.userIdentityDocument.createMany({ data: identityFiles });
      }
      await approvalAudit(db, session.user.id, "USER_CREATE", user.id, {
        role: data.role,
        roleDefinitionId: data.roleDefinitionId ?? null,
        identityDocumentType: data.identityDocumentType,
        identityPhotoCount: identityFiles.length
      });
      return user;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const target = String(error.meta?.target ?? "");
      throw new Error(target.includes("identityDocument") ? "该类型的证件号码已登记" : "邮箱已被使用");
    }
    throw error;
  }

  revalidatePath("/admin/users");
  return { ok: true, id: created.id };
}

export async function updateUserRole(input: UserUpdateRoleInput) {
  const session = await requireAdmin();
  const data = userUpdateRoleSchema.parse(input);
  if (data.id === session.user.id) {
    throw new ActionError("不能修改自己的角色");
  }

  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const current = await db.user.findUniqueOrThrow({ where: { id: data.id }, select: { role: true, active: true, roleDefinitionId: true } });
    if ((data.expectedRole && current.role !== data.expectedRole) || (data.expectedRoleDefinitionId !== undefined && current.roleDefinitionId !== data.expectedRoleDefinitionId)) throw new ActionError("账号角色已变化，请刷新后再修改");
    const assignment = await validateRoleAssignment(db, data);
    await db.user.update({ where: { id: data.id }, data: { ...assignment, sessionVersion: { increment: 1 } } });
    if (current.active && assignment.role === "CUSTOM") {
      const rights = await db.rolePermission.count({ where: { roleId: assignment.roleDefinitionId!, permissionKey: { in: ["matters.write", "schedule.write"] } } });
      if (rights < 2) await recordOffboardingRisk(db, session.user.id, [data.id]);
    }
    await approvalAudit(db, session.user.id, "USER_ROLE_UPDATE", data.id, { before: current.role, beforeRoleDefinitionId: current.roleDefinitionId, after: data.role, afterRoleDefinitionId: data.roleDefinitionId ?? null });
  });

  revalidatePath("/admin/users");
  return { ok: true };
}

async function validateRoleAssignment(db: import("@prisma/client").Prisma.TransactionClient, data: { role: import("@prisma/client").UserRole; roleDefinitionId?: string | null }) {
  if (data.role !== "CUSTOM") {
    if (data.roleDefinitionId) throw new ActionError("系统角色不能同时关联自定义角色");
    return { role: data.role, roleDefinitionId: null };
  }
  if (!data.roleDefinitionId) throw new ActionError("请选择自定义角色");
  const role = await db.roleDefinition.findUnique({ where: { id: data.roleDefinitionId }, select: { active: true } });
  if (!role?.active) throw new ActionError("角色不存在或已停用，请重新选择");
  return { role: data.role, roleDefinitionId: data.roleDefinitionId };
}

export async function updateUserSystemRole(input: UserUpdateSystemRoleInput) {
  const session = await requireAdmin();
  const data = userUpdateSystemRoleSchema.parse(input);
  if (data.id === session.user.id) throw new ActionError("不能修改自己的系统管理身份");
  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const current = await db.user.findUniqueOrThrow({ where: { id: data.id }, select: { active: true, systemRole: true } });
    if (current.systemRole !== data.expectedSystemRole) throw new ActionError("系统管理身份已变化，请刷新后再修改");
    if (current.active && current.systemRole === "SUPER_ADMIN" && data.systemRole !== "SUPER_ADMIN") {
      await requireRemainingAdmin(db, data.id);
    }
    await db.user.update({ where: { id: data.id }, data: { systemRole: data.systemRole, sessionVersion: { increment: 1 } } });
    await approvalAudit(db, session.user.id, "USER_SYSTEM_ROLE_UPDATE", data.id, { before: current.systemRole, after: data.systemRole });
  });
  revalidatePath("/admin/users");
  return { ok: true };
}

const userUpdateManagerSchema = z.object({
  id: z.string().cuid(),
  managerAuthorized: z.boolean(),
  expectedManagerAuthorized: z.boolean(),
  adminTitle: z.string().trim().max(40, "职务头衔最多 40 字").optional()
});

/**
 * 行政职务管理权（2026-12-25 方案 A，沿用 User.managerAuthorized）：按人授予，与岗位解耦；
 * 合伙人岗位不再自带管理权。职务头衔（如律所主任、管委会成员）可选存于 SystemSetting，
 * 仅作展示不区分权限。会话每次请求实时解析，调整即时生效。
 */
export async function setUserManagerAuthorized(input: z.infer<typeof userUpdateManagerSchema>) {
  const session = await requireAdmin();
  const data = userUpdateManagerSchema.parse(input);
  let savedTitle = "";
  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const current = await db.user.findUniqueOrThrow({ where: { id: data.id }, select: { managerAuthorized: true } });
    if (current.managerAuthorized !== data.expectedManagerAuthorized) throw new ActionError("行政职务状态已变化，请刷新后再修改");
    const titles = await readUserAdminTitles(db);
    const prevTitle = titles[data.id] ?? "";
    const nextTitle = data.managerAuthorized
      ? (data.adminTitle !== undefined ? data.adminTitle : prevTitle)
      : "";
    savedTitle = nextTitle;
    if (current.managerAuthorized === data.managerAuthorized && prevTitle === nextTitle) return;
    if (current.managerAuthorized !== data.managerAuthorized) {
      await db.user.update({ where: { id: data.id }, data: { managerAuthorized: data.managerAuthorized, sessionVersion: { increment: 1 } } });
    }
    if (prevTitle !== nextTitle) {
      const nextTitles = { ...titles };
      if (nextTitle) nextTitles[data.id] = nextTitle;
      else delete nextTitles[data.id];
      await db.systemSetting.upsert({
        where: { key: USER_ADMIN_TITLES_KEY },
        create: { key: USER_ADMIN_TITLES_KEY, value: nextTitles },
        update: { value: nextTitles }
      });
    }
    await approvalAudit(db, session.user.id, "USER_MANAGER_AUTHORIZATION_UPDATE", data.id, {
      before: current.managerAuthorized,
      after: data.managerAuthorized,
      beforeTitle: prevTitle || null,
      afterTitle: nextTitle || null
    });
  });
  revalidatePath("/admin/users");
  return { ok: true, managerAuthorized: data.managerAuthorized, adminTitle: savedTitle };
}

const userConflictReviewerSchema = z.object({ id: z.string().cuid(), designated: z.boolean() });

/**
 * 利益冲突放行复核人（2026-12-24 叶森决定）：系统超级管理员默认具备，其余由系统管理员按人指定。
 * 指定即时生效、撤指定即时失效（已签核记录随之失效，须由其他复核人重新处理）。
 * 承办人本人不能签核自己经办的收案 / 案件（取消自签，见 server/conflicts/waiver-authority.ts）。
 */
export async function setUserConflictReviewer(input: z.infer<typeof userConflictReviewerSchema>) {
  const session = await requireAdmin();
  const data = userConflictReviewerSchema.parse(input);
  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const target = await db.user.findUniqueOrThrow({ where: { id: data.id }, select: { active: true, systemRole: true } });
    if (target.systemRole === "SUPER_ADMIN") throw new ActionError("系统超级管理员默认具备冲突放行复核资格，无需指定");
    if (data.designated && !target.active) throw new ActionError("不能指定已停用的账号");
    const ids = await readDesignatedReviewerIds(db);
    const before = ids.includes(data.id);
    if (before === data.designated) return;
    const next = data.designated ? [...ids, data.id] : ids.filter(id => id !== data.id);
    await db.systemSetting.upsert({
      where: { key: CONFLICT_REVIEWER_SETTING_KEY },
      create: { key: CONFLICT_REVIEWER_SETTING_KEY, value: next },
      update: { value: next }
    });
    await approvalAudit(db, session.user.id, "USER_CONFLICT_REVIEWER_UPDATE", data.id, { before, after: data.designated });
  });
  revalidatePath("/admin/users");
  return { ok: true, designated: data.designated };
}

export async function setUserActive(input: { id: string; active: boolean; expectedUpdatedAt: Date }) {
  const session = await requireAdmin();
  const data = z.object({ id: z.string().cuid(), active: z.boolean(), expectedUpdatedAt: z.coerce.date() }).parse(input);
  if (data.id === session.user.id && !data.active) throw new ActionError("不能禁用自己");
  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const current = await db.user.findUniqueOrThrow({ where: { id: data.id }, select: {
      active: true, systemRole: true, updatedAt: true, role: true, roleDefinition: { select: { active: true } }
    } });
    if (current.active === data.active) return;
    if (current.updatedAt.getTime() !== data.expectedUpdatedAt.getTime()) throw new ActionError("账号状态或资料已变化，请刷新后重试");
    if (data.active && current.role === "CUSTOM" && !current.roleDefinition?.active) throw new ActionError("原岗位已停用，请先分配有效岗位");
    if (current.active && current.systemRole === "SUPER_ADMIN" && !data.active) await requireRemainingAdmin(db, data.id);
    await db.user.update({ where: { id: data.id }, data: { active: data.active, sessionVersion: { increment: 1 } } });
    if (!data.active) await recordOffboardingRisk(db, session.user.id, [data.id]);
    await approvalAudit(db, session.user.id, data.active ? "USER_ACTIVATE" : "USER_DEACTIVATE", data.id);
  });
  revalidatePath("/admin/users");
  return { ok: true, active: data.active };
}
/** v1.x P0-3: 管理员解除登录锁定（清零失败计数，写审计） */
export async function unlockUserLogin(input: { id: string }) {
  const session = await requireAdmin();
  const { id } = z.object({ id: z.string().cuid() }).parse(input);

  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const user = await db.user.findUnique({ where: { id }, select: { lockedUntil: true, failedLoginAttempts: true } });
    if (!user) throw new ActionError("账号不存在");
    if (!user.lockedUntil) throw new ActionError("该账号未处于锁定状态");
    await db.user.update({
      where: { id },
      data: { failedLoginAttempts: 0, lockedUntil: null }
    });
    await approvalAudit(db, session.user.id, "USER_LOGIN_UNLOCK", id);
  });

  revalidatePath("/admin/users");
  return { ok: true };
}

export async function updateUserProfile(input: z.infer<typeof adminProfileSchema>) {
  const session = await requireAdmin();
  const parsed = adminProfileSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  const result = await saveBasicProfile(session.user.id, parsed.data.id, parsed.data, { admin: true, password: parsed.data.currentPassword });
  revalidatePath("/", "layout");
  return result;
}

export async function resetUserPassword(input: ResetPasswordInput) {
  const session = await requireAdmin();
  const data = resetPasswordSchema.parse(input);

  const passwordHash = await bcrypt.hash(data.newPassword, 12);
  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    await db.user.update({ where: { id: data.id }, data: { passwordHash, sessionVersion: { increment: 1 } } });
    await approvalAudit(db, session.user.id, "USER_PASSWORD_RESET", data.id);
  });

  return { ok: true };
}

/**
 * 当前用户改自己的密码（任何角色可用）。
 */
export async function changeMyPassword(input: ChangeMyPasswordInput) {
  const session = await requireSession("personal");
  const data = changeMyPasswordSchema.parse(input);

  const me = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { passwordHash: true }
  });
  if (!me) throw new ActionError("用户不存在");

  const matches = await bcrypt.compare(data.currentPassword, me.passwordHash);
  if (!matches) throw new ActionError("当前密码不正确");

  const passwordHash = await bcrypt.hash(data.newPassword, 12);
  await approvalTransaction(async db => {
    await db.user.update({ where: { id: session.user.id, passwordHash: me.passwordHash, active: true }, data: { passwordHash, sessionVersion: { increment: 1 } } });
    await approvalAudit(db, session.user.id, "USER_PASSWORD_CHANGE_SELF", session.user.id);
  });

  return { ok: true };
}

/** v0.43：保存 / 清除个人头像（base64 data URL 内联存 User.avatar，约 256KB 上限） */
const AVATAR_MAX_CHARS = 256 * 1024;
export async function saveMyAvatar(input: { avatar: string | null }) {
  const session = await requireSession("personal");
  let avatar = input.avatar;
  if (typeof avatar === "string" && avatar.length > 0) {
    if (!/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/.test(avatar)) {
      throw new ActionError("头像必须是 PNG / JPG / WebP / SVG 图片");
    }
    if (avatar.length > AVATAR_MAX_CHARS) {
      throw new ActionError("头像体积过大，请控制在约 180KB 以内");
    }
  } else {
    avatar = null;
  }

  await prisma.user.update({
    where: { id: session.user.id },
    data: { avatar }
  });

  await audit({
    userId: session.user.id,
    action: "USER_AVATAR_UPDATE",
    targetType: "User",
    targetId: session.user.id
  });

  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * v1.x P1 收尾 c: 管理端强制开启双步验证（仅 SUPER_ADMIN）。
 *
 * enforced 且用户尚未绑定（totpEnabled=false）时登录 authorize 直接拒绝并审计
 * （LOGIN_TOTP_ENFORCED_REJECT，提示文案由登录页 A 线经 checkLoginTotpEnforcement
 * 展示"请先绑定双步验证"）；已绑定者行为不变。enforced 用户不可自行关闭双步验证。
 * enabled 可传 false 撤销强制（误设置解锁用），默认 true。
 * UI 入口（用户管理页操作项）待 A 线接入。
 */
const totpEnforceSchema = z.object({
  id: z.string().cuid(),
  enabled: z.boolean().default(true)
});
export type TotpEnforceInput = z.input<typeof totpEnforceSchema>;

export async function forceEnforceTotp(input: TotpEnforceInput) {
  const session = await requireAdmin();
  const data = totpEnforceSchema.parse(input);

  await approvalTransaction(async db => {
    await assertCurrentAdmin(db, session.user.id);
    const current = await db.user.findUnique({
      where: { id: data.id },
      select: { active: true, totpEnforced: true, totpEnabled: true }
    });
    if (!current) throw new ActionError("账号不存在");
    if (data.enabled && !current.totpEnabled && data.id === session.user.id) throw new ActionError("请先绑定自己的动态码");
    if (current.totpEnforced === data.enabled) return; // 幂等：状态未变不重复审计
    await db.user.update({
      where: { id: data.id },
      data: { totpEnforced: data.enabled, sessionVersion: { increment: 1 } }
    });
    if (data.enabled && !current.totpEnabled && current.active) {
      const count = await db.approvalStep.count({ where: blockedSteps(data.id) });
      if (count) await notifyApprovalBlock(db,
        `强制双步验证后有 ${count} 个当前审批步骤受阻。请协助审批人完成绑定，原审批链保持不变。`);
    }
    await approvalAudit(db, session.user.id, "USER_TOTP_ENFORCE", data.id, {
      enforced: data.enabled,
      alreadyBound: current.totpEnabled
    });
  });

  revalidatePath("/admin/users");
  return { ok: true, enforced: data.enabled };
}
