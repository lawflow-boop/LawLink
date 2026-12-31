import { getFinanceFacts, periodReceipts, type FinanceFacts } from "@/server/finance/facts";
/**
 * v0.20: 律所报表数据聚合（纯 read-only，无 use server）
 *
 * 4 个口径（来自 PRD 后续规划）：
 *  - 案件量：本期新收 / 在办 / 已结案 / 已归档
 *  - 类别分布：按 MatterCategory
 *  - 律师产出：每个律师承办案件数 / 已结案数 / 收款金额
 *  - 客户应收：按客户聚合 应收 - 已收
 *
 * 时间范围：调用方传 [start, end)，按收案日（缺失时取建档日）落入本期为「新收」。
 */
import { receiptMonths, summarizeBusiness } from "./business";
import { newMatterWhere } from "./intake-date";
import type { ReportAccess } from "@/lib/roles/report-scope";
import { prisma } from "@/lib/prisma";
import { Prisma, type MatterCategory } from "@prisma/client";
import { shDayKey, shParts } from "@/lib/ui/sh-time";
import { ActionError } from "@/lib/action-error";

export type ReportPeriod = {
  label: string;
  start: Date;
  end: Date;
};

/** 上海月首（本地构造在 UTC 容器会把「本月」窗口起点偏到 1 日 08:00） */
function shMonthStart(y: number, m: number): Date {
  return new Date(`${y}-${String(m).padStart(2, "0")}-01T00:00:00+08:00`);
}

export function periodPresets(now = new Date()): Record<"month" | "quarter" | "year" | "lastYear", ReportPeriod> {
  // 2026-09-20 第五轮审计时区修复：报表窗口此前按服务器本地年月构造（UTC 容器
  // 每月 1 日 0-8 点的收款/立案落入上月、标签也显示上期），统一上海口径
  const { y, m } = shParts(now);
  const q = Math.floor((m - 1) / 3);
  return {
    month: {
      label: `${y} 年 ${m} 月`,
      start: shMonthStart(y, m),
      end: shMonthStart(y + (m === 12 ? 1 : 0), m === 12 ? 1 : m + 1)
    },
    quarter: {
      label: `${y} 年 Q${q + 1}`,
      start: shMonthStart(y, q * 3 + 1),
      end: shMonthStart(y + (q === 3 ? 1 : 0), q === 3 ? 1 : q * 3 + 4)
    },
    year: {
      label: `${y} 年度`,
      start: shMonthStart(y, 1),
      end: shMonthStart(y + 1, 1)
    },
    lastYear: {
      label: `${y - 1} 年度`,
      start: shMonthStart(y - 1, 1),
      end: shMonthStart(y, 1)
    }
  };
}

/**
 * 解析自定义时间范围（含 start，不含 end，半开区间）。
 * - start/end 必须 yyyy-MM-dd，否则抛错
 * - end > start
 * - 跨度 ≤ 5 年（防止误输入年份导致全库扫描）
 */
export function customPeriod(startStr: string, endStr: string): ReportPeriod {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(startStr) || !re.test(endStr)) {
    throw new ActionError("日期格式不合法，需要 yyyy-MM-dd");
  }
  // 2026-09-20 第五轮审计时区修复：自定义区间按上海日界解释（用户选 2026-09-20
  // 即上海 09-20 00:00 起，不再随服务器时区整体偏移）；日期回读校验拦截月末溢出
  const start = new Date(`${startStr}T00:00:00+08:00`);
  // end 解释为"含当天"，转半开区间需 +1 天
  const end = new Date(`${endStr}T00:00:00+08:00`);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || shDayKey(start) !== startStr || shDayKey(end) !== endStr) {
    throw new ActionError("日期格式不合法，需要 yyyy-MM-dd");
  }
  end.setUTCDate(end.getUTCDate() + 1);
  if (end.getTime() <= start.getTime()) {
    throw new ActionError("结束日期必须晚于起始日期");
  }
  const days = (end.getTime() - start.getTime()) / 86400_000;
  if (days > 5 * 366) {
    throw new ActionError("自定义跨度不能超过 5 年");
  }
  return {
    label: `${startStr} ~ ${endStr}`,
    start,
    end
  };
}

