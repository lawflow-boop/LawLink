// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordActivitySchema } from "@/server/crm/schemas";

const mocks = vi.hoisted(() => {
  const tx = {
    salesLead: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    clientActivity: {
      create: vi.fn(),
    },
    clientFollowUp: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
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
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));
vi.mock("@/server/crm/operation-receipt", () => ({
  replayOrReserveOperation: mocks.replayOrReserveOperation,
  finishOperation: mocks.finishOperation,
}));

import { recordSalesLeadActivity } from "@/server/crm/activities";
import { recordSalesLeadActivityTx } from "@/server/crm/activity-core";

const LEAD_ID = "cmcrmlead0000000000000001";
const FOLLOW_UP_ID = "cmcrmfollowup000000000001";
const USER_ID = "cmcrmuser0000000000000001";
const OTHER_USER_ID = "cmcrmuser0000000000000002";
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const OCCURRED_AT = new Date("2026-12-03T10:00:00.000Z");
const NEXT_FOLLOW_UP_AT = new Date("2026-12-05T10:00:00.000Z");
const LAST_EFFECTIVE_AT = new Date("2026-11-28T10:00:00.000Z");
const FIRST_DUE_AT = new Date("2026-11-29T10:00:00.000Z");

function session() {
  return {
    session: {
      user: {
        id: USER_ID,
        role: "CLIENT_ADVISOR",
        rolePermissions: [],
        managerAuthorized: false,
      },
    },
    scope: "OWN" as const,
  };
}

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: LEAD_ID,
    clientId: "cmclient0000000000000001",
    ownerId: USER_ID,
    stage: "CONTACTED",
    intentLevel: "B",
    lastEffectiveFollowUpAt: LAST_EFFECTIVE_AT,
    firstFollowUpDueAt: FIRST_DUE_AT,
    revision: 7,
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    salesLeadId: LEAD_ID,
    channel: "PHONE",
    outcome: "CONNECTED",
    summary: "客户询问代理费",
    occurredAt: OCCURRED_AT,
    nextFollowUpAt: NEXT_FOLLOW_UP_AT,
    operationId: OPERATION_ID,
    ...overrides,
  };
}

