// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertAssignableOwner } from "@/lib/crm/access";

const mocks = vi.hoisted(() => {
  const tx = {
    salesLead: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    salesLeadOwnershipEvent: {
      create: vi.fn(),
    },
    leadPoolRule: {
      findUnique: vi.fn(),
    },
    clientFollowUp: {
      updateMany: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  };
  const prisma = {
    user: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return {
    tx,
    prisma,
    requireCrmSession: vi.fn(),
    resolveRoleUser: vi.fn(),
    replayOrReserveOperation: vi.fn(),
    finishOperation: vi.fn(),
    revalidatePath: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: mocks.resolveRoleUser,
}));
vi.mock("@/server/crm/operation-receipt", () => ({
  replayOrReserveOperation: mocks.replayOrReserveOperation,
  finishOperation: mocks.finishOperation,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  assignSalesLead,
  bulkAssignSalesLeads,
  protectSalesLead,
  returnSalesLeadToPool,
  unprotectSalesLead,
} from "@/server/crm/ownership";

const USER_ID = "cmcrmuser0000000000000001";
const OTHER_USER_ID = "cmcrmuser0000000000000002";
const LEAD_ID = "cmcrmlead0000000000000001";
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-20T09:00:00+08:00");
const UNTIL = new Date("2026-12-27T09:00:00+08:00");

function session(scope: "OWN" | "ALL" = "ALL") {
  return {
    session: {
      user: {
        id: USER_ID,
        role: scope === "ALL" ? "PRINCIPAL_LAWYER" : "CLIENT_ADVISOR",
        rolePermissions: [],
        managerAuthorized: false,
      },
    },
    scope,
  };
}

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: LEAD_ID,
    revision: 6,
    ownerId: null,
    poolStatus: "POOL",
    closedAt: null,
    ...overrides,
  };
}

describe("主管分配目标", () => {
  it("拒绝停用销售", () => {
    expect(() =>
      assertAssignableOwner({ active: true, role: "CLIENT_ADVISOR" }),
    ).not.toThrow();
    expect(() =>
      assertAssignableOwner({ active: false, role: "CLIENT_ADVISOR" }),
    ).toThrow("销售账号已停用");
  });

  it("拒绝没有 CRM 写入权限的账号", () => {
    expect(() =>
      assertAssignableOwner({ active: true, role: "FINANCE" }),
    ).toThrow("目标账号无客户经营权限");
  });
});

describe("销售机会所有权操作", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.setSystemTime(NOW);
    mocks.requireCrmSession.mockResolvedValue(session());
    mocks.prisma.user.findUnique.mockResolvedValue({
      active: true,
      role: "CLIENT_ADVISOR",
    });
    mocks.resolveRoleUser.mockResolvedValue({
      role: "CLIENT_ADVISOR",
      enabled: true,
      rolePermissions: [],
      managerAuthorized: false,
    });
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: false,
      result: null,
    });
    mocks.tx.salesLead.findFirst.mockResolvedValue(lead());
    mocks.tx.salesLead.findMany.mockResolvedValue([lead()]);
    mocks.tx.salesLead.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
    mocks.tx.leadPoolRule.findUnique.mockResolvedValue({
      version: 3,
      firstFollowUpHours: 24,
    });
    mocks.tx.clientFollowUp.updateMany.mockResolvedValue({ count: 0 });
    mocks.tx.auditLog.create.mockResolvedValue({});
    mocks.finishOperation.mockResolvedValue(undefined);
  });

  it("主管分配公海客户并从当前时刻重算首跟期限", async () => {
    await expect(
      assignSalesLead({
        salesLeadId: LEAD_ID,
        ownerId: OTHER_USER_ID,
        reason: "主管分配",
        operationId: OPERATION_ID,
      }),
    ).resolves.toEqual({
      ok: true,
      id: LEAD_ID,
      ownerId: OTHER_USER_ID,
    });

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 6, closedAt: null },
      data: {
        ownerId: OTHER_USER_ID,
        ownerAssignedAt: NOW,
        firstFollowUpDueAt: new Date("2026-12-21T09:00:00+08:00"),
        poolStatus: "OWNED",
        poolEnteredAt: null,
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        salesLeadId: LEAD_ID,
        action: "ASSIGN",
        fromOwnerId: null,
        toOwnerId: OTHER_USER_ID,
        actorId: USER_ID,
      }),
    });
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      { id: LEAD_ID, ownerId: OTHER_USER_ID },
    );
  });

  it("目标账号停用时分配失败且不写销售机会", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      active: false,
      role: "CLIENT_ADVISOR",
    });

    await expect(
      assignSalesLead({
        salesLeadId: LEAD_ID,
        ownerId: OTHER_USER_ID,
        reason: "主管分配",
        operationId: OPERATION_ID,
      }),
    ).rejects.toThrow("销售账号已停用");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("批量超过 50 个唯一客户时直接拒绝", async () => {
    const ids = Array.from(
      { length: 51 },
      (_, index) => `c${String(index + 1).padStart(24, "0")}`,
    );

    await expect(
      bulkAssignSalesLeads({
        salesLeadIds: ids,
        ownerId: OTHER_USER_ID,
        reason: "批量分配",
      }),
    ).rejects.toThrow();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("批量中任一客户缺失时整批不更新", async () => {
    const secondId = "cmcrmlead0000000000000002";

    await expect(
      bulkAssignSalesLeads({
        salesLeadIds: [LEAD_ID, secondId],
        ownerId: OTHER_USER_ID,
        reason: "批量分配",
      }),
    ).rejects.toThrow("部分销售机会不存在");
    expect(mocks.tx.salesLead.updateMany).not.toHaveBeenCalled();
  });

  it("保护客户时记录保护人和到期时间", async () => {
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: OTHER_USER_ID, poolStatus: "OWNED" }),
    );

    await expect(
      protectSalesLead({
        salesLeadId: LEAD_ID,
        until: UNTIL,
        reason: "客户出差，约定下周再谈",
      }),
    ).resolves.toEqual({ ok: true, id: LEAD_ID });

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 6, closedAt: null },
      data: {
        protectionUntil: UNTIL,
        protectionReason: "客户出差，约定下周再谈",
        protectedById: USER_ID,
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "PROTECT" }),
    });
  });

  it("解除保护时清空保护信息", async () => {
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: OTHER_USER_ID, poolStatus: "OWNED" }),
    );

    await unprotectSalesLead({
      salesLeadId: LEAD_ID,
      reason: "客户已同意恢复跟进",
    });

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 6, closedAt: null },
      data: {
        protectionUntil: null,
        protectionReason: null,
        protectedById: null,
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "UNPROTECT" }),
    });
  });

  it("普通销售只能主动退回本人客户", async () => {
    mocks.requireCrmSession.mockResolvedValue(session("OWN"));
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: OTHER_USER_ID, poolStatus: "OWNED" }),
    );

    await expect(
      returnSalesLeadToPool({
        salesLeadId: LEAD_ID,
        reason: "客户暂无预算",
        operationId: OPERATION_ID,
      }),
    ).rejects.toThrow("只能退回本人负责的销售机会");
    expect(mocks.tx.salesLead.updateMany).not.toHaveBeenCalled();
  });

  it("本人主动退回时取消待办并进入公海", async () => {
    mocks.requireCrmSession.mockResolvedValue(session("OWN"));
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: USER_ID, poolStatus: "OWNED" }),
    );

    await expect(
      returnSalesLeadToPool({
        salesLeadId: LEAD_ID,
        reason: "客户暂无预算",
        operationId: OPERATION_ID,
      }),
    ).resolves.toEqual({ ok: true, id: LEAD_ID });

    expect(mocks.tx.clientFollowUp.updateMany).toHaveBeenCalledWith({
      where: { salesLeadId: LEAD_ID, status: "PENDING" },
      data: { status: "CANCELED" },
    });
    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 6, ownerId: USER_ID, closedAt: null },
      data: {
        ownerId: null,
        lastOwnerId: USER_ID,
        poolStatus: "POOL",
        poolEnteredAt: NOW,
        returnReason: "客户暂无预算",
        nextFollowUpAt: null,
        firstFollowUpDueAt: null,
        protectionUntil: null,
        protectionReason: null,
        protectedById: null,
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "MANUAL_RETURN",
        fromOwnerId: USER_ID,
        toOwnerId: null,
      }),
    });
  });
});
