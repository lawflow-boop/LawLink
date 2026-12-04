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

function customCrmSession(readScope: "OWN" | "ALL", writeScope: "OWN" | "ALL") {
  return {
    session: {
      user: {
        id: USER_ID,
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "crm.read", scope: readScope },
          { permissionKey: "crm.write", scope: writeScope },
        ],
        managerAuthorized: false,
      },
    },
    scope: readScope,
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

  it("公海列表序列化结果不包含联系人、客户电话或未来新增标量", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      {
        id: "lead-pool",
        title: "公海咨询",
        contactName: "敏感联系人",
        contactPhone: "13900000000",
        ownerId: null,
        stage: "NEW",
        intentLevel: "A",
        nextFollowUpAt: new Date("2026-12-10T01:00:00.000Z"),
        lastEffectiveFollowUpAt: null,
        poolStatus: "POOL",
        client: {
          id: CLIENT_ID,
          name: "某企业",
          type: "COMPANY",
          phone: "13800000000",
        },
        source: { name: "老客户介绍" },
        futureSensitiveScalar: "不得泄露",
        owner: { id: USER_ID, name: "负责人" },
        _count: { activities: 2, followUps: 1 },
      },
    ]);
    mocks.prisma.salesLead.count.mockResolvedValue(1);

    const result = await listSalesLeads({ scope: "pool" });
    const [item] = result.items;

    expect(Object.keys(item).sort()).toEqual(
      [
        "id",
        "title",
        "ownerId",
        "stage",
        "intentLevel",
        "nextFollowUpAt",
        "lastEffectiveFollowUpAt",
        "poolStatus",
        "client",
        "source",
      ].sort(),
    );
    expect(Object.keys(item.client).sort()).toEqual([
      "id",
      "name",
      "type",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /敏感联系人|13900000000|13800000000|futureSensitiveScalar|不得泄露/,
    );
  });

  it("本人已领取列表返回现有 UI 字段和联系人快照", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      {
        id: "lead-owned",
        title: "本人咨询",
        contactName: "敏感联系人",
        contactPhone: "13900000000",
        ownerId: USER_ID,
        stage: "CONTACTED",
        intentLevel: "B",
        nextFollowUpAt: new Date("2026-12-11T01:00:00.000Z"),
        lastEffectiveFollowUpAt: new Date("2026-12-09T01:00:00.000Z"),
        poolStatus: "OWNED",
        client: {
          id: CLIENT_ID,
          name: "某企业",
          type: "COMPANY",
          phone: "13800000000",
        },
        source: { name: "老客户介绍" },
        futureSensitiveScalar: "不得泄露",
      },
    ]);
    mocks.prisma.salesLead.count.mockResolvedValue(1);

    const result = await listSalesLeads({ scope: "mine" });
    const [item] = result.items;

    expect(item).toMatchObject({
      id: "lead-owned",
      title: "本人咨询",
      ownerId: USER_ID,
      stage: "CONTACTED",
      poolStatus: "OWNED",
      contactName: "敏感联系人",
      contactPhone: "13900000000",
      client: {
        id: CLIENT_ID,
        name: "某企业",
        type: "COMPANY",
        phone: "13800000000",
      },
      source: { name: "老客户介绍" },
    });
    expect(item).not.toHaveProperty("futureSensitiveScalar");
  });

  it("all 范围中的未领取公海 Lead 仍移除客户电话", async () => {
    mocks.requireCrmSession.mockResolvedValue(session("ALL"));
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      {
        id: "lead-owned",
        title: "本人咨询",
        contactName: "敏感联系人",
        contactPhone: "13900000000",
        ownerId: USER_ID,
        stage: "NEW",
        intentLevel: null,
        nextFollowUpAt: null,
        lastEffectiveFollowUpAt: null,
        poolStatus: "OWNED",
        client: {
          id: CLIENT_ID,
          name: "某企业",
          type: "COMPANY",
          phone: "13800000000",
        },
        source: null,
      },
      {
        id: "lead-pool",
        title: "公海咨询",
        contactName: "公海联系人",
        contactPhone: "13700000000",
        ownerId: null,
        stage: "NEW",
        intentLevel: null,
        nextFollowUpAt: null,
        lastEffectiveFollowUpAt: null,
        poolStatus: "POOL",
        client: {
          id: "cmcrmlead0000000000000002",
          name: "公海企业",
          type: "COMPANY",
          phone: "13600000000",
        },
        source: null,
      },
    ]);
    mocks.prisma.salesLead.count.mockResolvedValue(2);

    const result = await listSalesLeads({ scope: "all" });

    expect(result.items[0].client).toHaveProperty(
      "phone",
      "13800000000",
    );
    expect(result.items[0]).toMatchObject({
      contactName: "敏感联系人",
      contactPhone: "13900000000",
    });
    expect(result.items[1].client).not.toHaveProperty("phone");
    expect(result.items[1]).not.toHaveProperty("contactName");
    expect(result.items[1]).not.toHaveProperty("contactPhone");
    expect(JSON.stringify(result.items[1])).not.toMatch(
      /公海联系人|13700000000|13600000000/,
    );
  });

  it("read=ALL/write=OWN 时他人已领取 Lead 的联系信息全部隐藏", async () => {
    mocks.requireCrmSession.mockResolvedValue(session("ALL"));
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      {
        id: "lead-other",
        title: "他人咨询",
        contactName: "他人联系人",
        contactPhone: "13900000000",
        ownerId: "cmcrmuser0000000000000002",
        stage: "NEW",
        intentLevel: null,
        nextFollowUpAt: null,
        lastEffectiveFollowUpAt: null,
        poolStatus: "OWNED",
        client: {
          id: CLIENT_ID,
          name: "某企业",
          type: "COMPANY",
          phone: "13800000000",
        },
        source: null,
      },
    ]);
    mocks.prisma.salesLead.count.mockResolvedValue(1);

    const result = await listSalesLeads({ scope: "all" });
    const [item] = result.items;

    expect(item).not.toHaveProperty("contactName");
    expect(item).not.toHaveProperty("contactPhone");
    expect(item.client).not.toHaveProperty("phone");
    expect(JSON.stringify(item)).not.toMatch(
      /他人联系人|13900000000|13800000000/,
    );
  });

  it("write=ALL 时他人已领取 Lead 返回联系人快照和客户电话", async () => {
    mocks.requireCrmSession.mockResolvedValue(
      customCrmSession("ALL", "ALL"),
    );
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      {
        id: "lead-other",
        title: "他人咨询",
        contactName: "他人联系人",
        contactPhone: "13900000000",
        ownerId: "cmcrmuser0000000000000002",
        stage: "NEW",
        intentLevel: null,
        nextFollowUpAt: null,
        lastEffectiveFollowUpAt: null,
        poolStatus: "OWNED",
        client: {
          id: CLIENT_ID,
          name: "某企业",
          type: "COMPANY",
          phone: "13800000000",
        },
        source: null,
      },
    ]);
    mocks.prisma.salesLead.count.mockResolvedValue(1);

    const result = await listSalesLeads({ scope: "all" });

    expect(result.items[0]).toMatchObject({
      contactName: "他人联系人",
      contactPhone: "13900000000",
      client: {
        phone: "13800000000",
      },
    });
  });

  it("pool 搜索 WHERE 完全不包含 phone 或 contactPhone predicate", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([]);
    mocks.prisma.salesLead.count.mockResolvedValue(0);

    await listSalesLeads({
      scope: "pool",
      search: "13800000000",
    });

    const query = mocks.prisma.salesLead.findMany.mock.calls[0][0];
    const where = JSON.stringify(query.where);
    expect(where).not.toContain('"phone"');
    expect(where).not.toContain('"contactPhone"');
    expect(where).toContain('"title"');
    expect(where).toContain('"name"');
  });

  it("all 混合范围的 phone predicate 受已领取和本人可见性双重守卫", async () => {
    mocks.requireCrmSession.mockResolvedValue(session("ALL"));
    mocks.prisma.salesLead.findMany.mockResolvedValue([]);
    mocks.prisma.salesLead.count.mockResolvedValue(0);

    await listSalesLeads({
      scope: "all",
      search: "13800000000",
    });

    const query = mocks.prisma.salesLead.findMany.mock.calls[0][0];
    const where = JSON.stringify(query.where);
    expect(where).toContain('"poolStatus":{"not":"POOL"}');
    expect(where).toContain(`"ownerId":"${USER_ID}"`);
    expect(where).toContain('"phone":{"contains":"13800000000"');
    expect(where).toContain(
      '"contactPhone":{"contains":"13800000000"',
    );
  });

  it("scope=all 且 crm.write=ALL 时 phone predicate 仅守卫已领取 Lead", async () => {
    mocks.requireCrmSession.mockResolvedValue(
      customCrmSession("ALL", "ALL"),
    );
    mocks.prisma.salesLead.findMany.mockResolvedValue([]);
    mocks.prisma.salesLead.count.mockResolvedValue(0);

    await listSalesLeads({
      scope: "all",
      search: "13800000000",
    });

    const query = mocks.prisma.salesLead.findMany.mock.calls[0][0];
    const where = JSON.stringify(query.where);
    expect(where).toContain('"poolStatus":{"not":"POOL"}');
    expect(where).toContain('"ownerId":{"not":null}');
    expect(where).not.toContain(`"ownerId":"${USER_ID}"`);
    expect(where).toContain('"phone":{"contains":"13800000000"');
    expect(where).toContain(
      '"contactPhone":{"contains":"13800000000"',
    );
  });

  it("本人已领取 Lead 可继续按 client.phone 和 contactPhone 搜索", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([]);
    mocks.prisma.salesLead.count.mockResolvedValue(0);

    await listSalesLeads({
      scope: "mine",
      search: "13800000000",
    });

    const query = mocks.prisma.salesLead.findMany.mock.calls[0][0];
    const where = JSON.stringify(query.where);
    expect(where).toContain('"poolStatus":{"not":"POOL"}');
    expect(where).toContain(`"ownerId":"${USER_ID}"`);
    expect(where).toContain('"phone":{"contains":"13800000000"');
    expect(where).toContain(
      '"contactPhone":{"contains":"13800000000"',
    );
  });
});
