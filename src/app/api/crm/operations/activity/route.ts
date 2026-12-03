import { ActionError, actionErrorMessage } from "@/lib/action-error";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { crmScopeFor } from "@/lib/roles/catalog";
import { recordSalesLeadActivityTx } from "@/server/crm/activity-core";
import { recordActivitySchema } from "@/server/crm/schemas";

export const runtime = "nodejs";

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.user) return json({ error: "UNAUTHORIZED" }, 401);
  if (!crmScopeFor(session.user, "crm.write")) {
    return json({ error: "FORBIDDEN" }, 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "INVALID_JSON" }, 400);
  }

  const parsed = recordActivitySchema.safeParse(body);
  if (!parsed.success) {
    return json(
      { error: "INVALID_INPUT", issues: parsed.error.flatten() },
      400,
    );
  }

  try {
    const result = await prisma.$transaction((tx) =>
      recordSalesLeadActivityTx(
        tx,
        {
          id: session.user.id,
          role: session.user.role,
          rolePermissions: session.user.rolePermissions,
          managerAuthorized: session.user.managerAuthorized,
        },
        parsed.data,
      ),
    );
    return json(result);
  } catch (error) {
    if (error instanceof ActionError) {
      return json({ error: actionErrorMessage(error) }, 409);
    }
    return json({ error: "同步失败，请稍后重试" }, 500);
  }
}