describe("CRM 沟通记录", () => {
  it("接通电话必须有摘要", () => {
    expect(
      recordActivitySchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        channel: "PHONE",
        outcome: "CONNECTED",
        summary: "客户询问代理费",
        operationId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(true);
    expect(
      recordActivitySchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        channel: "PHONE",
        outcome: "CONNECTED",
        summary: "",
        operationId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(false);
  });

  it.each(["VISIT_BOOKED", "DEFERRED", "NO_INTENT"])(
    "%s 等有效结果也必须填写摘要",
    (outcome) => {
      expect(
        recordActivitySchema.safeParse({
          salesLeadId: "cmcrmlead0000000000000001",
          channel: "PHONE",
          outcome,
          summary: "",
          operationId: "11111111-1111-4111-8111-111111111111",
        }).success,
      ).toBe(false);
    },
  );

  it("预约到所必须有到所时间", () => {
    expect(
      recordActivitySchema.safeParse({
        salesLeadId: "cmcrmlead0000000000000001",
        channel: "PHONE",
        outcome: "VISIT_BOOKED",
        summary: "客户确认下周二到所",
        operationId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(false);
  });
});

describe("SalesLead 有效跟进", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCrmSession.mockResolvedValue(session());
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.tx.salesLead.findFirst.mockResolvedValue(lead());
    mocks.tx.salesLead.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.clientActivity.create.mockResolvedValue({ id: "activity-1" });
    mocks.tx.clientFollowUp.findFirst.mockResolvedValue({
      id: FOLLOW_UP_ID,
    });
    mocks.tx.clientFollowUp.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.auditLog.create.mockResolvedValue({});
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: false,
      result: null,
    });
    mocks.finishOperation.mockResolvedValue(undefined);
  });

  it("OWN 顾问不能替其他负责人记录沟通", async () => {
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: OTHER_USER_ID }),
    );

    await expect(recordSalesLeadActivity(input())).rejects.toThrow(
      "无权操作该销售机会",
    );
    expect(mocks.tx.clientActivity.create).not.toHaveBeenCalled();
  });

  it("预约到访记为有效跟进并推进阶段", async () => {
    await expect(
      recordSalesLeadActivity(
        input({
          outcome: "VISIT_BOOKED",
          intentLevel: "A",
          visitAt: NEXT_FOLLOW_UP_AT,
        }),
      ),
    ).resolves.toEqual({
      ok: true,
      id: "activity-1",
      effective: true,
    });

    expect(mocks.tx.clientActivity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        salesLeadId: LEAD_ID,
        clientId: "cmclient0000000000000001",
        outcome: "VISIT_BOOKED",
        summary: "客户询问代理费",
        occurredAt: OCCURRED_AT,
        createdById: USER_ID,
        operationId: OPERATION_ID,
      }),
      select: { id: true },
    });
    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 7 },
      data: {
        lastEffectiveFollowUpAt: OCCURRED_AT,
        nextFollowUpAt: NEXT_FOLLOW_UP_AT,
        intentLevel: "A",
        firstFollowUpDueAt: null,
        stage: "VISIT_BOOKED",
        revision: { increment: 1 },
      },
    });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: USER_ID,
        action: "CRM_SALES_LEAD_ACTIVITY",
        targetType: "SalesLead",
        targetId: LEAD_ID,
      }),
    });
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      { id: "activity-1", effective: true },
    );
  });

  it("在线动作和补交接口共用无会话事务核心", async () => {
    await expect(
      recordSalesLeadActivityTx(
        mocks.tx as never,
        {
          id: USER_ID,
          role: "CLIENT_ADVISOR",
          rolePermissions: [],
          managerAuthorized: false,
        },
        input(),
      ),
    ).resolves.toEqual({
      ok: true,
      id: "activity-1",
      effective: true,
    });
    expect(mocks.requireCrmSession).not.toHaveBeenCalled();
  });

  it("未接通不覆盖上次有效跟进", async () => {
    await expect(
      recordSalesLeadActivity(
        input({
          outcome: "NO_ANSWER",
          summary: "",
          intentLevel: undefined,
          nextFollowUpAt: undefined,
        }),
      ),
    ).resolves.toEqual({
      ok: true,
      id: "activity-1",
      effective: false,
    });

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith({
      where: { id: LEAD_ID, revision: 7 },
      data: {
        lastEffectiveFollowUpAt: LAST_EFFECTIVE_AT,
        nextFollowUpAt: null,
        intentLevel: "B",
        firstFollowUpDueAt: FIRST_DUE_AT,
        stage: "CONTACTED",
        revision: { increment: 1 },
      },
    });
  });

  it("明确无意向时标记销售机会流失", async () => {
    await recordSalesLeadActivity(
      input({
        outcome: "NO_INTENT",
        summary: "客户决定不委托",
      }),
    );

    expect(mocks.tx.salesLead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stage: "LOST",
          lastEffectiveFollowUpAt: OCCURRED_AT,
          firstFollowUpDueAt: null,
        }),
      }),
    );
  });

  it("完成关联跟进任务并填写结果与完成时间", async () => {
    await recordSalesLeadActivity(
      input({
        followUpId: FOLLOW_UP_ID,
      }),
    );

    expect(mocks.tx.clientFollowUp.findFirst).toHaveBeenCalledWith({
      where: {
        id: FOLLOW_UP_ID,
        salesLeadId: LEAD_ID,
        status: "PENDING",
      },
      select: { id: true },
    });
    expect(mocks.tx.clientFollowUp.updateMany).toHaveBeenCalledWith({
      where: {
        id: FOLLOW_UP_ID,
        salesLeadId: LEAD_ID,
        status: "PENDING",
      },
      data: {
        status: "DONE",
        completedAt: OCCURRED_AT,
        result: "客户询问代理费",
      },
    });
  });

  it("拒绝完成其他销售机会的跟进任务", async () => {
    mocks.tx.clientFollowUp.findFirst.mockResolvedValue(null);

    await expect(
      recordSalesLeadActivity(input({ followUpId: FOLLOW_UP_ID })),
    ).rejects.toThrow("跟进任务不存在或已处理");
    expect(mocks.tx.clientActivity.create).not.toHaveBeenCalled();
  });

  it("相同操作编号直接重放首次结果", async () => {
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: true,
      result: { id: "activity-old", effective: true },
    });

    await expect(recordSalesLeadActivity(input())).resolves.toEqual({
      ok: true,
      id: "activity-old",
      effective: true,
    });
    expect(mocks.tx.clientActivity.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.updateMany).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("销售机会已变化时提示刷新后重试", async () => {
    mocks.tx.salesLead.updateMany.mockResolvedValue({ count: 0 });

    await expect(recordSalesLeadActivity(input())).rejects.toThrow(
      "销售机会已被其他人更新，请刷新后重试",
    );
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });
});
