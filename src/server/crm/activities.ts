"use server";

import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { recordSalesLeadActivityTx } from "@/server/crm/activity-core";
import {
  recordActivitySchema,
  type RecordActivityInput,
} from "@/server/crm/schemas";

export async function recordSalesLeadActivity(input: RecordActivityInput) {
  const { session } = await requireCrmSession("crm.write");
  const data = recordActivitySchema.parse(input);

  return prisma.$transaction((tx) =>
    recordSalesLeadActivityTx(
      tx,
      {
        id: session.user.id,
        role: session.user.role,
        rolePermissions: session.user.rolePermissions,
        managerAuthorized: session.user.managerAuthorized,
      },
      data,
    ),
  );
}
