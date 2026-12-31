import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";

export async function assertCurrentAdmin(db: Prisma.TransactionClient, id: string) {
  const actor = await db.user.findUnique({
    where: { id },
    select: { active: true, systemRole: true, role: true, roleDefinition: { select: { active: true } } }
  });
  if (!actor?.active || actor.systemRole !== "SUPER_ADMIN" || (actor.role === "CUSTOM" && !actor.roleDefinition?.active)) {
    throw new ActionError("系统管理权限已失效");
  }
}

/** 与人员、岗位变更同一事务。被停用岗位、未完成强制绑定的账号不能作为兜底。 */
export async function requireRemainingAdmin(db: Prisma.TransactionClient, exceptId?: string) {
  const count = await db.user.count({ where: {
    active: true, systemRole: "SUPER_ADMIN", ...(exceptId ? { id: { not: exceptId } } : {}),
    AND: [
      { OR: [{ role: { not: "CUSTOM" } }, { roleDefinition: { active: true } }] },
      { OR: [{ totpEnforced: false }, { totpEnabled: true }] }
    ]
  } });
  if (!count) throw new ActionError("必须保留至少一个有效系统超级管理员账号，请先检查岗位状态和双步验证");
}
