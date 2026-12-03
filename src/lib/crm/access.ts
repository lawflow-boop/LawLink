import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import {
  crmScopeFor,
  type RoleUser,
} from "@/lib/roles/catalog";

export function salesLeadVisibilityFilter(
  userId: string,
  role: string,
  grants?: RoleUser["rolePermissions"],
  managerAuthorized = false,
): Prisma.SalesLeadWhereInput {
  const readScope = crmScopeFor(
    {
      role,
      rolePermissions: grants,
      managerAuthorized,
    },
    "crm.read",
  );

  if (!readScope) return { id: { in: [] } };
  if (readScope === "ALL") return {};

  return {
    OR: [
      { ownerId: userId },
      { poolStatus: "POOL", closedAt: null },
    ],
  };
}

export function canWriteSalesLead(
  user: RoleUser & { id: string },
  lead: { ownerId: string | null },
): boolean {
  const writeScope = crmScopeFor(user, "crm.write");
  if (!writeScope) return false;
  if (writeScope === "ALL") return true;
  return lead.ownerId === user.id;
}

export function assertAssignableOwner(
  input: { active: boolean } & RoleUser,
): void {
  if (!input.active) {
    throw new ActionError("销售账号已停用");
  }
  if (!crmScopeFor(input, "crm.write")) {
    throw new ActionError("目标账号无客户经营权限");
  }
}
