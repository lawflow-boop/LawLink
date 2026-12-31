// @vitest-environment node
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinanceFacts } from "@/server/finance/facts";
import { summarizeBusiness } from "@/server/reports/business";
import { customPeriod, getReportData } from "@/server/reports/queries";
import { reportAccess } from "@/lib/roles/report-scope";
import { getRisks, riskConditions } from "@/server/reports/risks";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  matter: { count: vi.fn(), groupBy: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  client: { findMany: vi.fn() },
  approvalRequest: { findMany: vi.fn() },
  deadline: { count: vi.fn(), findMany: vi.fn() }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
const now = new Date("2026-12-25T16:01:00Z");
const period = customPeriod("2026-12-01", "2026-12-31");
const observer = { id: "obs", role: "CUSTOM", rolePermissions: [{ permissionKey: "reports.read", scope: "ALL" }] } as const;
const user = { ...observer, rolePermissions: [...observer.rolePermissions] };
const owner = { id: "u", active: true, teamMemberships: [{ team: { name: "商事" } }] };

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(fn => fn(db));
  db.matter.count.mockResolvedValue(0);
  db.matter.findMany.mockResolvedValue([]);
  db.client.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([owner]);
  db.approvalRequest.findMany.mockResolvedValue([]);
});

describe("经营报表", () => {
  it("当期归档包含旧案，归档率只计算同一批结案，收案日仅在空值时回退", async () => {
    db.matter.count.mockResolvedValueOnce(5).mockResolvedValueOnce(1);
    const sample = { ownerId: "u", _count: { _all: 2 } };
    db.matter.groupBy.mockResolvedValueOnce([{ category: "CRIMINAL", _count: { _all: 2 } }])
      .mockResolvedValueOnce([sample]).mockResolvedValueOnce([sample]).mockResolvedValueOnce([]);
    const result = await getReportData(period, reportAccess(user));
    expect(result.kpis).toMatchObject({ newIntake: 2, closed: 2, archived: 5, archiveRate: 0.5 });
    const range = { gte: period.start, lt: period.end };
    expect(db.matter.count.mock.calls[1][0].where).toMatchObject({ closedAt: range, status: "ARCHIVED" });
    expect(db.matter.groupBy.mock.calls[0][0].where.OR).toEqual([{ intakeDate: range }, { intakeDate: null, createdAt: range }]);
    expect(result.canFinance).toBe(false);
  });

  it("仅统计律师费及当期退款，未到期、未满足条件与逾期分开，未指定客户仍计入余额", () => {
    const money = (n: number) => new Prisma.Decimal(n);
    const matter = { ownerId: "u", primaryClient: null };
    const payment = { moneyKind: "LAWYER_FEE", originalAmount: money(100.1), occurredAt: period.start, matter };
    const ar = { moneyKind: "LAWYER_FEE", dueState: "DATE_SET", dueDate: new Date("2026-12-25T12:00Z"),
      matter, effectiveAmount: money(300), settledAmount: money(80), outstanding: money(220) };
    const facts = {
      payments: [payment, { ...payment, occurredAt: period.end }, { ...payment, moneyKind: "OTHER" }],
      refunds: [{ ...payment, amount: money(130.3) }],
      receivables: [ar, { ...ar, dueDate: now }, { ...ar, dueState: "CONDITIONAL" }, { ...ar, moneyKind: "OTHER" }],
      lawyerSummary: { unallocated: "21" }
    } as unknown as FinanceFacts;
    const result = summarizeBusiness(facts, period, [owner], [], [], now);
    expect(result).toMatchObject({ netReceived: -30.2, refundTotal: 130.3, outstanding: 660, overdue: 220, unallocated: 21 });
    expect(result.teams).toEqual([expect.objectContaining({ name: "商事", received: -30.2, overdue: 220 })]);
    expect(result.clients[0]).toMatchObject({ name: "未指定主客户", balance: 660, overdue: 220 });
  });

  it("多团队归属单列，不重复计算", () => {
    const result = summarizeBusiness(null, period, [{ ...owner, teamMemberships: [...owner.teamMemberships, { team: { name: "行政" } }] }],
      [], [{ ownerId: "u", _count: { _all: 2 } }]);
    expect(result.teams).toEqual([expect.objectContaining({ name: "多团队待核", active: 2 })]);
  });

  it("单案只读不构成报表导出依据", () => {
    const actor = { id: "u", role: "LAWYER", managerAuthorized: true };
    const scope = reportAccess(actor, true);
    expect(JSON.stringify(scope)).not.toContain("readGrants");
    expect(JSON.stringify(scope.finance)).toContain("ownerId");
  });
});

describe("管理风险", () => {
  it("按上海今日起算七日，归档排除在审件，审批只看已激活的当前步骤", () => {
    const c = riskConditions(now);
    expect(c.overdue.lt.toISOString()).toBe("2026-12-25T16:00:00.000Z");
    expect(c.soon).toEqual({ gte: c.overdue.lt, lt: new Date("2027-01-01T16:00Z") });
    expect(c.archive.archiveRecords.none.status.in).toEqual(["PENDING_REVIEW", "APPROVED"]);
    expect(c.waiting).toEqual({ status: "ACTIVE", activatedAt: { lte: new Date("2026-12-23T16:01Z") } });
  });

  it("仅有报表查看权时，手动传入风险分类也不读取专项数据", async () => {
    const result = await getRisks(user, "overdue", "1", now);
    expect(result.categories.map(c => c.key)).toEqual(["stale", "archive"]);
    expect(db.approvalRequest.findMany).not.toHaveBeenCalled();
    expect(db.deadline.count).not.toHaveBeenCalled();
    expect(db.deadline.findMany).not.toHaveBeenCalled();
  });

  it("明细分页以有权查看的总数为准，数量和明细使用相同的详情过滤", async () => {
    db.deadline.count.mockResolvedValueOnce(50).mockResolvedValueOnce(0).mockResolvedValueOnce(7);
    db.deadline.findMany.mockResolvedValue([]);
    const result = await getRisks({ id: "u", role: "LAWYER", managerAuthorized: true }, "overdue", "99", now);
    expect(result).toMatchObject({ selected: { count: 50 }, visible: 7, index: 2, pages: 2 });
    expect(db.deadline.findMany.mock.calls[0][0]).toMatchObject({
      where: db.deadline.count.mock.calls[2][0].where, take: 6, skip: 6
    });
    expect(JSON.stringify(db.deadline.findMany.mock.calls[0][0].where)).toContain("readGrants");
  });
});

it("上海月界、退款净额和空月与报表期间一致", async () => {
  const { receiptMonths } = await import("@/server/reports/business");
  const period = customPeriod("2026-11-30", "2027-01-31");
  const payment = { moneyKind: "LAWYER_FEE", originalAmount: new Prisma.Decimal("120.10"), occurredAt: new Date("2026-11-30T15:59:59Z") };
  const facts = {
    payments: [payment,{...payment,moneyKind:"CLIENT_FUNDS"},{...payment,occurredAt:period.end}],
    refunds: [{...payment,amount:new Prisma.Decimal("20.01"),occurredAt:new Date("2026-11-30T16:00:00Z")}]
  } as unknown as FinanceFacts;
  expect(receiptMonths(facts,period)).toEqual([
    {month:"2026-11",netReceived:120.1,confirmedCount:1,refundTotal:0},
    {month:"2026-12",netReceived:-20.01,confirmedCount:0,refundTotal:20.01},
    {month:"2027-01",netReceived:0,confirmedCount:0,refundTotal:0}
  ]);
});
