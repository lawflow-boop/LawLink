import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { customMatterFilter, isManager, matterReadVisibilityFilter, scheduleMatterFilter } from "@/lib/permissions";
import { hasCustomPermission, scopeFor, type RoleUser } from "@/lib/roles/catalog";
import { reportAccess } from "@/lib/roles/report-scope";
import { currentContract } from "@/server/finance/contract-scope";
import { matterHref } from "@/lib/matters/route";
import { shDayKey } from "@/lib/ui/sh-time";
import { ACTION_LABELS } from "@/lib/approvals/rules";

const day = 86_400_000;
const size = 6;
const identity = {
  id: true, internalCode: true, firmCaseNo: true, title: true, owner: { select: { name: true } }
} satisfies Prisma.MatterSelect;
type Identity = Prisma.MatterGetPayload<{ select: typeof identity }>;
const describe = (m: Identity) => ({
  href: matterHref(m), code: m.firmCaseNo || m.internalCode, title: m.title, owner: m.owner.name
});
type Row = ReturnType<typeof describe> & { context: string };
type Reader = RoleUser & { id: string };
type Category = { key: string; label: string; unit: string; hint: string; count: number };

export function riskConditions(now: Date) {
  const today = new Date(shDayKey(now) + "T00:00:00+08:00");
  const cutoff = new Date(now.getTime() - 30 * day);
  const engaged = { engagement: "ENGAGED" } as const;
  return {
    overdue: { lt: today },
    soon: { gte: today, lt: new Date(today.getTime() + 7 * day) },
    stale: {
      status: "IN_PROGRESS", createdAt: { lte: cutoff },
      OR: [{ intakeDate: null }, { intakeDate: { lte: cutoff } }],
      timelineEvents: { none: { occurredAt: { gt: cutoff, lte: now } } }
    },
    archive: {
      status: "CLOSED", closedAt: { lt: cutoff }, archivedAt: null,
      archiveRecords: { none: { status: { in: ["PENDING_REVIEW", "APPROVED"] } } }
    },
    mandate: {
      status: "IN_PROGRESS",
      procedures: { some: { ...engaged, OR: [
        { billingScopes: { none: { billing: currentContract } } },
        { billingScopes: { some: { billing: currentContract, state: { not: "COVERED" } } } }
      ] } }
    },
    waiting: { status: "ACTIVE", activatedAt: { lte: new Date(now.getTime() - 2 * day) } }
  } satisfies {
    overdue: Prisma.DateTimeFilter; soon: Prisma.DateTimeFilter; waiting: Prisma.ApprovalStepWhereInput;
    archive: Prisma.MatterWhereInput; stale: Prisma.MatterWhereInput; mandate: Prisma.MatterWhereInput;
  };
}

