import type { Prisma } from "@prisma/client";
import { matterSummaryFilter, customMatterFilter, matterFinanceVisibilityFilter, matterReadVisibilityFilter } from "@/lib/permissions";
import { hasCustomPermission, type RoleUser } from "./catalog";
export type ReportAccess = { canFinance: boolean; matters: Prisma.MatterWhereInput; finance: Prisma.MatterWhereInput };
export function reportAccess(user: RoleUser & { id: string }, exporting = false): ReportAccess {
  const scope = user.role === "CUSTOM"
    ? customMatterFilter(user.id, user.rolePermissions, exporting ? "reports.export" : "reports.read", false) : {};
  // 单案只读授权本身不附带导出权。
  const details = matterReadVisibilityFilter(user.id, user.role, user.rolePermissions, false);
  const finance = matterFinanceVisibilityFilter(user.id, user.role, user.rolePermissions, user.managerAuthorized);
  const visible = exporting ? details : matterSummaryFilter(user.id);
  return {
    canFinance: hasCustomPermission(user, "finance.read"),
    matters: { AND: [scope, visible] },
    finance: { AND: [scope, finance, visible] }
  };
}
