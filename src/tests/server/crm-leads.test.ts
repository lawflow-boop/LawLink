// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSalesLeadSchema,
  salesLeadListQuerySchema,
} from "@/server/crm/schemas";

const mocks = vi.hoisted(() => {
  const tx = {
    salesLead: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    salesLeadOwnershipEvent: {
      create: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  };
  const prisma = {
    client: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    salesLead: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return {
    tx,
    prisma,
    requireCrmSession: vi.fn(),
    ensureClientSource: vi.fn(),
    resolveRoleUser: vi.fn(),
    revalidatePath: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));
vi.mock("@/server/crm/sources", () => ({
  ensureClientSource: mocks.ensureClientSource,
}));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: mocks.resolveRoleUser,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { ActionError } from "@/lib/action-error";
import {
  createSalesLead,
  listSalesLeads,
} from "@/server/crm/leads";

const CLIENT_ID = "cmcrmlead0000000000000001";
const USER_ID = "cmcrmuser0000000000000001";

function session(scope: "OWN" | "ALL" = "OWN") {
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

describe("SalesLead 输入校验", () => {
  it("新销售机会必须有客户和标题", () => {
    expect(
      createSalesLeadSchema.safeParse({
        clientId: "cmcrmlead0000000000000001",
        title: "劳动争议咨询",
        sourceName: "老客户介绍",
        stage: "NEW",
      }).success,
    ).toBe(true);
  });

  it("标题不能为空", () => {
    expect(
      createSalesLeadSchema.safeParse({
        clientId: "cmcrmlead0000000000000001",
        title: "  ",
      }).success,
    ).toBe(false);
  });

  it("列表分页有上限", () => {
    expect(
      salesLeadListQuerySchema.safeParse({ page: 1, pageSize: 101 }).success,
    ).toBe(false);
  });
});

describe("SalesLead 服务端行为", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCrmSession.mockResolvedValue(session());
    mocks.prisma.client.findFirst.mockResolvedValue({ id: CLIENT_ID });
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.tx.salesLead.findFirst.mockResolvedValue(null);
    mocks.tx.salesLead.create.mockResolvedValue({
      id: "lead-1",
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
    mocks.tx.auditLog.create.mockResolvedValue({});
    mocks.ensureClientSource.mockResolvedValue({ id: "source-1" });
  });

  it("本人范围创建时忽略伪造负责人并记录归属审计", async () => {
    const result = await createSalesLead({
      clientId: CLIENT_ID,
      title: "劳动争议咨询",
      summary: "首次沟通",
      sourceName: "老客户介绍",
      ownerId: "cmcrmuser0000000000000002",
      stage: "NEW",
      intentLevel: "A",
      nextFollowUpAt: "2026-12-10T09:00:00+08:00",
    });

    expect(result).toEqual({ ok: true, id: "lead-1" });
    expect(mocks.ensureClientSource).toHaveBeenCalledWith(
      "老客户介绍",
      USER_ID,
    );
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clientId: CLIENT_ID,
          title: "劳动争议咨询",
          summary: "首次沟通",
          contactName: null,
          contactPhone: null,
          sourceId: "source-1",
          ownerId: USER_ID,
          createdById: USER_ID,
          stage: "NEW",
          intentLevel: "A",
          nextFollowUpAt: new Date("2026-12-10T09:00:00+08:00"),
          poolStatus: "OWNED",
        }),
      }),
    );
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "ASSIGN",
        toOwnerId: USER_ID,
        actorId: USER_ID,
      }),
    });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "CRM_SALES_LEAD_CREATE",
        targetId: "lead-1",
        detail: {
          clientId: CLIENT_ID,
          ownerId: USER_ID,
          sourceId: "source-1",
        },
      }),
    });
    expect(
      JSON.stringify(mocks.tx.auditLog.create.mock.calls),
    ).not.toContain("劳动争议咨询");
  });

  it("同一客户已有未关闭机会时拒绝重复创建", async () => {
    mocks.tx.salesLead.findFirst.mockResolvedValue({ id: "existing" });

    await expect(
      createSalesLead({
        clientId: CLIENT_ID,
        title: "再次咨询",
        stage: "NEW",
      }),
    ).rejects.toThrow(ActionError);
    await expect(
      createSalesLead({
        clientId: CLIENT_ID,
        title: "再次咨询",
        stage: "NEW",
      }),
    ).rejects.toThrow("该客户已有进行中的销售机会");
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("OWN 范围请求全所列表时仍只查询本人", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([]);
    mocks.prisma.salesLead.count.mockResolvedValue(0);

    await listSalesLeads({ scope: "all", page: 1, pageSize: 30 });

    const query = mocks.prisma.salesLead.findMany.mock.calls[0][0];
    expect(query.where.AND).toEqual(
      expect.arrayContaining([{ ownerId: USER_ID }]),
    );
    expect(mocks.prisma.salesLead.count).toHaveBeenCalledWith({
      where: query.where,
    });
  });
});
