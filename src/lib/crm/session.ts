import { ActionError } from "@/lib/action-error";
import { requireSession } from "@/lib/auth/session";
import {
  crmScopeFor,
  type CrmPermissionKey,
  type RoleScope,
} from "@/lib/roles/catalog";

const CRM_PERMISSION_DENIED_MESSAGE =
  "当前岗位无权执行客户经营操作";

export class CrmPermissionDeniedError extends ActionError {
  constructor() {
    super(CRM_PERMISSION_DENIED_MESSAGE);
    this.name = "CrmPermissionDeniedError";
  }
}

export function isCrmPermissionDeniedError(
  error: unknown,
): error is CrmPermissionDeniedError {
  return error instanceof CrmPermissionDeniedError;
}

export async function requireCrmSession(
  permission: CrmPermissionKey,
): Promise<{
  session: Awaited<ReturnType<typeof requireSession>>;
  scope: RoleScope;
}> {
  const session = await requireSession("personal");
  const scope = crmScopeFor(session.user, permission);
  if (!scope) {
    throw new CrmPermissionDeniedError();
  }
  return { session, scope };
}
