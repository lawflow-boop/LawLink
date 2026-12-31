/**
 * 利益冲突放行复核资格（2026-12-24 叶森决定）：
 *   - 系统超级管理员默认具备（拥有全部权限）；
 *   - 其余复核人由系统管理员在管理后台按人指定（SystemSetting 名单），与岗位无关；
 *   - 取消自签：复核人不得是本次收案 / 案件的承办人（主办、共同承办、登记人、案件成员）；
 *     系统超级管理员例外（2026-12-24 叶森决定：超级管理员要有超级权限），可自签并留痕。
 *
 * 内部模块（非 "use server"）。签核时校验，并在每次放行门禁实时复核（在职 + 仍在名单内），撤权即时失效。
 */
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";

export const CONFLICT_REVIEWER_SETTING_KEY = "conflictReviewerUserIds";

/** 律所指定的冲突放行复核人名单（不含系统超级管理员）。 */
export async function readDesignatedReviewerIds(db: Prisma.TransactionClient): Promise<string[]> {
  const row = await db.systemSetting.findUnique({ where: { key: CONFLICT_REVIEWER_SETTING_KEY }, select: { value: true } });
  const value = row?.value;
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

/** 是否具备冲突放行复核资格（账号在职，且为系统超级管理员或在指定名单内）。 */
export async function isConflictReviewer(db: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { active: true, systemRole: true } });
  if (!user?.active) return false;
  if (user.systemRole === "SUPER_ADMIN") return true;
  return (await readDesignatedReviewerIds(db)).includes(userId);
}

/** 签核入口的资格断言：区分账号停用与无资格 / 授权已变化（签核事务内实时复核用）。 */
export async function assertConflictReviewer(db: Prisma.TransactionClient, userId: string): Promise<void> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { active: true, systemRole: true } });
  if (!user?.active) throw new ActionError("账号已停用");
  if (user.systemRole === "SUPER_ADMIN") return;
  if (!(await readDesignatedReviewerIds(db)).includes(userId)) {
    throw new ActionError("当前账号无权签核冲突放行，或授权已变化，请刷新后重试");
  }
}

/** 本次收案 / 案件的承办人（主办、共同承办、登记人；案件另含成员）。 */
export async function readHandlerIds(
  db: Prisma.TransactionClient,
  target: { intakeId?: string | null; matterId?: string | null }
): Promise<string[]> {
  if (target.intakeId) {
    const intake = await db.intake.findUnique({ where: { id: target.intakeId }, select: { ownerUserId: true, createdById: true, coUserIds: true } });
    if (!intake) return [];
    return [...new Set([intake.ownerUserId, intake.createdById, ...intake.coUserIds].filter((x): x is string => Boolean(x)))];
  }
  if (target.matterId) {
    const matter = await db.matter.findUnique({ where: { id: target.matterId }, select: { ownerId: true, registeredById: true, members: { select: { userId: true } } } });
    if (!matter) return [];
    return [...new Set([matter.ownerId, matter.registeredById, ...matter.members.map((m) => m.userId)].filter((x): x is string => Boolean(x)))];
  }
  return [];
}

/** 是否系统超级管理员（冲突放行上拥有超级权限：可自签）。 */
export async function isSuperAdmin(db: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { systemRole: true } });
  return user?.systemRole === "SUPER_ADMIN";
}

/**
 * 取消自签：承办人不能自行签核本案的冲突放行，须由律所其他指定复核人处理。
 * 超级管理员例外：可自签，返回 selfSign 供调用方写审计留痕。
 */
export async function readSignBlock(
  db: Prisma.TransactionClient,
  userId: string,
  target: { intakeId?: string | null; matterId?: string | null }
): Promise<{ blocked: boolean; selfSign: boolean }> {
  if (!(await readHandlerIds(db, target)).includes(userId)) return { blocked: false, selfSign: false };
  return { blocked: !(await isSuperAdmin(db, userId)), selfSign: true };
}

/** 签核前断言：非承办人放行；承办人仅超级管理员可自签。返回本次是否自签。 */
export async function assertMaySignTarget(
  db: Prisma.TransactionClient,
  userId: string,
  target: { intakeId?: string | null; matterId?: string | null }
): Promise<{ selfSign: boolean }> {
  const { blocked, selfSign } = await readSignBlock(db, userId, target);
  if (blocked) {
    throw new ActionError("你是本案承办人，不能自行签核利益冲突放行；请由律所其他指定的冲突放行复核人处理");
  }
  return { selfSign };
}
