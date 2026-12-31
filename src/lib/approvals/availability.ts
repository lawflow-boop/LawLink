import type { Prisma } from "@prisma/client";
import { enabledUserWhere } from "@/lib/permissions";

export const bindingFields = { totpEnforced: true, totpEnabled: true } as const;

export function bindingRequired(user: { totpEnforced: boolean; totpEnabled: boolean }) {
  return user.totpEnforced && !user.totpEnabled;
}

export function availableApproverWhere(): Prisma.UserWhereInput {
  return { ...enabledUserWhere, NOT: { totpEnforced: true, totpEnabled: false } };
}

export const unavailableMessage = "审批人不可用，请联系管理员核对账号、岗位和双步验证绑定，或调整审批路由。";

// 或签有一人可办即可。并签、串行不能跳过待签人员。仅检查正在办理的步骤。
export function blockedSteps(userId?: string): Prisma.ApprovalStepWhereInput {
  return {
    status: "ACTIVE", request: { status: "PENDING" },
    assignees: { some: { status: "PENDING", userId, user: { NOT: availableApproverWhere() } } },
    OR: [
      { signMode: { not: "OR" } },
      { assignees: { none: { status: "PENDING", user: availableApproverWhere() } } }
    ]
  };
}

export async function notifyApprovalBlock(db: Prisma.TransactionClient, content: string, requestId?: string) {
  const admins = await db.user.findMany({
    where: { ...availableApproverWhere(), systemRole: "SUPER_ADMIN" }, select: { id: true }
  });
  if (admins.length) await db.notification.createMany({
    data: admins.map(({ id }) => ({
      userId: id, type: "SYSTEM" as const, priority: "URGENT" as const,
      title: "在途审批受阻，请核对审批人", content,
      href: "/admin/approval-permissions",
      ...(requestId ? { refType: "ApprovalRequest", refId: requestId } : {})
    }))
  });
}
