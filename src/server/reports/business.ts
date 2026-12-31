import { shDayKey } from "@/lib/ui/sh-time";
import { Prisma } from "@prisma/client";
import { dueBucket } from "@/lib/finance/ledger";
import { shMonthStart, periodReceipts, periodReceiptSummary, type FinanceFacts } from "@/server/finance/facts";
import type { ClientReceivable, LawyerOutput, ReportPeriod } from "./queries";

type Owner = { id: string; active: boolean; teamMemberships: { team: { name: string } }[] };
type Team = {
  name: string; fresh: number; closed: number; active: number;
  received: number; outstanding: number; overdue: number;
};

const add = (a: number, b: Prisma.Decimal | number) => new Prisma.Decimal(a).plus(b).toNumber();

export function summarizeBusiness(
  facts: FinanceFacts | null, period: ReportPeriod, users: Owner[], lawyers: LawyerOutput[],
  active: { ownerId: string; _count: { _all: number } }[], now = new Date()
) {
  const byOwner = new Map(users.map(u => [u.id, u]));
  const teams = new Map<string, Team>();
  const clients = new Map<string, ClientReceivable>();
  function teamOf(ownerId: string) {
    const user = byOwner.get(ownerId);
    const memberships = user?.teamMemberships ?? [];
    // 多个有效归属时单列核对，不能重复计算同一笔款项。
    const name = !user?.active ? "主办已停用" : memberships.length > 1 ? "多团队待核"
      : memberships[0]?.team.name ?? "独立或未分组";
    if (!teams.has(name)) teams.set(name, { name, fresh: 0, closed: 0, active: 0, received: 0, outstanding: 0, overdue: 0 });
    return teams.get(name)!;
  }
  for (const l of lawyers) {
    const team = teamOf(l.userId);
    team.fresh += l.ownedCount;
    team.closed += l.closedCount;
  }
  for (const r of active) teamOf(r.ownerId).active += r._count._all;
  const receipts = facts ? periodReceipts(facts, period.start, period.end) : [];
  for (const p of receipts) {
    const team = teamOf(p.matter.ownerId);
    team.received = add(team.received, p.amount);
  }
  let outstanding = 0, overdue = 0;
  for (const r of facts?.receivables ?? []) {
    if (r.moneyKind !== "LAWYER_FEE") continue;
    const late = dueBucket(r, now) === "OVERDUE" && r.outstanding.gt(0) ? r.outstanding : 0;
    const team = teamOf(r.matter.ownerId);
    team.outstanding = add(team.outstanding, r.outstanding);
    team.overdue = add(team.overdue, late);
    outstanding = add(outstanding, r.outstanding);
    overdue = add(overdue, late);
    const c = r.matter.primaryClient;
    const clientId = c?.id ?? "unassigned";
    const row = clients.get(clientId) ?? { clientId, name: c?.name ?? "未指定主客户", receivable: 0, received: 0, balance: 0, overdue: 0 };
    row.receivable = add(row.receivable, r.effectiveAmount);
    row.received = add(row.received, r.settledAmount);
    row.balance = add(row.balance, r.outstanding);
    row.overdue = add(row.overdue, late);
    clients.set(clientId, row);
  }
  return {
    ...periodReceiptSummary(receipts), outstanding, overdue, unallocated: Number(facts?.lawyerSummary.unallocated ?? 0),
    teams: [...teams.values()].sort((a, b) => b.overdue - a.overdue || b.active - a.active || a.name.localeCompare(b.name, "zh-CN")),
    clients: [...clients.values()].sort((a, b) => b.overdue - a.overdue || b.balance - a.balance)
  };
}


/** 把同一授权、同一期间的净收款按上海自然月汇总；空月也保留。 */
export function receiptMonths(facts: Pick<FinanceFacts, "payments" | "refunds">, period: { start: Date; end: Date }) {
  const rows = periodReceipts(facts, period.start, period.end);
  const buckets = new Map<string, typeof rows>();
  for (let date = shMonthStart(period.start); date < period.end; date = shMonthStart(date, 1)) {
    buckets.set(shDayKey(date).slice(0, 7), []);
  }
  for (const row of rows) buckets.get(shDayKey(row.occurredAt).slice(0, 7))?.push(row);
  return Array.from(buckets, ([month, items]) => ({ month, ...periodReceiptSummary(items) }));
}
