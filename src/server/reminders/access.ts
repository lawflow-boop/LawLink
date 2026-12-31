import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { scheduleMatterFilter, enabledUserWhere } from "@/lib/permissions";
import { resolveRoleUser } from "@/lib/roles/service";
import { shDayKey } from "@/lib/ui/sh-time";

type Recipient = { id: string; role: string; active: boolean };
/** 个人提醒/外发前实时复查案件详情可见性（AGENTS.md 第 22–30 行）与日程读权限（schedule.read） */
export async function canReceiveScheduleReminder(
  db: Prisma.TransactionClient,
  matterId: string,
  candidate: Recipient | null | undefined
): Promise<boolean> {
  if (!candidate?.active) return false;
  const access = candidate.role === "CUSTOM" ? await resolveRoleUser(candidate.id, candidate.role, db) : { role: candidate.role, enabled: true };
  if (!access.enabled) return false;
  const count = await db.matter.count({ where: { id: matterId, ...scheduleMatterFilter({ ...access, id: candidate.id }) } });
  return count === 1;
}

export async function qualifiedRecipient<T extends Recipient>(
  db: Prisma.TransactionClient, matterId: string, candidate: T | null | undefined
) {
  return (await canReceiveScheduleReminder(db, matterId, candidate)) ? (candidate ?? null) : null;
}

export async function notifyMissing(db: Prisma.TransactionClient, key: string, now: Date) {
  const handlers = await db.user.findMany({
    where: { active: true, role: "CUSTOM", roleDefinition: { active: true, permissions: { some: { permissionKey: "matters.transfer", scope: "ALL" } } } },
    select: { id: true }
  });
  const users = handlers.length ? handlers : await db.user.findMany({ where: { ...enabledUserWhere, systemRole: "SUPER_ADMIN" }, select: { id: true } });
  if (!users.length) return;
  await db.notification.createMany({ skipDuplicates: true, data: users.map(({ id }) => ({
    id: "takeover_" + createHash("sha256").update(JSON.stringify([key, shDayKey(now), id])).digest("hex"),
    userId: id, type: "SYSTEM" as const, priority: "URGENT" as const,
    title: "有事项需要安排接管", content: "当前没有符合条件的提醒接收人，请核查人员权限并安排交接。"
  })) });
}
