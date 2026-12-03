import { ActionError } from "@/lib/action-error";
import { requireSession } from "@/lib/auth/session";
import {
  crmScopeFor,
  type CrmPermissionKey,
  type RoleScope,
} from "@/lib/roles/catalog";

export async function requireCrmSession(
  permission: CrmPermissionKey,
): Promise<{
  session: Awaited<ReturnType<typeof requireSession>>;
  scope: RoleScope;
}> {
  const session = await requireSession("personal");
  const scope = crmScopeFor(session.user, permission);
  if (!scope) {
    throw new ActionError("当前岗位无权执行客户经营操作");
  }
  return { session, scope };
}
