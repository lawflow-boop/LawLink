import { prisma } from "@/lib/prisma";
import { matterReadVisibilityFilter } from "@/lib/permissions";
import type { RoleGrant } from "@/lib/roles/catalog";

/** 冲突结果沿用详情读取权。受限命中即使本人经办也不在此处提供主键和链接。 */
export async function openableConflictMatters(
  user: { id: string; role: string; rolePermissions?: RoleGrant[] },
  matterIds: string[]
) {
  if (!matterIds.length) return new Set<string>();
  const rows = await prisma.matter.findMany({
    where: {
      ...matterReadVisibilityFilter(user.id, user.role, user.rolePermissions),
      teamAccessRestricted: false,
      id: { in: [...new Set(matterIds)] }
    },
    select: { id: true }
  });
  return new Set(rows.map(row => row.id));
}
