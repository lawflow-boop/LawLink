"use server";

import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { ActionError } from "@/lib/action-error";
import { enabledUserWhere, grantManagerFilter, activeReadGrant } from "@/lib/permissions";
import { revalidateMatter } from "./route";

export async function readGrantPanel(matterId: string) {
  const { user } = await requireSession("personal");
  const matter = await prisma.matter.findFirst({
    where: { id: z.string().min(1).parse(matterId), ...grantManagerFilter(user.id, user.role) },
    select: { readGrants: {
      where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { id: true, user: { select: { name: true } }, reason: true, expiresAt: true }
    } }
  });
  if (!matter) return null;
  const people = await prisma.user.findMany({
    where: { ...enabledUserWhere, id: { not: user.id } }, select: { id: true, name: true }, orderBy: { name: "asc" }
  });
  return { people, grants: matter.readGrants };
}

const key = z.string().trim().min(1);
const change = z.discriminatedUnion("action", [
  z.object({ action: z.literal("grant"), userId: key, reason: key.max(500), expiresAt: z.date().nullable() }),
  z.object({ action: z.literal("revoke"), grantId: key })
]);

export async function changeReadGrant(id: string, input: z.infer<typeof change>) {
  const { user } = await requireSession("personal");
  const matterId = key.parse(id);
  const data = change.parse(input);
  await prisma.$transaction(async tx => {
    // 同案授权串行，锁后重读岗位、团队和有效期，避免并发重复授权。
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${matterId}, 725))::text`;
    const actor = await tx.user.findFirst({ where: { id: user.id, ...enabledUserWhere }, select: { role: true } });
    if (!actor || !await tx.matter.count({ where: { id: matterId, ...grantManagerFilter(user.id, actor.role) } })) {
      throw new ActionError("无权管理此案授权");
    }
    const now = new Date();
    const audit = { userId: user.id, targetType: "Matter", targetId: matterId };
    if (data.action === "revoke") {
      const result = await tx.matterReadGrant.updateMany({
        where: { id: data.grantId, matterId, revokedAt: null }, data: { revokedAt: now }
      });
      if (!result.count) throw new ActionError("授权不存在或已撤销");
      await tx.auditLog.create({ data: { ...audit, action: "MATTER_READ_REVOKE", detail: { grantId: data.grantId } } });
      return;
    }
    const { userId, reason, expiresAt } = data;
    if (expiresAt && expiresAt <= now) throw new ActionError("有效期必须晚于当前时间");
    if (userId === user.id || !await tx.user.count({ where: { id: userId, ...enabledUserWhere } })) throw new ActionError("请选择其他有效人员");
    if (await tx.matterReadGrant.count({ where: { matterId, ...activeReadGrant(userId, now) } })) throw new ActionError("已有有效授权");
    const grant = await tx.matterReadGrant.create({ data: { matterId, userId, reason, expiresAt, grantedBy: user.id } });
    await tx.auditLog.create({ data: { ...audit, action: "MATTER_READ_GRANT", detail: { grantId: grant.id, userId, expiresAt: expiresAt?.toISOString() ?? null, reason } } });
  });
  await revalidateMatter(matterId);
}
