// @vitest-environment node
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    enterpriseArchive: {
      findFirst: vi.fn(),
    },
    client: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    salesLead: {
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
    $transaction: vi.fn(),
  };

  return {
    tx,
    prisma,
    requireCrmSession: vi.fn(),
    requireEnterpriseSession: vi.fn(),
    generateClientCode: vi.fn(),
    decryptEnterpriseUscc: vi.fn(),
    sealIdNumber: vi.fn(),
    blindIdNumber: vi.fn(),
    ensureClientSource: vi.fn(),
    replayOrReserveOperation: vi.fn(),
    finishOperation: vi.fn(),
    auditTx: vi.fn(),
    revalidatePath: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));
vi.mock("@/server/enterprise/access", () => ({
  requireEnterpriseSession: mocks.requireEnterpriseSession,
}));
vi.mock("@/server/clients/code-generator", () => ({
  generateClientCode: mocks.generateClientCode,
}));
vi.mock("@/lib/enterprise/contact-crypto", () => ({
  decryptEnterpriseUscc: mocks.decryptEnterpriseUscc,
}));
vi.mock("@/lib/clients/id-number-crypto", () => ({
  sealIdNumber: mocks.sealIdNumber,
  blindIdNumber: mocks.blindIdNumber,
}));
vi.mock("@/server/crm/sources", () => ({
  ensureClientSource: mocks.ensureClientSource,
}));
vi.mock("@/server/crm/operation-receipt", () => ({
  replayOrReserveOperation: mocks.replayOrReserveOperation,
  finishOperation: mocks.finishOperation,
}));
vi.mock("@/server/audit", () => ({
  auditTx: mocks.auditTx,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { createSalesCustomerWithLead } from "@/server/crm/customer-entry/create";
import { ActionError } from "@/lib/action-error";

const ENTERPRISE_ID = "cmcrmarch0000000000000001";
const CLIENT_ID = "cmcrmclient0000000000000001";
const LEAD_ID = "cmcrmlead0000000000000001";
const USER_ID = "cmcrmuser0000000000000001";
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";
const USCC = "91110000MA0ABCDEFG";

function crmSession() {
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

function enterpriseRow() {
  return {
    id: ENTERPRISE_ID,
    name: "测试企业有限公司",
    unifiedSocialCreditCodeEncrypted: "encrypted-uscc",
    legalRepresentative: "李经理",
    registeredAddress: "深圳市南山区测试路 1 号",
    industry: "商务服务业",
    deletedAt: null,
  };
}

const enterpriseInput = {
  kind: "ENTERPRISE" as const,
  enterpriseArchiveId: ENTERPRISE_ID,
  contactName: "王经理",
  contactPhone: "13800000000",
  operationId: OPERATION_ID,
  lead: {
    title: "合同纠纷咨询",
    sourceName: "老客户介绍",
  },
};

function uniqueConstraintError(target: string) {
  return new Prisma.PrismaClientKnownRequestError("duplicate key", {
    code: "P2002",
    clientVersion: "5.22.0",
    meta: { target },
  });
}

describe("createSalesCustomerWithLead 企业客户", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireCrmSession.mockResolvedValue(crmSession());
    mocks.requireEnterpriseSession.mockResolvedValue({
      user: crmSession().session.user,
    });
    mocks.generateClientCode.mockResolvedValue("KH-2026-0001");
    mocks.decryptEnterpriseUscc.mockReturnValue(`  ${USCC.toLowerCase()}  `);
    mocks.blindIdNumber.mockReturnValue("client-uscc-blind");
    mocks.sealIdNumber.mockReturnValue({
      idNumber: "sealed-uscc",
      idNumberBlind: "client-uscc-blind",
    });
    mocks.ensureClientSource.mockResolvedValue({ id: "source-1" });
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: false,
      result: null,
    });
    mocks.finishOperation.mockResolvedValue(undefined);
    mocks.auditTx.mockResolvedValue(undefined);
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.tx.$queryRaw.mockResolvedValue([enterpriseRow()]);
    mocks.tx.client.findMany.mockResolvedValue([]);
    mocks.tx.client.create.mockResolvedValue({ id: CLIENT_ID });
    mocks.tx.salesLead.create.mockResolvedValue({
      id: LEAD_ID,
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
    mocks.tx.auditLog.create.mockResolvedValue({});
  });

  it("新企业创建客户、销售机会、归属事件和审计", async () => {
    const result = await createSalesCustomerWithLead(enterpriseInput);

    expect(result).toMatchObject({
      ok: true,
      createdClient: true,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(mocks.requireEnterpriseSession).toHaveBeenCalledWith(
      "enterprise.read",
    );
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);

    const lockSql = mocks.tx.$queryRaw.mock.calls[0][0];
    expect(lockSql.text).toContain(
      'SELECT "id", "name", "unifiedSocialCreditCodeEncrypted"',
    );
    expect(lockSql.text).toContain('FROM "EnterpriseArchive"');
    expect(lockSql.text).toContain('WHERE "id" = $1');
    expect(lockSql.text).toContain("FOR UPDATE");
    expect(lockSql.values).toEqual([ENTERPRISE_ID]);

    expect(mocks.decryptEnterpriseUscc).toHaveBeenCalledWith(
      "encrypted-uscc",
    );
    expect(mocks.blindIdNumber).toHaveBeenCalledWith(USCC);
    expect(mocks.sealIdNumber).toHaveBeenCalledWith(USCC);
    expect(mocks.tx.client.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { enterpriseArchiveId: ENTERPRISE_ID },
          { idType: "USCC", idNumberBlind: "client-uscc-blind" },
        ],
      },
      select: expect.objectContaining({
        id: true,
        deletedAt: true,
        salesLeads: expect.objectContaining({
          where: { closedAt: null },
        }),
      }),
    });
    expect(mocks.tx.client.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "测试企业有限公司",
          type: "COMPANY",
          idType: "USCC",
          idNumber: "sealed-uscc",
          idNumberBlind: "client-uscc-blind",
          enterpriseArchiveId: ENTERPRISE_ID,
          legalRep: "李经理",
          address: "深圳市南山区测试路 1 号",
          industry: "商务服务业",
          phone: "13800000000",
          cooperationStatus: "POTENTIAL",
          internalCode: "KH-2026-0001",
        }),
      }),
    );
    expect(mocks.ensureClientSource).toHaveBeenCalledWith(
      "老客户介绍",
      USER_ID,
      mocks.tx,
    );
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        title: "合同纠纷咨询",
        sourceId: "source-1",
        ownerId: USER_ID,
        createdById: USER_ID,
        stage: "NEW",
        poolStatus: "OWNED",
      }),
      select: { id: true, clientId: true },
    });
    expect(mocks.tx.salesLeadOwnershipEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        salesLeadId: LEAD_ID,
        action: "ASSIGN",
        toOwnerId: USER_ID,
        actorId: USER_ID,
      }),
    });

    const auditActions = mocks.auditTx.mock.calls.map(
      ([, audit]) => audit.action,
    );
    expect(auditActions).toEqual([
      "CRM_CUSTOMER_CREATE",
      "CRM_SALES_LEAD_CREATE",
    ]);
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "13800000000",
    );
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "合同纠纷咨询",
    );
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      {
        ok: true,
        createdClient: true,
        createdLead: true,
        clientId: CLIENT_ID,
        leadId: LEAD_ID,
      },
    );
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/crm",
      "/crm/leads",
      "/clients",
    ]);
  });

  it("已有可用客户只创建销售机会", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      { id: CLIENT_ID, deletedAt: null, salesLeads: [] },
    ]);

    const result = await createSalesCustomerWithLead(enterpriseInput);

    expect(result).toEqual({
      ok: true,
      createdClient: false,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        ownerId: USER_ID,
      }),
      select: { id: true, clientId: true },
    });
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_REUSE", "CRM_SALES_LEAD_CREATE"]);
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      {
        ok: true,
        createdClient: false,
        createdLead: true,
        clientId: CLIENT_ID,
        leadId: LEAD_ID,
      },
    );
  });

  it("已有本人机会直接返回已有机会", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        deletedAt: null,
        salesLeads: [
          {
            id: LEAD_ID,
            ownerId: USER_ID,
            closedAt: null,
          },
        ],
      },
    ]);

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: false,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLeadOwnershipEvent.create).not.toHaveBeenCalled();
    expect(mocks.ensureClientSource).not.toHaveBeenCalled();
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_REUSE"]);
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      {
        ok: true,
        createdClient: false,
        createdLead: false,
        clientId: CLIENT_ID,
        leadId: LEAD_ID,
      },
    );
  });

  it("已有他人机会拒绝且不泄露负责人", async () => {
    const otherOwnerId = "another-owner-sensitive-id";
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        deletedAt: null,
        salesLeads: [
          {
            id: "another-lead-sensitive-id",
            ownerId: otherOwnerId,
            closedAt: null,
          },
        ],
      },
    ]);

    const failure = createSalesCustomerWithLead(enterpriseInput).catch(
      (error) => error,
    );
    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = await failure;
    expect(error.message).toBe(
      "该客户已有其他销售正在跟进，请刷新后重试",
    );
    expect(error.message).not.toContain(otherOwnerId);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
    expect(mocks.auditTx).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("同一企业命中多个有效客户时要求管理员合并", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      { id: CLIENT_ID, deletedAt: null, salesLeads: [] },
      {
        id: "cmcrmclient0000000000000002",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("该企业存在多个有效客户档案，请联系管理员合并后重试");
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("仅有软删除客户时创建新的有效客户", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: "deleted-client",
        deletedAt: new Date("2026-01-01"),
        salesLeads: [],
      },
    ]);

    const result = await createSalesCustomerWithLead(enterpriseInput);

    expect(result).toMatchObject({
      ok: true,
      createdClient: true,
      createdLead: true,
      clientId: CLIENT_ID,
    });
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(1);
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_CREATE", "CRM_SALES_LEAD_CREATE"]);
  });

  it("重放 operationId 时返回既有结果且不重复创建", async () => {
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: true,
      result: {
        ok: true,
        createdClient: false,
        createdLead: false,
        clientId: CLIENT_ID,
        leadId: LEAD_ID,
      },
    });

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: false,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.replayOrReserveOperation).toHaveBeenCalledWith(mocks.tx, {
      operationId: OPERATION_ID,
      actorId: USER_ID,
      action: "CRM_CUSTOMER_CREATE",
      targetId: OPERATION_ID,
      payload: enterpriseInput,
    });
    expect(mocks.tx.$queryRaw).not.toHaveBeenCalled();
    expect(mocks.tx.client.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.auditTx).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/crm",
      "/crm/leads",
      "/clients",
    ]);
  });

  it("开放销售机会 P2002 后回读并返回本人机会", async () => {
    mocks.tx.client.findMany
      .mockResolvedValueOnce([
        { id: CLIENT_ID, deletedAt: null, salesLeads: [] },
      ])
      .mockResolvedValueOnce([
        {
          id: CLIENT_ID,
          deletedAt: null,
          salesLeads: [
            {
              id: LEAD_ID,
              ownerId: USER_ID,
              closedAt: null,
            },
          ],
        },
      ]);
    mocks.tx.salesLead.create.mockRejectedValueOnce(
      uniqueConstraintError("SalesLead_one_open_per_client"),
    );

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: false,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).toHaveBeenCalledTimes(1);
    expect(mocks.finishOperation).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/crm",
      "/crm/leads",
      "/clients",
    ]);
  });

  it("Client USCC P2002 后回读客户并继续创建销售机会", async () => {
    mocks.tx.client.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: CLIENT_ID, deletedAt: null, salesLeads: [] },
      ]);
    mocks.tx.client.create.mockRejectedValueOnce(
      uniqueConstraintError("Client_idType_idNumberBlind_active_key"),
    );

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(1);
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        ownerId: USER_ID,
      }),
      select: { id: true, clientId: true },
    });
    expect(mocks.finishOperation).toHaveBeenCalledWith(
      mocks.tx,
      USER_ID,
      OPERATION_ID,
      {
        ok: true,
        createdClient: false,
        createdLead: true,
        clientId: CLIENT_ID,
        leadId: LEAD_ID,
      },
    );
  });

  it("SalesLead 创建失败时事务不留下新客户", async () => {
    const committedClients: unknown[] = [];
    mocks.prisma.$transaction.mockImplementation(async (callback) => {
      const stagedClients: unknown[] = [];
      mocks.tx.client.create.mockImplementationOnce(async ({ data }) => {
        const staged = { id: CLIENT_ID, ...data };
        stagedClients.push(staged);
        return staged;
      });
      const result = await callback(mocks.tx);
      committedClients.push(...stagedClients);
      return result;
    });
    mocks.tx.salesLead.create.mockRejectedValueOnce(
      new Error("lead write failed"),
    );

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("lead write failed");
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(1);
    expect(committedClients).toEqual([]);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.finishOperation).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("CRM 无权时在解析输入和打开事务前 fail-closed", async () => {
    mocks.requireCrmSession.mockRejectedValue(
      new ActionError("无权新增客户"),
    );

    await expect(
      createSalesCustomerWithLead({
        ...enterpriseInput,
        operationId: "not-a-uuid",
      }),
    ).rejects.toThrow("无权新增客户");
    expect(mocks.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(mocks.requireEnterpriseSession).not.toHaveBeenCalled();
    expect(mocks.generateClientCode).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("输入校验失败时在读取企业权限和事务前停止", async () => {
    await expect(
      createSalesCustomerWithLead({
        ...enterpriseInput,
        operationId: "not-a-uuid",
      }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(mocks.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(mocks.requireEnterpriseSession).not.toHaveBeenCalled();
    expect(mocks.generateClientCode).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("企业读取无权时在生成客户编号和事务前停止", async () => {
    mocks.requireEnterpriseSession.mockRejectedValue(
      new ActionError("无权查看企业档案"),
    );

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("无权查看企业档案");
    expect(mocks.requireEnterpriseSession).toHaveBeenCalledWith(
      "enterprise.read",
    );
    expect(mocks.generateClientCode).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["不存在", []],
    [
      "已删除",
      [{ ...enterpriseRow(), deletedAt: new Date("2026-01-01") }],
    ],
  ])("企业档案%s时拒绝且不创建客户", async (_label, rows) => {
    mocks.tx.$queryRaw.mockResolvedValue(rows);

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("企业档案不存在或已删除，请重新检索");
    expect(mocks.tx.client.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("客户编号在事务前只生成一次且 operation receipt 优先预留", async () => {
    await createSalesCustomerWithLead(enterpriseInput);

    const transactionOrder =
      mocks.prisma.$transaction.mock.invocationCallOrder[0];
    expect(
      mocks.generateClientCode.mock.invocationCallOrder[0],
    ).toBeLessThan(transactionOrder);
    expect(
      mocks.replayOrReserveOperation.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.tx.$queryRaw.mock.invocationCallOrder[0]);
  });

  it("重放结果损坏时拒绝返回不可信数据", async () => {
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: true,
      result: {
        ok: true,
        createdClient: false,
        createdLead: false,
        clientId: CLIENT_ID,
      },
    });

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("操作结果异常，请刷新后重试");
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
