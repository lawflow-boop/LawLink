"use server";

import { auditSummary } from "@/lib/audit-summary";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSystemAdmin } from "@/lib/auth/session";
// ZodError 的 digest 透出靠 action-error 的原型注入（见该模块说明）。本文件用 zod
// 校验但不抛 ActionError，显式副作用导入以免依赖「其他模块碰巧先加载」。
import "@/lib/action-error";

const auditQuerySchema = z.object({
  action: z.string().max(128).optional(),
  targetUserId: z.string().cuid().optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  userId: z.string().cuid().optional(),
  days: z.coerce.number().int().min(1).max(365).default(30),
  limit: z.coerce.number().int().min(1).max(500).default(50)
});

export type AuditQuery = z.infer<typeof auditQuerySchema>;

export async function listAuditLogs(input: Partial<AuditQuery> = {}) {
  const { user } = await requireSystemAdmin();
  const query = auditQuerySchema.parse(input);
  const since = new Date(Date.now() - query.days * 24 * 60 * 60 * 1000);

  const where: Prisma.AuditLogWhereInput = {
    createdAt: { gte: since },
    ...(query.action ? { action: query.action } : {}),
    ...(query.targetUserId ? { targetType: "User", targetId: query.targetUserId } : {}),
    ...(query.userId ? { userId: query.userId } : {})
  };

  const [items, distinctActions, total, userOptions] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: { id: true, action: true, createdAt: true, detail: true, targetId: true, targetType: true, user: { select: { id: true, name: true } } }
    }),
    prisma.auditLog.findMany({
      where: { createdAt: { gte: since } },
      select: { action: true },
      distinct: ["action"],
      orderBy: { action: "asc" }
    }),
    prisma.auditLog.count({ where }),
    prisma.user.findMany({ select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] })
  ]);

  const { matterReadVisibilityFilter } = await import("@/lib/permissions");
  const ids = items.flatMap(i => i.targetType === "Matter" && i.targetId ? [i.targetId] : []);
  const allowed = new Set((ids.length ? await prisma.matter.findMany({
    where: { id: { in: ids }, ...matterReadVisibilityFilter(user.id, user.role, user.rolePermissions) }, select: { id: true }
  }) : []).map(m => m.id));
  const teams = new Map(items.some(i => i.action === "USER_TEAM_UPDATE" || i.targetType === "Team")
    ? (await prisma.team.findMany({ select: { id: true, name: true } })).map(t => [t.id, t.name] as const) : []);
  const names = new Map(userOptions.map(u => [u.id, u.name]));
  const safe = items.map(({ detail, targetId, ...item }) => ({
    ...item,
    summary: auditSummary(item.action, item.targetType, detail, teams),
    targetName: targetId && item.targetType === "User" ? names.get(targetId) ?? null
      : targetId && item.targetType === "Team" ? teams.get(targetId) ?? null : null,
    targetId: item.targetType === "Matter" && targetId && allowed.has(targetId) ? targetId : null
  }));
  return { items: safe, distinctActions: distinctActions.map(a => a.action), total, userOptions, page: query.page, limit: query.limit };
}
