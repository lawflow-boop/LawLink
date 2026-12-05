// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  completeFollowUpSchema,
  createFollowUpSchema,
} from "@/server/crm/schemas";

const mocks = vi.hoisted(() => {
  const tx = {
    user: {
      findUnique: vi.fn(),
    },
    salesLead: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    clientFollowUp: {
      create: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      aggregate: vi.fn(),
    },
    notification: {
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
    revalidatePath: vi.fn(),
    resolveRoleUser: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: mocks.resolveRoleUser,
}));

import {
  completeSalesFollowUp,
  createSalesFollowUp,
} from "@/server/crm/follow-ups";

const LEAD_ID = "cmcrmlead0000000000000001";
const FOLLOW_UP_ID = "cmcrmfollowup000000000001";
const USER_ID = "cmcrmuser0000000000000001";
const OTHER_USER_ID = "cmcrmuser0000000000000002";
const DUE_AT = new Date("2026-12-05T02:00:00.000Z");
const EARLIER_DUE_AT = new Date("2026-12-04T02:00:00.000Z");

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
    ownerId: USER_ID,
    ...overrides,
  };
}

function createInput(overrides: Record<string, unknown> = {}) {
  return {
    salesLeadId: LEAD_ID,
    type: "CALL",
    title: "确认是否到所",
    dueAt: DUE_AT,
    ...overrides,
  };
}

describe("销售跟进任务输入", () => {
  it("跟进必须有截止时间和标题", () => {
    expect(
      createFollowUpSchema.safeParse({
        salesLeadId: LEAD_ID,
        type: "CALL",
        title: "确认是否到所",
        dueAt: new Date().toISOString(),
      }).success,
    ).toBe(true);
    expect(
      createFollowUpSchema.safeParse({
        salesLeadId: LEAD_ID,
        type: "CALL",
        title: "   ",
        dueAt: new Date().toISOString(),
      }).success,
    ).toBe(false);
  });

  it("拒绝无效日期", () => {
    expect(
      createFollowUpSchema.safeParse({
        salesLeadId: LEAD_ID,
        type: "CALL",
        title: "确认是否到所",
        dueAt: "not-a-date",
      }).success,
    ).toBe(false);
  });

  it("完成任务必须有非空结果", () => {
    expect(
      completeFollowUpSchema.safeParse({
        followUpId: FOLLOW_UP_ID,
        result: "客户确认周五到所",
      }).success,
    ).toBe(true);
    expect(
      completeFollowUpSchema.safeParse({
        followUpId: FOLLOW_UP_ID,
        result: "   ",
      }).success,
    ).toBe(false);
  });
});

