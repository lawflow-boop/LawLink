import type { Prisma } from "@prisma/client";
import { scopeFor, validGrants, type RoleUser } from "@/lib/roles/catalog";

export function tailReadScope(user: RoleUser) {
  if (user.role === "FINANCE") return "ALL";
  if (user.role !== "CUSTOM" || scopeFor(user, "finance.tail") !== "ALL") return null;
  const scope = scopeFor(user, "finance.read");
  return scope === "ALL" || scope === "OWN" ? scope : null;
}

/** 全所配置缺口按实际在岗人员计算。仅本人范围须在选择案件后再核对。 */
export async function activeTailOwners(db: Prisma.TransactionClient) {
  const users = await db.user.findMany({
    where: { active: true, OR: [
      { role: "FINANCE" },
      { role: "CUSTOM", roleDefinition: { active: true,
        permissions: { some: { permissionKey: "finance.tail", scope: "ALL" } } } }
    ] },
    select: { id: true, name: true, role: true, roleDefinition: { select: {
      permissions: { select: { permissionKey: true, scope: true } }
    } } },
    orderBy: [{ name: "asc" }, { id: "asc" }]
  });
  return users.flatMap(user => {
    const read = tailReadScope({ role: user.role, rolePermissions: validGrants(user.roleDefinition?.permissions ?? []) });
    return read ? [{ id: user.id, name: user.name, read }] : [];
  });
}

export const tailMatterFields = {
  teamAccessRestricted: true, ownerId: true, members: { select: { userId: true } }
} satisfies Prisma.MatterSelect;

// 与 matterSummaryFilter、matterAssociationFilter 一致。仅向页面返回候选人的编号和姓名。
export function candidatesForMatter(
  owners: Awaited<ReturnType<typeof activeTailOwners>>,
  matter: Prisma.MatterGetPayload<{ select: typeof tailMatterFields }>
) {
  const members = new Set([matter.ownerId, ...matter.members.map(member => member.userId)]);
  return owners.filter(person => members.has(person.id) || (!matter.teamAccessRestricted && person.read === "ALL"))
    .map(({ id, name }) => ({ id, name }));
}
