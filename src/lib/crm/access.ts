import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import {
  crmGrantsForRole,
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
  lead: { ownerId: string | null; createdById: string },
): boolean {
  const writeScope = crmScopeFor(user, "crm.write");
  if (!writeScope) return false;
  if (writeScope === "ALL") return true;
  return lead.ownerId === user.id || lead.createdById === user.id;
}

export function assertAssignableOwner(input: {
  active: boolean;
  role: string;
}): void {
  if (!input.active) {
    throw new ActionError("销售账号已停用");
  }
  if (
    !crmGrantsForRole(input.role).some(
      (grant) => grant.permissionKey === "crm.write",
    )
  ) {
    throw new ActionError("目标账号无客户经营权限");
  }
}
