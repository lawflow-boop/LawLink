import "server-only";

import { forbidden } from "next/navigation";
import {
  crmScopeFor,
  type CrmPermissionKey,
} from "@/lib/roles/catalog";
import {
  isCrmPermissionDeniedError,
  requireCrmSession,
} from "./session";

type CrmPageSession = Awaited<ReturnType<typeof requireCrmSession>>;

export async function requireCrmPageSession(
  permission: CrmPermissionKey,
  additionalPermissions: readonly CrmPermissionKey[] = [],
): Promise<CrmPageSession> {
  let accessDenied = false;
  let result: CrmPageSession | undefined;

  try {
    result = await requireCrmSession(permission);
  } catch (error) {
    if (!isCrmPermissionDeniedError(error)) throw error;
    accessDenied = true;
  }

  if (accessDenied) forbidden();
  if (!result) forbidden();

  if (
    additionalPermissions.some(
      (additionalPermission) =>
        !crmScopeFor(result.session.user, additionalPermission),
    )
  ) {
    forbidden();
  }

  return result;
}
