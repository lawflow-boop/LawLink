// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import { assertClaimableLead } from "@/server/crm/claims";

const mocks = vi.hoisted(() => {
  const tx = {
    leadPoolRule: {
      findUnique: vi.fn(),
    },
    salesLead: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    salesLeadOwnershipEvent: {
      create: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  };
  const prisma = {
    $transaction: vi.fn(),
  };
  return {
    tx,
    prisma,
    requireCrmSession: vi.fn(),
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
vi.mock("@/server/crm/operation-receipt", () => ({
  replayOrReserveOperation: mocks.replayOrReserveOperation,
  finishOperation: mocks.finishOperation,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { claimSalesLead } from "@/server/crm/claims";

const LEAD_ID = "cmcrmlead0000000000000001";
const USER_ID = "cmcrmuser0000000000000001";
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-20T09:00:00+08:00");

const poolLead = {
  id: LEAD_ID,
  revision: 4,
  poolStatus: "POOL" as const,
  ownerId: null,
  closedAt: null,
};

function session(scope: "OWN" | "ALL" = "OWN") {
  return {
    session: {
      user: {
        id: USER_ID,
        role: scope === "OWN" ? "CLIENT_ADVISOR" : "PRINCIPAL_LAWYER",
        rolePermissions: [],
        managerAuthorized: false,
      },
    },
    scope,
  };
}

describe("公海领取状态", () => {
  it("可领取公海客户", () => {
    expect(() => assertClaimableLead(poolLead)).not.toThrow();
  });

  it("已被领取时明确拒绝", () => {
    expect(() =>
      assertClaimableLead({
        ...poolLead,
        poolStatus: "OWNED",
        ownerId: "u2",
      }),
    ).toThrow(ActionError);
  });

  it("已关闭客户不可领取", () => {
    expect(() =>
      assertClaimableLead({ ...poolLead, closedAt: new Date() }),
    ).toThrow("客户已关闭，不能领取");
  });
});

describe("公海领取服务", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.setSystemTime(NOW);
    mocks.requireCrmSession.mockResolvedValue(session());
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: false,
      result: null,
    });
    mocks.tx.leadPoolRule.findUnique.mockResolvedValue({
      version: 3,
      firstFollowUpHours: 24,
    });
    mocks.tx.salesLead.findFirst.mockResolvedValue(poolLead);
    mocks.tx.salesLead.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
    mocks.tx.auditLog.create.mockResolvedValue({});
    mocks.finishOperation.mockResolvedValue(undefined);
  });

  it("只有个人客户顾问范围可领取", async () => {
    mocks.requireCrmSession.mockResolvedValue(session("ALL"));

    await expect(
      claimSalesLead({ salesLeadId: LEAD_ID, operationId: OPERATION_ID }),
    ).rejects.toThrow("仅客户顾问可领取公海客户");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("相同操作编号直接重放首次领取结果", async () => {
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: true,
      result: { id: LEAD_ID },
    });

    await expect(
      claimSalesLead({ salesLeadId: LEAD_ID, operationId: OPERATION_ID }),
    ).resolves.toEqual({ ok: true, id: LEAD_ID });
    expect(mocks.tx.salesLead.findFirst).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("条件领取后记录归属事件、审计和操作结果", async () => {
    await expect(
      claimSalesLead({ salesLeadId: LEAD_ID, operationId: OPERATION_ID }),
    ).resolves.toEqual({ ok: true, id: LEAD_ID });

    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: "Serializable",
        timeout: 15_000,
      },
    );
    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: {
        id: LEAD_ID,
        revision: 4,
        poolStatus: "POOL",
        ownerId: null,
        closedAt: null,
      },
      data: {
        ownerId: USER_ID,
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
        action: "CLAIM",
        toOwnerId: USER_ID,
        actorId: USER_ID,
        ruleVersion: 3,
      }),
    });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "CRM_POOL_CLAIM",
        targetType: "SalesLead",
        targetId: LEAD_ID,
      }),
    });
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      { id: LEAD_ID },
    );
  });

  it("并发竞争失败时给出明确刷新提示", async () => {
    mocks.tx.salesLead.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      claimSalesLead({ salesLeadId: LEAD_ID, operationId: OPERATION_ID }),
    ).rejects.toThrow("该客户刚刚已被其他人领取");
    expect(mocks.tx.salesLeadOwnershipEvent.create).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });
});