describe("销售跟进任务服务端行为", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCrmSession.mockResolvedValue(session());
    mocks.resolveRoleUser.mockResolvedValue({
      role: "CLIENT_ADVISOR",
      enabled: true,
      rolePermissions: [],
    });
    mocks.tx.user.findUnique.mockResolvedValue({
      active: true,
      role: "CLIENT_ADVISOR",
    });
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.tx.salesLead.findFirst.mockResolvedValue(lead());
    mocks.tx.salesLead.update.mockResolvedValue({});
    mocks.tx.clientFollowUp.create.mockResolvedValue({ id: FOLLOW_UP_ID });
    mocks.tx.clientFollowUp.findFirst.mockResolvedValue({
      id: FOLLOW_UP_ID,
      salesLeadId: LEAD_ID,
      status: "PENDING",
      salesLead: { ownerId: USER_ID },
    });
    mocks.tx.clientFollowUp.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.clientFollowUp.aggregate.mockResolvedValue({
      _min: { dueAt: EARLIER_DUE_AT },
    });
    mocks.tx.notification.create.mockResolvedValue({});
    mocks.tx.auditLog.create.mockResolvedValue({});
  });

  it("OWN 顾问不能给其他负责人的销售机会创建任务", async () => {
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: OTHER_USER_ID }),
    );

    await expect(createSalesFollowUp(createInput())).rejects.toThrow(
      "无权操作该销售机会",
    );
    expect(mocks.tx.clientFollowUp.create).not.toHaveBeenCalled();
  });

  it("创建任务后同步最早待办并通知其他接收人", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: USER_ID,
          role: "CUSTOM",
          rolePermissions: [
            { permissionKey: "crm.read", scope: "ALL" },
            { permissionKey: "crm.write", scope: "ALL" },
          ],
          managerAuthorized: false,
        },
      },
      scope: "ALL" as const,
    });
    mocks.tx.salesLead.findFirst.mockResolvedValue(
      lead({ ownerId: OTHER_USER_ID }),
    );

    await expect(
      createSalesFollowUp(
        createInput({
          assigneeId: OTHER_USER_ID,
          priority: 2,
        }),
      ),
    ).resolves.toEqual({ ok: true, id: FOLLOW_UP_ID });

    expect(mocks.tx.clientFollowUp.create).toHaveBeenCalledWith({
      data: {
        salesLeadId: LEAD_ID,
        assigneeId: OTHER_USER_ID,
        type: "CALL",
        title: "确认是否到所",
        dueAt: DUE_AT,
        priority: 2,
        createdById: USER_ID,
      },
      select: { id: true },
    });
    expect(mocks.tx.clientFollowUp.aggregate).toHaveBeenCalledWith({
      where: { salesLeadId: LEAD_ID, status: "PENDING" },
      _min: { dueAt: true },
    });
    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: { nextFollowUpAt: EARLIER_DUE_AT },
    });
    expect(mocks.tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: OTHER_USER_ID,
        type: "SYSTEM",
        priority: "HIGH",
        href: `/crm/leads/${LEAD_ID}`,
        refType: "ClientFollowUp",
        refId: FOLLOW_UP_ID,
      }),
    });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "CRM_FOLLOW_UP_CREATE",
        targetId: LEAD_ID,
      }),
    });
  });

  it("不能将跟进任务指派给无权处理该销售机会的账号", async () => {
    await expect(
      createSalesFollowUp(createInput({ assigneeId: OTHER_USER_ID })),
    ).rejects.toThrow("跟进接收人无权查看该销售机会");
    expect(mocks.tx.clientFollowUp.create).not.toHaveBeenCalled();
    expect(mocks.tx.notification.create).not.toHaveBeenCalled();
  });

  it("自己承担任务时不重复通知自己", async () => {
    await createSalesFollowUp(createInput({ assigneeId: USER_ID }));

    expect(mocks.tx.notification.create).not.toHaveBeenCalled();
  });

  it("不能把跟进任务指派给没有 CRM 写权限的账号", async () => {
    mocks.resolveRoleUser.mockResolvedValue({
      role: "ASSISTANT",
      enabled: true,
      rolePermissions: [],
    });
    mocks.tx.user.findUnique.mockResolvedValue({
      active: true,
      role: "ASSISTANT",
    });

    await expect(
      createSalesFollowUp(createInput({ assigneeId: OTHER_USER_ID })),
    ).rejects.toThrow("目标账号无客户经营权限");
    expect(mocks.tx.clientFollowUp.create).not.toHaveBeenCalled();
  });

  it("完成任务后重算最早待办并写审计", async () => {
    mocks.tx.clientFollowUp.aggregate.mockResolvedValue({
      _min: { dueAt: null },
    });

    await expect(
      completeSalesFollowUp({
        followUpId: FOLLOW_UP_ID,
        result: "客户确认周五到所",
      }),
    ).resolves.toEqual({
      ok: true,
      id: FOLLOW_UP_ID,
      nextFollowUpAt: null,
    });

    expect(mocks.tx.clientFollowUp.updateMany).toHaveBeenCalledWith({
      where: { id: FOLLOW_UP_ID, status: "PENDING" },
      data: {
        status: "DONE",
        completedAt: expect.any(Date),
        result: "客户确认周五到所",
      },
    });
    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: { nextFollowUpAt: null },
    });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "CRM_FOLLOW_UP_COMPLETE",
        targetId: LEAD_ID,
      }),
    });
  });

  it("完成任务时必须重新校验销售机会负责人", async () => {
    mocks.tx.clientFollowUp.findFirst.mockResolvedValue({
      id: FOLLOW_UP_ID,
      salesLeadId: LEAD_ID,
      status: "PENDING",
      salesLead: { ownerId: OTHER_USER_ID },
    });

    await expect(
      completeSalesFollowUp({
        followUpId: FOLLOW_UP_ID,
        result: "已完成",
      }),
    ).rejects.toThrow("无权操作该销售机会");
    expect(mocks.tx.clientFollowUp.updateMany).not.toHaveBeenCalled();
  });

  it("并发完成同一任务时提示刷新", async () => {
    mocks.tx.clientFollowUp.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      completeSalesFollowUp({
        followUpId: FOLLOW_UP_ID,
        result: "已完成",
      }),
    ).rejects.toThrow("跟进任务已被其他人处理，请刷新后重试");
    expect(mocks.tx.auditLog.create).not.toHaveBeenCalled();
  });
});
