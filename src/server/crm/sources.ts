import "server-only";

import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import {
  inferSourceCategory,
  normalizeSourceName,
} from "@/lib/crm/source";

export async function ensureClientSource(name: string, userId: string) {
  const displayName = name.normalize("NFKC").trim().replace(/\s+/g, " ");
  const normalizedName = normalizeSourceName(displayName);
  if (!normalizedName) {
    throw new ActionError("请填写客户来源");
  }
  if (displayName.length > 80) {
    throw new ActionError("客户来源不能超过 80 个字符");
  }

  return prisma.clientSource.upsert({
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
