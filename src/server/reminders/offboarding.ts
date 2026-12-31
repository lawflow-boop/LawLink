import type { Prisma } from "@prisma/client";
import { responsibilityReady } from "./responsibility";
import { auditTx } from "@/server/audit";
import { enabledUserWhere } from "@/lib/permissions";

export type HandoverCounts = { matters: number; intakes: number; work: number; approvals: number; teams: number };
export function emptyCounts(): HandoverCounts {
  return { matters: 0, intakes: 0, work: 0, approvals: 0, teams: 0 };
}
export const totalCounts = (c: HandoverCounts) => c.matters + c.intakes + c.work + c.approvals + c.teams;

/** 按责任分类汇总，不读取案名、事项内容或审批材料。 */
export async function responsibilityCounts(db: Prisma.TransactionClient, ids?: string[]) {
  const result = new Map<string, HandoverCounts>();
  const add = (id: string, key: keyof HandoverCounts, count: number) => {
    const row = result.get(id) ?? emptyCounts();
    row[key] += count;
    result.set(id, row);
  };
  const scope = ids ? { in: ids } : undefined;
  const ready = await responsibilityReady(db);
  const [matters, intakes, work, urgent, approvals, teams] = await Promise.all([
    db.matter.groupBy({ by: ["ownerId"], where: { ownerId: scope, deletedAt: null, status: { not: "ARCHIVED" } }, _count: true }),
    db.intake.findMany({ where: { status: { in: ["INTAKE", "NEEDS_REVISION", "PENDING_CONFIRMATION"] },
      ...(ids && { OR: [{ ownerUserId: scope }, { ownerUserId: null, createdById: scope }] }) },
      select: { ownerUserId: true, createdById: true } }),
    ready ? db.workResponsibility.groupBy({ by: ["assigneeId"], where: { state: "OPEN", assigneeId: scope }, _count: true }) : [],
    ready ? db.intakeUrgentItem.groupBy({ by: ["assigneeId"], where: { state: "OPEN", assigneeId: scope }, _count: true }) : [],
    db.approvalStepAssignee.groupBy({ by: ["userId"], where: {
      userId: scope, status: "PENDING", step: { status: "ACTIVE", request: { status: "PENDING" } }
    }, _count: true }),
    db.team.groupBy({ by: ["leaderId"], where: { active: true, leaderId: scope }, _count: true })
  ]);
  for (const m of matters) add(m.ownerId, "matters", m._count);
  for (const i of intakes) add(i.ownerUserId ?? i.createdById, "intakes", 1);
  for (const w of [...work, ...urgent]) add(w.assigneeId, "work", w._count);
  for (const a of approvals) add(a.userId, "approvals", a._count);
  for (const t of teams) add(t.leaderId, "teams", t._count);
  return result;
}

export async function recordOffboardingRisk(db: Prisma.TransactionClient, actorId: string, userIds: string[]) {
  if (!userIds.length) return;
  const counts = await responsibilityCounts(db, userIds);
  if (!counts.size) return;
  const receivers = await db.user.findMany({
    where: { id: { notIn: userIds }, active: true, role: "CUSTOM", roleDefinition: {
      active: true, permissions: { some: { permissionKey: "matters.transfer", scope: "ALL" } }
    } }, select: { id: true }
  });
  const admins = await db.user.findMany({
    where: { ...enabledUserWhere, systemRole: "SUPER_ADMIN", id: { notIn: userIds } }, select: { id: true }
  });
  for (const [id, row] of counts) {
    const openResponsibilityCount = totalCounts(row);
    const work = row.matters + row.intakes + row.work;
    await auditTx(db, { userId: actorId, action: "RESPONSIBILITY_HANDOVER_REQUIRED", targetType: "User", targetId: id,
      detail: { ...row, openResponsibilityCount, receivers: receivers.length } });
    const notify = (userId: string, title: string, content: string, href: string) => db.notification.create({
      data: { userId, type: "SYSTEM", priority: "URGENT", title, content, href, refType: "OffboardingRisk", refId: id }
    });
    if (work) for (const receiver of receivers) {
      await notify(receiver.id, "停用或撤权后有责任待交接", `有人员尚有 ${work} 项案件、收案或事项责任，请在权限范围内核对接管。`, "/schedule");
    }
    if (row.approvals || row.teams || (work && !receivers.length)) for (const admin of admins) {
      const warning = work && !receivers.length ? "暂无其他有效应急接管人员，请先配置接管权限。" : "";
      await notify(admin.id, "人员变动后有责任待复核",
        `${warning}待审 ${row.approvals} 项，负责团队 ${row.teams} 个。请在用户与岗位中核对，审批与负责人须另行安排。`, "/admin/users");
    }
  }
}