export type ReportKpis = {
  newIntake: number;
  inProgress: number;
  closed: number;
  archived: number;
  archivedOfClosed: number;
  archiveRate: number;
};

export type CategoryBreakdown = {
  category: MatterCategory;
  count: number;
};

export type LawyerOutput = {
  userId: string;
  name: string;
  ownedCount: number; // owner = userId 的案件数
  closedCount: number;
  receivedAmount: number; // 收款金额
};

export type ClientReceivable = {
  clientId: string;
  name: string;
  receivable: number;
  received: number;
  balance: number;
  overdue: number;
};

export type ClientSourceBreakdown = {
  source: string;
  count: number;
  intakeCount: number; // 该来源客户名下案件数（含关联）
};

export type ReportData = {
  receiptMonths: ReturnType<typeof receiptMonths>;
  canFinance: boolean;
  business: Omit<ReturnType<typeof summarizeBusiness>, "clients">;
  financeReady: boolean;
  period: ReportPeriod;
  kpis: ReportKpis;
  byCategory: CategoryBreakdown[];
  byLawyer: LawyerOutput[];
  byClientReceivable: ClientReceivable[];
  byClientSource: ClientSourceBreakdown[];
};

export async function getReportData(period: ReportPeriod, access: ReportAccess, snapshot?: FinanceFacts | null): Promise<ReportData> {
  const range = { gte: period.start, lt: period.end };
  const fresh = newMatterWhere(period, access.matters);
  const closedWhere = { closedAt: range, AND: [access.matters], deletedAt: null };
  const active = { status: "IN_PROGRESS", AND: [access.matters], deletedAt: null } satisfies Prisma.MatterWhereInput;
  // 案件指标共用同一快照，防止并发结案、归档造成分子分母跨版本。
  const [archived, archivedOfClosed, cats, lawyerOwnedRaw, lawyerClosedRaw, currentByOwner] = await prisma.$transaction(tx => Promise.all([
    tx.matter.count({ where: { archivedAt: range, deletedAt: null, AND: [access.matters] } }),
    tx.matter.count({ where: { ...closedWhere, archivedAt: { not: null }, status: "ARCHIVED" } }),
    tx.matter.groupBy({ by: ["category"], where: fresh, _count: { _all: true } }),
    tx.matter.groupBy({ by: ["ownerId"], where: fresh, _count: { _all: true } }),
    tx.matter.groupBy({ by: ["ownerId"], where: closedWhere, _count: { _all: true } }),
    tx.matter.groupBy({ by: ["ownerId"], where: active, _count: { _all: true } })
  ]), { isolationLevel: "RepeatableRead" });
  const inProgress = currentByOwner.reduce((sum, c) => sum + c._count._all, 0);
  const byCategory = cats.map(c => ({ category: c.category, count: c._count._all }));
  const newIntake = byCategory.reduce((sum, c) => sum + c.count, 0);
  const closed = lawyerClosedRaw.reduce((sum, c) => sum + c._count._all, 0);
  const archiveRate = closed ? archivedOfClosed / closed : 0;

  // 律师本期收款：FeeEntry.type=RECEIVED + occurredAt 在本期 + matter.ownerId
  const facts = !access.canFinance ? null : snapshot === undefined
    ? await getFinanceFacts({ deletedAt: null, AND: [access.finance] }) : snapshot;
  const feeReceivedRaw = facts ? periodReceipts(facts,period.start,period.end) : !access.canFinance ? [] : await prisma.feeEntry.findMany({
    where: {
      type: "RECEIVED", moneyKind: "LAWYER_FEE",
      confirmState: "CONFIRMED",
      occurredAt: { gte: period.start, lt: period.end },
      matter: { deletedAt: null, AND: [access.finance] }
    },
    select: { amount: true, matter: { select: { ownerId: true } } }
  });
  const receivedByOwner = new Map<string, number>();
  for (const f of feeReceivedRaw) {
    const oid = f.matter?.ownerId;
    if (!oid) continue;
    receivedByOwner.set(oid, new Prisma.Decimal(receivedByOwner.get(oid) ?? 0).plus(f.amount).toNumber());
  }

  const userIds = new Set<string>();
  for (const r of lawyerOwnedRaw) userIds.add(r.ownerId);
  for (const r of lawyerClosedRaw) userIds.add(r.ownerId);
  for (const id of receivedByOwner.keys()) userIds.add(id);
  for (const row of currentByOwner) userIds.add(row.ownerId);
  for (const r of facts?.receivables ?? []) if (r.moneyKind === "LAWYER_FEE") userIds.add(r.matter.ownerId);
  const users = await prisma.user.findMany({
    where: { id: { in: Array.from(userIds) } },
    select: {
      id: true, name: true, active: true,
      teamMemberships: { where: { active: true, team: { active: true } },
        select: { team: { select: { name: true } } } }
    }
  });
  const userNameById = new Map(users.map((u) => [u.id, u.name]));
  const ownedByOwner = new Map(lawyerOwnedRaw.map((r) => [r.ownerId, r._count._all]));
  const closedByOwner = new Map(lawyerClosedRaw.map((r) => [r.ownerId, r._count._all]));

  const byLawyer: LawyerOutput[] = Array.from(userIds)
    .filter(uid => ownedByOwner.has(uid) || closedByOwner.has(uid) || receivedByOwner.has(uid))
    .map((uid) => ({
      userId: uid,
      name: userNameById.get(uid) ?? uid,
      ownedCount: ownedByOwner.get(uid) ?? 0,
      closedCount: closedByOwner.get(uid) ?? 0,
      receivedAmount: receivedByOwner.get(uid) ?? 0
    }))
    .sort((a, b) => b.receivedAmount - a.receivedAmount || b.ownedCount - a.ownedCount);

  // 客户应收：FeeEntry RECEIVABLE / RECEIVED 按 matter.primaryClient 聚合
  const fees = facts || !access.canFinance ? [] : await prisma.feeEntry.findMany({
    where: {
      type: { in: ["RECEIVABLE", "RECEIVED"] }, moneyKind: "LAWYER_FEE",
      confirmState: "CONFIRMED",
      occurredAt: { gte: period.start, lt: period.end },
      matter: { deletedAt: null, AND: [access.finance] }
    },
    select: {
      type: true,
      amount: true,
      matter: { select: { primaryClient: { select: { id: true, name: true } } } }
    }
  });
  const byClient = new Map<string, ClientReceivable>();
  for (const f of fees) {
    const c = f.matter?.primaryClient;
    if (!c) continue;
    if (!byClient.has(c.id)) {
      byClient.set(c.id, {
        clientId: c.id,
        name: c.name,
        receivable: 0,
        received: 0,
        overdue: 0, balance: 0
      });
    }
    const row = byClient.get(c.id)!;
    if (f.type === "RECEIVABLE") row.receivable += Number(f.amount);
    if (f.type === "RECEIVED") row.received += Number(f.amount);
  }
  for (const row of byClient.values()) row.balance = row.receivable - row.received;
  const { clients: balances, ...business } = summarizeBusiness(facts, period, users, byLawyer, currentByOwner);
  const byClientReceivable = facts ? balances : Array.from(byClient.values()).sort((a, b) => b.balance - a.balance);

  // 主客户和共同客户均纳入，按客户与案件配对去重。仅统计授权案件关联的客户。
  const clients = await prisma.client.findMany({
    where: { deletedAt: null, OR: [{ matters: { some: access.matters } }, { matterLinks: { some: { matter: access.matters } } }] },
    select: {
      source: true,
      matters: { where: access.matters, select: { id: true } },
      matterLinks: { where: { matter: access.matters }, select: { matterId: true } }
    }
  });
  const sources = new Map<string, ClientSourceBreakdown>();
  for (const c of clients) {
    const source = c.source?.trim() || "未记录";
    const row = sources.get(source) ?? { source, count: 0, intakeCount: 0 };
    row.count++;
    row.intakeCount += new Set([...c.matters.map(m => m.id), ...c.matterLinks.map(m => m.matterId)]).size;
    sources.set(source, row);
  }
  const byClientSource = [...sources.values()].sort((a, b) => b.count - a.count);

  return {
    canFinance: access.canFinance,
    business,
    financeReady: Boolean(facts),
    receiptMonths: facts ? receiptMonths(facts, period) : [],
    period,
    kpis: { newIntake, inProgress, closed, archived, archivedOfClosed, archiveRate },
    byCategory, byLawyer, byClientReceivable, byClientSource
  };
}
