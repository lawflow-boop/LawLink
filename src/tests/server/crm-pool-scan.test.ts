// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    salesLead: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    salesLeadOwnershipEvent: {
      create: vi.fn(),
    },
    leadPoolRule: {
      update: vi.fn(),
    },
    notification: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
  };
  const prisma = {
    leadPoolRule: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    salesLead: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return {
    tx,
    prisma,
    audit: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

import { shouldNotifyPoolWarning } from "@/lib/crm/pool-scan-policy";
import { scanCrmLeadPool } from "@/server/crm/pool-scan";

const NOW = new Date("2026-12-20T09:00:00+08:00");
const OWNER_ID = "cmcrmuser0000000000000001";
const LEAD_ID = "cmcrmlead0000000000000001";

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: "default",
    version: 3,
    enabled: true,
    warningDays: 7,
    graceDays: 3,
    firstFollowUpHours: 24,
    maxActiveLeads: null,
    timezone: "Asia/Shanghai",
    lastScannedAt: null,
    ...overrides,
  };
}

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: LEAD_ID,
    revision: 8,
    ownerId: OWNER_ID,
    ownerAssignedAt: new Date("2026-12-12T09:00:00+08:00"),
    lastEffectiveFollowUpAt: null,
    nextFollowUpAt: null,
    firstFollowUpDueAt: null,
    protectionUntil: null,
    poolStatus: "OWNED",
    closedAt: null,
    client: { name: "示例科技有限公司" },
    intake: null,
    ...overrides,
  };
}

describe("公海扫描通知", () => {
  it("同一天只通知一次", () => {
    expect(
      shouldNotifyPoolWarning({
        lastNotifiedAt: new Date("2026-12-20T10:00:00+08:00"),
        now: new Date("2026-12-20T18:00:00+08:00"),
      }),
    ).toBe(false);
  });

  it("跨日后可以再次通知", () => {
    expect(
      shouldNotifyPoolWarning({
        lastNotifiedAt: new Date("2026-12-20T10:00:00+08:00"),
        now: new Date("2026-12-21T09:00:00+08:00"),
      }),
    ).toBe(true);
  });
});

describe("公海定时扫描", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.setSystemTime(NOW);
    mocks.prisma.leadPoolRule.findUnique.mockResolvedValue(rule());
    mocks.prisma.leadPoolRule.update.mockResolvedValue({});
    mocks.prisma.salesLead.findMany.mockResolvedValue([lead()]);
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.tx.salesLead.findFirst.mockResolvedValue(lead());
    mocks.tx.salesLead.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
    mocks.tx.leadPoolRule.update.mockResolvedValue({});
    mocks.tx.notification.findFirst.mockResolvedValue(null);
    mocks.tx.notification.create.mockResolvedValue({});
    mocks.audit.mockResolvedValue(undefined);
  });

  it("规则关闭时不读取销售机会", async () => {
    mocks.prisma.leadPoolRule.findUnique.mockResolvedValue(
      rule({ enabled: false }),
    );

    await expect(scanCrmLeadPool()).resolves.toEqual({
      warnings: 0,
      reclaimed: 0,
      skipped: 0,
      failed: 0,
    });
    expect(mocks.prisma.salesLead.findMany).not.toHaveBeenCalled();
  });

  it("预警时更新状态并按日去重通知负责人", async () => {
    await expect(scanCrmLeadPool()).resolves.toMatchObject({
      warnings: 1,
      reclaimed: 0,
      failed: 0,
    });

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 8, closedAt: null },
      data: {
        poolStatus: "WARNING",
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: OWNER_ID,
        title: "客户跟进入口预警",
        content: "示例科技有限公司 已连续 8 天无有效跟进",
        href: `/crm/leads/${LEAD_ID}`,
      }),
    });
    expect(mocks.tx.notification.create.mock.calls[0][0].data.content).not.toMatch(
      /1[3-9]\d{9}/,
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CRM_POOL_SCAN" }),
    );
  });

  it("到达回收边界时清空负责人并记录归属事件", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      lead({
        ownerAssignedAt: new Date("2026-12-10T09:00:00+08:00"),
        poolStatus: "WARNING",
      }),
    ]);

    await expect(scanCrmLeadPool()).resolves.toMatchObject({
      warnings: 0,
      reclaimed: 1,
      skipped: 0,
      failed: 0,
    });

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 8, closedAt: null },
      data: {
        ownerId: null,
        lastOwnerId: OWNER_ID,
        poolStatus: "POOL",
        poolEnteredAt: NOW,
        returnReason: "连续 10 天无有效跟进",
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        salesLeadId: LEAD_ID,
        action: "RECLAIM",
        fromOwnerId: OWNER_ID,
        toOwnerId: null,
        ruleVersion: 3,
      }),
    });
    expect(mocks.tx.leadPoolRule.update).toHaveBeenCalledWith({
      where: { id: "default" },
      data: { lastScannedAt: NOW },
    });
  });

  it("回收前 revision 变化时跳过而不误收回", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      lead({
        ownerAssignedAt: new Date("2026-12-10T09:00:00+08:00"),
        poolStatus: "WARNING",
      }),
    ]);
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ revision: 9, ownerAssignedAt: new Date("2026-12-10T09:00:00+08:00") }),
    );

    await expect(scanCrmLeadPool()).resolves.toMatchObject({
      reclaimed: 0,
      skipped: 1,
    });
    expect(mocks.tx.salesLead.updateMany).not.toHaveBeenCalled();
  });

  it("单条记录失败时继续扫描并计入 failed", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      lead(),
      lead({ id: "cmcrmlead0000000000000002", revision: 2 }),
    ]);
    mocks.tx.salesLead.updateMany
      .mockRejectedValueOnce(new Error("数据库暂时不可用"))
      .mockResolvedValueOnce({ count: 1 });

    await expect(scanCrmLeadPool()).resolves.toMatchObject({
      warnings: 1,
      failed: 1,
    });
  });
});