/** 聚合按报表范围。只查询当前分组已授权的一页明细，标题与链接不会随其余计数下发。 */
export async function getRisks(user: Reader, key?: string, page?: string, now = new Date()) {
  const access = reportAccess(user);
  const details = matterReadVisibilityFilter(user.id, user.role, user.rolePermissions);
  const c = riskConditions(now);
  const schedule = user.role === "CUSTOM" ? customMatterFilter(user.id, user.rolePermissions, "schedule.read", true) : {};
  const deadlineWhere = (dueAt: Prisma.DateTimeFilter, detail: boolean): Prisma.DeadlineWhereInput => ({
    dueAt, completed: false, OR: [{ responsibility: null }, { responsibility: { state: "OPEN" } }],
    procedure: { engagement: "ENGAGED", matter: {
      AND: [access.matters, schedule, ...(detail ? [scheduleMatterFilter(user)] : [])],
      status: { not: "ARCHIVED" }
    } }
  });
  const matterWhere = (kind: "stale" | "mandate" | "archive", detail: boolean): Prisma.MatterWhereInput => ({
    AND: [kind === "mandate" ? access.finance : access.matters, c[kind], ...(detail ? [details] : [])]
  });
  const canSchedule = hasCustomPermission(user, "schedule.read");
  const allApprovals = isManager(user) && (user.role !== "CUSTOM" || scopeFor(user, "reports.read") === "ALL");
  const [overdue, soon, stale, mandate, archive, requests] = await Promise.all([
    canSchedule ? prisma.deadline.count({ where: deadlineWhere(c.overdue, false) }) : null,
    canSchedule ? prisma.deadline.count({ where: deadlineWhere(c.soon, false) }) : null,
    prisma.matter.count({ where: matterWhere("stale", false) }),
    access.canFinance ? prisma.matter.count({ where: matterWhere("mandate", false) }) : null,
    prisma.matter.count({ where: matterWhere("archive", false) }),
    allApprovals ? prisma.approvalRequest.findMany({
      where: { status: "PENDING", steps: { some: c.waiting }, OR: [{ matterId: null }, { matter: access.matters }] },
      select: { items: { orderBy: { id: "asc" }, take: 1, select: { action: true } } }
    }) : null
  ]);
  const categories: Category[] = [];
  function add(key: string, label: string, count: number | null, unit: string, hint: string) {
    if (count !== null) categories.push({ key, label, count, unit, hint });
  }
  add("overdue", "期限已过", overdue, "项", "截至昨日仍未办结，含待确认草稿。先核对起算事实、责任人及办结回执。");
  add("soon", "7 日内到期", soon, "项", "含今天及随后 6 个自然日。请提前安排用章、缴费和提交。");
  add("stale", "30 天无记录", stale, "案", "收案且建档满 30 天的在办案件，近 30 天未见时间线记录。请核对实际进展。");
  add("mandate", "委托范围待核", mandate, "案", "在办案件有已委托程序尚无生效合同范围记录，或范围仍需核实、补签。");
  add("archive", "归档待补办", archive, "案", "结案超过 30 天，尚未送审或退回后未重新提交。已在审批中的案件不计入。");
  add("approval", "审批已满 2 天", requests?.length ?? null, "单", "统一审批当前环节已等待至少 48 小时。同单多事项只计一次，按业务类型汇总。");
  const selected = categories.find(g => g.key === key) ?? categories.find(g => g.count > 0) ?? categories[0];
  const kind = selected.key;
  const requested = Number(page);
  const current = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  let visible = 0, pages = 1, index = 1;
  function windowFor(total: number) {
    visible = total;
    pages = Math.max(1, Math.ceil(total / size));
    index = Math.min(current, pages);
    return { skip: (index - 1) * size, take: size };
  }
  let rows: Row[] = [];
  const breakdown = new Map<string, number>();
  if (kind === "approval") {
    for (const r of requests ?? []) {
      const label = r.items[0] ? ACTION_LABELS[r.items[0].action] : "其他";
      breakdown.set(label, (breakdown.get(label) ?? 0) + 1);
    }
  } else if (selected.count && (kind === "overdue" || kind === "soon")) {
    const where = deadlineWhere(c[kind], true);
    const list = await prisma.deadline.findMany({
      where, ...windowFor(await prisma.deadline.count({ where })), orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      select: {
        title: true, dueAt: true, confirmStatus: true, procedure: { select: { matter: { select: identity } } },
        responsibility: { select: { assignee: { select: { name: true, active: true } } } }
      }
    });
    rows = list.map(d => {
      const owner = d.responsibility?.assignee;
      return {
        ...describe(d.procedure.matter), owner: owner?.active ? owner.name : "责任人待核",
        context: shDayKey(d.dueAt) + " · " + d.title + (d.confirmStatus === "PENDING" ? "（待确认）" : "")
      };
    });
  } else if (selected.count && (kind === "stale" || kind === "archive" || kind === "mandate")) {
    const where = matterWhere(kind, true);
    const list = await prisma.matter.findMany({
      where, ...windowFor(await prisma.matter.count({ where })),
      orderBy: [kind === "archive" ? { closedAt: "asc" } : { createdAt: "asc" }, { id: "asc" }],
      select: {
        ...identity, closedAt: true, createdAt: true,
        ...(kind === "stale" ? { timelineEvents: {
          where: { occurredAt: { lte: now } }, orderBy: { occurredAt: "desc" as const }, take: 1, select: { occurredAt: true }
        } } : {})
      }
    });
    rows = list.map(m => ({
      ...describe(m), context: kind === "archive" ? "结案于 " + shDayKey(m.closedAt!) :
        kind === "mandate" ? "核对委托合同及程序范围" : m.timelineEvents?.length
          ? "最近记录 " + shDayKey(m.timelineEvents[0].occurredAt) : "建档后无记录 · " + shDayKey(m.createdAt)
    }));
  }
  return { categories, selected, rows, visible, index, pages, approvals: [...breakdown.entries()], date: shDayKey(now) };
}
export type RiskReport = Awaited<ReturnType<typeof getRisks>>;
