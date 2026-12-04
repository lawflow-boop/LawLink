import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import {
  inferSourceCategory,
  normalizeSourceName,
} from "@/lib/crm/source";

type ClientSourceDb =
  | Pick<PrismaClient, "clientSource">
  | Pick<Prisma.TransactionClient, "clientSource">;

export async function ensureClientSource(
  name: string,
  userId: string,
  db: ClientSourceDb = prisma,
) {
  const displayName = name.normalize("NFKC").trim().replace(/\s+/g, " ");
  const normalizedName = normalizeSourceName(displayName);
  if (!normalizedName) {
    throw new ActionError("请填写客户来源");
  }
  if (displayName.length > 80) {
    throw new ActionError("客户来源不能超过 80 个字符");
  }

  return db.clientSource.upsert({
    where: { normalizedName },
    create: {
      name: displayName,
      normalizedName,
      category: inferSourceCategory(displayName),
      createdById: userId,
    },
    update: { active: true },
  });
}
