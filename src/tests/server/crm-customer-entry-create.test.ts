// @vitest-environment node
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod/v3";
import { actionErrorMessage } from "@/lib/action-error";

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    client: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    salesLead: {
      create: vi.fn(),
      update: vi.fn(),
    },
    salesLeadOwnershipEvent: {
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
    generateClientCodeWithClient: vi.fn(),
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
  generateClientCodeWithClient: mocks.generateClientCodeWithClient,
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
const SECOND_OPERATION_ID = "22222222-2222-4222-8222-222222222222";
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

const INDIVIDUAL_NAME = "张三";
const INDIVIDUAL_PHONE = "13800000000";

const individualInput = {
  kind: "INDIVIDUAL" as const,
  name: `  ${INDIVIDUAL_NAME}  `,
  phone: "138-0000-0000",
  address: "深圳市南山区测试路 2 号",
  gender: "FEMALE" as const,
  notes: "希望尽快联系",
  operationId: OPERATION_ID,
  lead: {
    title: "劳动争议咨询",
    summary: "咨询解除劳动合同",
    sourceName: "朋友介绍",
  },
};

function individualClientRow(
  overrides: Record<string, unknown> = {},
) {
  return {
    id: CLIENT_ID,
    name: INDIVIDUAL_NAME,
    phone: INDIVIDUAL_PHONE,
    type: "INDIVIDUAL",
    deletedAt: null,
    salesLeads: [],
    ...overrides,
  };
}

type UniqueConstraintMeta = {
  target?: string | string[];
  constraint?: string;
  modelName?: string;
};

function uniqueConstraintError(meta: string | UniqueConstraintMeta) {
  return new Prisma.PrismaClientKnownRequestError("duplicate key", {
    code: "P2002",
    clientVersion: "5.22.0",
    meta: typeof meta === "string" ? { target: meta } : meta,
  });
}

type MemoryState = {
  clients: Array<Record<string, unknown>>;
  salesLeads: Array<Record<string, unknown>>;
  ownershipEvents: Array<Record<string, unknown>>;
  audits: Array<Record<string, unknown>>;
  operations: Array<Record<string, unknown>>;
  sources: Array<Record<string, unknown>>;
};

type MemoryWrite = {
  scope: "TX" | "GLOBAL";
  entity: string;
  action: string;
  transactionId?: string;
  data: unknown;
};

function emptyMemoryState(): MemoryState {
  return {
    clients: [],
    salesLeads: [],
    ownershipEvents: [],
    audits: [],
    operations: [],
    sources: [],
  };
}

function installTransactionBoundaryHarness(options?: {
  failSalesLeadCreate?: boolean;
}) {
  const committed = emptyMemoryState();
  const txWrites: MemoryWrite[] = [];
  const globalWrites: MemoryWrite[] = [];
  let transactionSequence = 0;
  let activeTransaction:
    | {
        id: string;
        staged: MemoryState;
        tx: Record<string, unknown>;
      }
    | undefined;

  function recordTxWrite(entity: string, action: string, data: unknown) {
    if (!activeTransaction) {
      throw new Error("事务写入缺少活动 transaction context");
    }
    txWrites.push({
      scope: "TX",
      entity,
      action,
      transactionId: activeTransaction.id,
      data,
    });
  }

  function rejectGlobalWrite(entity: string, action: string) {
    return vi.fn(async (data: unknown) => {
      globalWrites.push({
        scope: "GLOBAL",
        entity,
        action,
        data,
      });
      throw new Error(`检测到绕过事务的全局写入：${entity}.${action}`);
    });
  }

  Object.assign(mocks.prisma, {
    client: {
      create: rejectGlobalWrite("Client", "create"),
    },
    salesLead: {
      create: rejectGlobalWrite("SalesLead", "create"),
    },
    salesLeadOwnershipEvent: {
      create: rejectGlobalWrite("SalesLeadOwnershipEvent", "create"),
    },
    auditLog: {
      create: rejectGlobalWrite("AuditLog", "create"),
    },
    crmOperationReceipt: {
      create: rejectGlobalWrite("CrmOperationReceipt", "create"),
      update: rejectGlobalWrite("CrmOperationReceipt", "update"),
    },
    clientSource: {
      upsert: rejectGlobalWrite("ClientSource", "upsert"),
    },
  });

  mocks.replayOrReserveOperation.mockImplementation(async (tx, input) => {
    await tx.crmOperationReceipt.create({
      data: {
        ...input,
        status: "RUNNING",
      },
    });
    return { replay: false, result: null };
  });
  mocks.ensureClientSource.mockImplementation(async (name, userId, tx) => {
    const source = {
      id: "source-1",
      name,
      createdById: userId,
    };
    await tx.clientSource.upsert({
      where: { normalizedName: name },
      create: source,
      update: { active: true },
    });
    return source;
  });
  mocks.auditTx.mockImplementation(async (tx, params) => {
    await tx.auditLog.create({ data: params });
  });
  mocks.finishOperation.mockImplementation(
    async (tx, actorId, operationId, result) => {
      await tx.crmOperationReceipt.update({
        where: {
          actorId_operationId: { actorId, operationId },
        },
        data: {
          status: "SUCCESS",
          resultJson: result,
        },
      });
    },
  );

  mocks.prisma.$transaction.mockImplementation(async (callback) => {
    transactionSequence += 1;
    const staged = emptyMemoryState();
    const txId = `tx-${transactionSequence}`;
    const tx: Record<string, unknown> = {
      $queryRaw: mocks.tx.$queryRaw,
      client: {
        findMany: mocks.tx.client.findMany,
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          recordTxWrite("Client", "create", data);
          const client = { id: CLIENT_ID, ...data };
          staged.clients.push(client);
          return client;
        }),
      },
      salesLead: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          recordTxWrite("SalesLead", "create", data);
          if (options?.failSalesLeadCreate) {
            throw new Error("SalesLead write failed");
          }
          const lead = { id: LEAD_ID, ...data };
          staged.salesLeads.push(lead);
          return lead;
        }),
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: Record<string, unknown>;
          }) => {
            recordTxWrite("SalesLead", "update", { where, data });
            const lead = committed.salesLeads.find(
              (row) => row.id === where.id,
            );
            if (!lead) {
              throw new Error("SalesLead 不存在");
            }
            Object.assign(lead, data);
            return lead;
          },
        ),
      },
      salesLeadOwnershipEvent: {
        create: vi.fn(
          async ({ data }: { data: Record<string, unknown> }) => {
            recordTxWrite("SalesLeadOwnershipEvent", "create", data);
            staged.ownershipEvents.push(data);
            return data;
          },
        ),
      },
      auditLog: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          recordTxWrite("AuditLog", "create", data);
          staged.audits.push(data);
          return data;
        }),
      },
      crmOperationReceipt: {
        create: vi.fn(
          async ({ data }: { data: Record<string, unknown> }) => {
            recordTxWrite("CrmOperationReceipt", "create", data);
            const receipt = { id: "receipt-1", ...data };
            staged.operations.push(receipt);
            return receipt;
          },
        ),
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: {
              actorId_operationId: {
                actorId: string;
                operationId: string;
              };
            };
            data: Record<string, unknown>;
          }) => {
            recordTxWrite("CrmOperationReceipt", "update", data);
            const receipt = staged.operations.find(
              (row) =>
                row.actorId === where.actorId_operationId.actorId &&
                row.operationId === where.actorId_operationId.operationId,
            );
            if (!receipt) {
              throw new Error("operation receipt 不存在");
            }
            Object.assign(receipt, data);
            return receipt;
          },
        ),
      },
      clientSource: {
        upsert: vi.fn(
          async ({
            create,
          }: {
            where: { normalizedName: string };
            create: Record<string, unknown>;
            update: Record<string, unknown>;
          }) => {
            recordTxWrite("ClientSource", "upsert", create);
            staged.sources.push(create);
            return create;
          },
        ),
      },
    };

    activeTransaction = { id: txId, staged, tx };
    try {
      const result = await callback(tx);
      committed.clients.push(...staged.clients);
      committed.salesLeads.push(...staged.salesLeads);
      committed.ownershipEvents.push(...staged.ownershipEvents);
      committed.audits.push(...staged.audits);
      committed.operations.push(...staged.operations);
      committed.sources.push(...staged.sources);
      return result;
    } finally {
      activeTransaction = undefined;
    }
  });

  return { committed, txWrites, globalWrites };
}

function installTransactionAwareCodeGenerator(initial = 0) {
  let persistedCounter = initial;
  let activeCounter: number | null = null;

  mocks.prisma.$transaction.mockImplementation(
    async (callback: (tx: typeof mocks.tx) => Promise<unknown>) => {
      if (activeCounter !== null) {
        throw new Error("检测到嵌套计数器事务");
      }
      activeCounter = persistedCounter;
      try {
        const result = await callback(mocks.tx);
        if (activeCounter === null) {
          throw new Error("活动事务计数器状态丢失");
        }
        persistedCounter = activeCounter;
        return result;
      } finally {
        activeCounter = null;
      }
    },
  );

  mocks.generateClientCodeWithClient.mockImplementation(async (tx) => {
    if (tx !== mocks.tx || activeCounter === null) {
      throw new Error("客户编号只能在活动事务内生成");
    }
    activeCounter += 1;
    return `KH-2026-${String(activeCounter).padStart(4, "0")}`;
  });

  return {
    getPersistedCounter: () => persistedCounter,
  };
}

describe("createSalesCustomerWithLead 企业客户", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireCrmSession.mockResolvedValue(crmSession());
    mocks.requireEnterpriseSession.mockResolvedValue({
      user: crmSession().session.user,
    });
    mocks.generateClientCode.mockResolvedValue("KH-2026-0001");
    mocks.generateClientCodeWithClient.mockResolvedValue(
      "KH-2026-0001",
    );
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
    mocks.tx.$queryRaw.mockImplementation(async (sql) => {
      if (sql.text.includes('FROM "SalesLead"')) {
        return [{ id: LEAD_ID, ownerId: USER_ID, closedAt: null }];
      }
      return [enterpriseRow()];
    });
    mocks.tx.client.findMany.mockResolvedValue([]);
    mocks.tx.client.create.mockResolvedValue({
      id: CLIENT_ID,
      name: "测试企业有限公司",
    });
    mocks.tx.salesLead.create.mockResolvedValue({
      id: LEAD_ID,
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLead.update.mockResolvedValue({
      id: LEAD_ID,
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
  });

  it("非法企业联系人电话在进入事务前返回中文 Zod 错误", async () => {
    const error = await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactPhone: "待确认",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZodError);
    expect(actionErrorMessage(error)).toBe(
      "联系人电话格式不正确",
    );
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("企业联系人电话使用 +86 输入时以归一化值持久化", async () => {
    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactPhone: " +86 139 0000 0000 ",
    });

    expect(mocks.tx.client.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        phone: "+8613900000000",
      }),
      select: { id: true },
    });
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactPhone: "+8613900000000",
      }),
      select: { id: true, clientId: true },
    });
  });

  it("企业联系人扩展号以规范格式持久化", async () => {
    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactPhone: "010 12345678 转123",
    });

    expect(mocks.tx.client.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        phone: "01012345678;ext=123",
      }),
      select: { id: true },
    });
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactPhone: "01012345678;ext=123",
      }),
      select: { id: true, clientId: true },
    });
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
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(1);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledWith(
      mocks.tx,
    );
    expect(mocks.generateClientCode).not.toHaveBeenCalled();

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
        select: { id: true },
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
        contactName: "王经理",
        contactPhone: "13800000000",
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
    const salesLeadAudit = mocks.auditTx.mock.calls.find(
      ([, audit]) => audit.action === "CRM_SALES_LEAD_CREATE",
    )?.[1];
    expect(salesLeadAudit).toEqual(
      expect.objectContaining({
        targetType: "SalesLead",
        targetId: LEAD_ID,
        detail: {
          clientId: CLIENT_ID,
          ownerId: USER_ID,
          sourceId: "source-1",
        },
      }),
    );
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "13800000000",
    );
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "合同纠纷咨询",
    );
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "王经理",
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
      {
        id: CLIENT_ID,
        name: "测试企业有限公司",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await createSalesCustomerWithLead(enterpriseInput);

    expect(result).toEqual({
      ok: true,
      createdClient: false,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        contactName: "王经理",
        contactPhone: "13800000000",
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

  it.each([
    ["REUSE", [{ id: CLIENT_ID, deletedAt: null, salesLeads: [] }], null],
    [
      "OWN_OPEN",
      [
        {
          id: CLIENT_ID,
          deletedAt: null,
          salesLeads: [
            { id: LEAD_ID, ownerId: USER_ID, closedAt: null },
          ],
        },
      ],
      null,
    ],
    [
      "OTHER_OPEN",
      [
        {
          id: CLIENT_ID,
          deletedAt: null,
          salesLeads: [
            {
              id: "other-lead",
              ownerId: "other-owner",
              closedAt: null,
            },
          ],
        },
      ],
      "该客户已有其他销售正在跟进，请刷新后重试",
    ],
    [
      "MULTIPLE_CLIENTS",
      [
        { id: CLIENT_ID, deletedAt: null, salesLeads: [] },
        {
          id: "cmcrmclient0000000000000002",
          deletedAt: null,
          salesLeads: [],
        },
      ],
      "该企业存在多个有效客户档案，请联系管理员合并后重试",
    ],
    [
      "INACTIVE",
      [
        {
          id: "deleted-client",
          deletedAt: new Date("2026-01-01"),
          salesLeads: [],
        },
      ],
      "该企业客户档案当前不可用，请联系管理员处理",
    ],
  ])(
    "企业 %s 路径不生成客户编号",
    async (_status, rows, expectedError) => {
      mocks.tx.client.findMany.mockResolvedValue(rows);

      const operation = createSalesCustomerWithLead(enterpriseInput);
      if (expectedError) {
        await expect(operation).rejects.toThrow(expectedError);
      } else {
        await expect(operation).resolves.toMatchObject({ ok: true });
      }

      expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
      expect(mocks.tx.client.create).not.toHaveBeenCalled();
    },
  );

  it("复用客户只填电话时 Lead 快照 contactName 为 null", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        name: "已有客户名称",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: undefined,
      contactPhone: " 13900000000 ",
    });

    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactName: null,
        contactPhone: "13900000000",
      }),
      select: { id: true, clientId: true },
    });
  });

  it("联系人与电话都为空时 Lead 快照写 null", async () => {
    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: undefined,
      contactPhone: undefined,
    });

    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactName: null,
        contactPhone: null,
      }),
      select: { id: true, clientId: true },
    });
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
  });

  it("已有本人机会直接返回已有机会", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        name: "测试企业有限公司",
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
    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: {
        contactName: "王经理",
        contactPhone: "13800000000",
      },
    });
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLeadOwnershipEvent.create).not.toHaveBeenCalled();
    expect(mocks.ensureClientSource).not.toHaveBeenCalled();
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_REUSE"]);
    expect(
      mocks.auditTx.mock.calls[0][1].detail,
    ).toEqual(
      expect.objectContaining({
        leadId: LEAD_ID,
        leadContactUpdated: true,
        contactUpdatedFields: ["contactName", "contactPhone"],
      }),
    );
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "王经理",
    );
    expect(JSON.stringify(mocks.auditTx.mock.calls)).not.toContain(
      "13800000000",
    );
    const leadLock = mocks.tx.$queryRaw.mock.calls.find(([sql]) =>
      sql.text.includes('FROM "SalesLead"'),
    )?.[0];
    expect(leadLock?.text).toContain('WHERE "id" = $1');
    expect(leadLock?.text).toContain("FOR UPDATE");
    expect(leadLock?.values).toEqual([LEAD_ID]);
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

  it("本人机会只更新本次非空联系人快照字段", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        name: "测试企业有限公司",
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

    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: undefined,
      contactPhone: " 13900000000 ",
    });

    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: {
        contactPhone: "13900000000",
      },
    });
    expect(
      mocks.auditTx.mock.calls[0][1].detail,
    ).toEqual(
      expect.objectContaining({
        leadId: LEAD_ID,
        leadContactUpdated: true,
        contactUpdatedFields: ["contactPhone"],
      }),
    );
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("不同 operation 的 OWN_OPEN 更新同一 Lead 时最后写入生效", async () => {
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
    const snapshot: {
      contactName?: string;
      contactPhone?: string;
    } = {};
    mocks.tx.salesLead.update.mockImplementation(
      async ({ data }: { data: typeof snapshot }) => {
        Object.assign(snapshot, data);
        return { id: LEAD_ID, clientId: CLIENT_ID };
      },
    );

    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: "第一次联系人",
      contactPhone: "13900000001",
    });
    await createSalesCustomerWithLead({
      ...enterpriseInput,
      operationId: SECOND_OPERATION_ID,
      contactName: "最后一次联系人",
      contactPhone: "13900000002",
    });

    expect(snapshot).toEqual({
      contactName: "最后一次联系人",
      contactPhone: "13900000002",
    });
    expect(mocks.tx.salesLead.update).toHaveBeenCalledTimes(2);
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("本人机会在等待 Lead 锁期间被转交时不更新联系人快照", async () => {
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
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([enterpriseRow()])
      .mockResolvedValueOnce([{ id: CLIENT_ID }])
      .mockResolvedValueOnce([
        {
          id: LEAD_ID,
          ownerId: "other-owner",
          closedAt: null,
        },
      ]);

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("该客户已有其他销售正在跟进，请刷新后重试");
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("无联系人字段时仍在锁后拒绝已转交的本人机会", async () => {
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
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([enterpriseRow()])
      .mockResolvedValueOnce([{ id: CLIENT_ID }])
      .mockResolvedValueOnce([
        {
          id: LEAD_ID,
          ownerId: "other-owner",
          closedAt: null,
        },
      ]);

    await expect(
      createSalesCustomerWithLead({
        ...enterpriseInput,
        contactName: undefined,
        contactPhone: undefined,
      }),
    ).rejects.toThrow("该客户已有其他销售正在跟进，请刷新后重试");
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("无联系人字段时仍在锁后拒绝已关闭的本人机会", async () => {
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
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([enterpriseRow()])
      .mockResolvedValueOnce([{ id: CLIENT_ID }])
      .mockResolvedValueOnce([
        {
          id: LEAD_ID,
          ownerId: USER_ID,
          closedAt: new Date("2026-12-04T00:00:00+08:00"),
        },
      ]);

    await expect(
      createSalesCustomerWithLead({
        ...enterpriseInput,
        contactName: undefined,
        contactPhone: undefined,
      }),
    ).rejects.toThrow("该客户已有其他销售正在跟进，请刷新后重试");
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("无联系人字段时 Lead 在锁定时不存在则安全拒绝", async () => {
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
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([enterpriseRow()])
      .mockResolvedValueOnce([{ id: CLIENT_ID }])
      .mockResolvedValueOnce([]);

    await expect(
      createSalesCustomerWithLead({
        ...enterpriseInput,
        contactName: undefined,
        contactPhone: undefined,
      }),
    ).rejects.toThrow("该客户已有其他销售正在跟进，请刷新后重试");
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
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
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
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
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("软删除客户命中 INACTIVE 时拒绝建档且不泄露删除信息", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: "deleted-client",
        deletedAt: new Date("2026-01-01"),
        salesLeads: [],
      },
    ]);

    const failure = createSalesCustomerWithLead(enterpriseInput).catch(
      (error) => error,
    );

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError & { code?: string };
    expect(error.code).toBe("CRM_CUSTOMER_INACTIVE");
    expect(error.message).toBe(
      "该企业客户档案当前不可用，请联系管理员处理",
    );
    expect(error.message).not.toMatch(/删除|软删|deleted/i);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.tx.salesLeadOwnershipEvent.create).not.toHaveBeenCalled();
    expect(mocks.auditTx).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("企业锁后按 id 顺序锁客户，再读取开放机会关系", async () => {
    const callOrder: string[] = [];
    mocks.tx.$queryRaw
      .mockImplementationOnce(async () => {
        callOrder.push("enterprise-lock");
        return [enterpriseRow()];
      })
      .mockImplementationOnce(async () => {
        callOrder.push("client-lock");
        return [{ id: CLIENT_ID }];
      });
    mocks.tx.client.findMany.mockImplementation(async () => {
      callOrder.push("relation-read");
      return [{ id: CLIENT_ID, deletedAt: null, salesLeads: [] }];
    });

    await createSalesCustomerWithLead(enterpriseInput);

    expect(callOrder).toEqual([
      "enterprise-lock",
      "client-lock",
      "relation-read",
    ]);
    const clientLockSql = mocks.tx.$queryRaw.mock.calls[1][0];
    expect(clientLockSql.text).toContain('FROM "Client"');
    expect(clientLockSql.text).toContain(
      '"idType" = \'USCC\'::"ClientIdType"',
    );
    expect(clientLockSql.text).toContain('ORDER BY "id" ASC');
    expect(clientLockSql.text).toContain("FOR SHARE");
    expect(clientLockSql.values).toEqual([
      ENTERPRISE_ID,
      "client-uscc-blind",
    ]);
  });

  it("等待客户锁期间被软删时，锁后重读归为 INACTIVE 且不创建机会", async () => {
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([enterpriseRow()])
      .mockResolvedValueOnce([{ id: CLIENT_ID }]);
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        deletedAt: new Date("2026-12-04T00:00:00+08:00"),
        salesLeads: [],
      },
    ]);

    const failure = createSalesCustomerWithLead(enterpriseInput).catch(
      (error) => error,
    );

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError & { code?: string };
    expect(error.code).toBe("CRM_CUSTOMER_INACTIVE");
    expect(mocks.tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(mocks.tx.client.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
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
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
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
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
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
      uniqueConstraintError({
        target: ["clientId"],
        modelName: "SalesLead",
      }),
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
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).toHaveBeenCalledTimes(1);
    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: {
        contactName: "王经理",
        contactPhone: "13800000000",
      },
    });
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
      uniqueConstraintError({
        target: ["idType", "idNumberBlind"],
      }),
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
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(1);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledWith(
      mocks.tx,
    );
    expect(mocks.generateClientCode).not.toHaveBeenCalled();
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

  it("NEW 事务因开放机会 P2002 回滚重试时仅提交成功编号", async () => {
    const counter = installTransactionAwareCodeGenerator();
    mocks.tx.client.findMany.mockResolvedValue([]);
    mocks.tx.salesLead.create
      .mockRejectedValueOnce(
        uniqueConstraintError({
          target: ["clientId"],
          modelName: "SalesLead",
        }),
      )
      .mockResolvedValueOnce({
        id: LEAD_ID,
        clientId: CLIENT_ID,
      });

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).resolves.toMatchObject({
      ok: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });

    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).toHaveBeenNthCalledWith(
      1,
      mocks.tx,
    );
    expect(mocks.generateClientCodeWithClient).toHaveBeenNthCalledWith(
      2,
      mocks.tx,
    );
    expect(mocks.generateClientCode).not.toHaveBeenCalled();
    expect(
      mocks.tx.client.create.mock.calls.map(
        ([input]) => input.data.internalCode,
      ),
    ).toEqual(["KH-2026-0001", "KH-2026-0001"]);
    expect(counter.getPersistedCounter()).toBe(1);
    expect(mocks.finishOperation).toHaveBeenCalledTimes(1);
  });

  it("operation receipt P2002 仅凭 target 字段数组回滚重放", async () => {
    mocks.replayOrReserveOperation
      .mockRejectedValueOnce(
        uniqueConstraintError({
          target: ["actorId", "operationId"],
        }),
      )
      .mockResolvedValueOnce({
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
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.replayOrReserveOperation).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("operation receipt P2002 仅凭 constraint 名称回滚重放", async () => {
    mocks.replayOrReserveOperation
      .mockRejectedValueOnce(
        uniqueConstraintError({
          constraint: "CrmOperationReceipt_actorId_operationId_key",
        }),
      )
      .mockResolvedValueOnce({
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
    ).resolves.toMatchObject({
      ok: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Client internalCode",
      "client",
      uniqueConstraintError("Client_internalCode_key"),
    ],
    [
      "ClientSource name",
      "source",
      uniqueConstraintError("ClientSource_name_key"),
    ],
    [
      "ClientSource normalizedName",
      "source",
      uniqueConstraintError({
        target: ["normalizedName"],
        modelName: "ClientSource",
      }),
    ],
    [
      "未知唯一约束",
      "client",
      uniqueConstraintError({
        target: ["unexpectedField"],
        constraint: "Unknown_unique_constraint",
        modelName: "UnknownModel",
      }),
    ],
  ])("%s 的 P2002 只执行一次事务并安全失败", async (_label, boundary, error) => {
    if (boundary === "source") {
      mocks.tx.client.findMany.mockResolvedValue([
        { id: CLIENT_ID, deletedAt: null, salesLeads: [] },
      ]);
      mocks.ensureClientSource.mockRejectedValueOnce(error);
    } else {
      mocks.tx.client.findMany.mockResolvedValue([]);
      mocks.tx.client.create.mockRejectedValueOnce(error);
    }

    const failure = createSalesCustomerWithLead(enterpriseInput).catch(
      (caught) => caught,
    );

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const caught = (await failure) as ActionError & { code?: string };
    expect(caught.code).toBe("CRM_CUSTOMER_CREATE_CONFLICT");
    expect(caught.message).toBe("客户建档发生数据冲突，请刷新后重试");
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.replayOrReserveOperation).toHaveBeenCalledTimes(1);
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("可协调 P2002 重试耗尽后返回稳定并发错误，不无限重试", async () => {
    const counter = installTransactionAwareCodeGenerator();
    mocks.tx.client.findMany.mockResolvedValue([]);
    mocks.tx.client.create.mockRejectedValue(
      uniqueConstraintError(
        "Client_idType_idNumberBlind_active_key",
      ),
    );

    const failure = createSalesCustomerWithLead(enterpriseInput).catch(
      (caught) => caught,
    );

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const caught = (await failure) as ActionError & { code?: string };
    expect(caught.code).toBe(
      "CRM_CUSTOMER_CREATE_RETRY_EXHAUSTED",
    );
    expect(caught.message).toBe(
      "客户或销售机会正在并发创建，请稍后重试",
    );
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.replayOrReserveOperation).toHaveBeenCalledTimes(2);
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).toHaveBeenNthCalledWith(
      1,
      mocks.tx,
    );
    expect(mocks.generateClientCodeWithClient).toHaveBeenNthCalledWith(
      2,
      mocks.tx,
    );
    expect(
      mocks.tx.client.create.mock.calls.map(
        ([input]) => input.data.internalCode,
      ),
    ).toEqual(["KH-2026-0001", "KH-2026-0001"]);
    expect(counter.getPersistedCounter()).toBe(0);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("事务边界单元证明：SalesLead 写入失败时 Client、来源、审计和 receipt 都不提交（真实 PostgreSQL 原子性由 Task 15 集成测试覆盖）", async () => {
    const harness = installTransactionBoundaryHarness({
      failSalesLeadCreate: true,
    });

    await expect(
      createSalesCustomerWithLead(enterpriseInput),
    ).rejects.toThrow("SalesLead write failed");
    expect(harness.globalWrites).toEqual([]);
    expect(
      harness.txWrites.filter((write) => write.scope === "TX"),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entity: "Client",
          action: "create",
        }),
        expect.objectContaining({
          entity: "SalesLead",
          action: "create",
        }),
      ]),
    );
    expect(harness.txWrites.every((write) => write.scope === "TX")).toBe(
      true,
    );
    expect(harness.committed.clients).toEqual([]);
    expect(harness.committed.salesLeads).toEqual([]);
    expect(harness.committed.ownershipEvents).toEqual([]);
    expect(harness.committed.audits).toEqual([]);
    expect(harness.committed.operations).toEqual([]);
    expect(harness.committed.sources).toEqual([]);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.finishOperation).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("事务边界单元证明：成功时 Client、Lead、归属、审计与 operation finish 一起提交（真实 PostgreSQL 原子性由 Task 15 集成测试覆盖）", async () => {
    const harness = installTransactionBoundaryHarness();

    const result = await createSalesCustomerWithLead(enterpriseInput);

    expect(harness.globalWrites).toEqual([]);
    expect(harness.txWrites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: "TX",
          entity: "Client",
          action: "create",
        }),
        expect.objectContaining({
          scope: "TX",
          entity: "SalesLead",
          action: "create",
        }),
        expect.objectContaining({
          scope: "TX",
          entity: "SalesLeadOwnershipEvent",
          action: "create",
        }),
        expect.objectContaining({
          scope: "TX",
          entity: "AuditLog",
          action: "create",
        }),
        expect.objectContaining({
          scope: "TX",
          entity: "CrmOperationReceipt",
          action: "update",
        }),
      ]),
    );
    expect(harness.txWrites.every((write) => write.scope === "TX")).toBe(
      true,
    );
    expect(harness.committed.clients).toHaveLength(1);
    expect(harness.committed.salesLeads).toHaveLength(1);
    expect(harness.committed.ownershipEvents).toHaveLength(1);
    expect(harness.committed.audits).toHaveLength(2);
    expect(harness.committed.operations).toEqual([
      expect.objectContaining({
        operationId: OPERATION_ID,
        status: "SUCCESS",
        resultJson: result,
      }),
    ]);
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
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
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
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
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
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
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

  it("NEW 客户编号在事务内、关系锁与重复解析之后且创建客户之前生成", async () => {
    await createSalesCustomerWithLead(enterpriseInput);

    const transactionOrder =
      mocks.prisma.$transaction.mock.invocationCallOrder[0];
    const generationOrder =
      mocks.generateClientCodeWithClient.mock.invocationCallOrder[0];
    const enterpriseLockOrder =
      mocks.tx.$queryRaw.mock.invocationCallOrder[0];
    const clientLockOrder =
      mocks.tx.$queryRaw.mock.invocationCallOrder[1];
    const relationReadOrder =
      mocks.tx.client.findMany.mock.invocationCallOrder[0];
    const clientCreateOrder =
      mocks.tx.client.create.mock.invocationCallOrder[0];

    expect(transactionOrder).toBeLessThan(generationOrder);
    expect(enterpriseLockOrder).toBeLessThan(generationOrder);
    expect(clientLockOrder).toBeLessThan(generationOrder);
    expect(relationReadOrder).toBeLessThan(generationOrder);
    expect(generationOrder).toBeLessThan(clientCreateOrder);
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

describe("createSalesCustomerWithLead 个人客户", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireCrmSession.mockResolvedValue(crmSession());
    mocks.requireEnterpriseSession.mockResolvedValue({
      user: crmSession().session.user,
    });
    mocks.generateClientCode.mockResolvedValue("KH-2026-0001");
    mocks.generateClientCodeWithClient.mockResolvedValue(
      "KH-2026-0001",
    );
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
    mocks.tx.$queryRaw.mockResolvedValue([]);
    mocks.tx.client.findMany.mockResolvedValue([]);
    mocks.tx.client.create.mockResolvedValue({
      id: CLIENT_ID,
      name: INDIVIDUAL_NAME,
    });
    mocks.tx.salesLead.create.mockResolvedValue({
      id: LEAD_ID,
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLead.update.mockResolvedValue({
      id: LEAD_ID,
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
  });

  it.each([
    "13800000000 转123",
    "13800000000 ext 123",
    "13800000000-123",
    "13800000000 (123)",
    "13800000000 123",
    "138 0000 0000 123",
    "1380000000",
    "138 000 0000",
    "138-000-0000",
    "+86 138 000 0000",
    "138000000000",
    "141555526710",
    "13800000000\u0000",
    "javascript:alert(1)",
  ])("个人手机号路径拒绝扩展号和非真实主号码：%s", async (phone) => {
    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        phone,
      }),
    ).rejects.toThrow("请填写有效手机号");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  function installIndividualRows(
    rows: Array<Record<string, unknown>>,
    leadLockRows?: Array<Record<string, unknown>>,
  ) {
    mocks.tx.$queryRaw.mockImplementation(async (sql) => {
      if (sql.text.includes('FROM "SalesLead"')) {
        return (
          leadLockRows ?? [
            { id: LEAD_ID, ownerId: USER_ID, closedAt: null },
          ]
        );
      }
      return rows.map((row) => ({ id: row.id }));
    });
    mocks.tx.client.findMany.mockResolvedValue(rows);
  }

  function sqlFalsePositiveRows() {
    return Array.from({ length: 10 }, (_, index) =>
      individualClientRow({
        id: `false-client-${index + 1}`,
        name: `张三先生${index + 1}`,
        phone: `1390000000${index}`,
        updatedAt: new Date(
          `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        ),
      }),
    );
  }

  it("个人新建只要求 crm.write，按规范字段创建客户与销售机会且审计不含 PII", async () => {
    const result = await createSalesCustomerWithLead(individualInput);

    expect(result).toEqual({
      ok: true,
      createdClient: true,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(mocks.requireEnterpriseSession).not.toHaveBeenCalled();
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(1);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledWith(
      mocks.tx,
    );
    expect(mocks.generateClientCode).not.toHaveBeenCalled();

    const candidateQuery = mocks.tx.$queryRaw.mock.calls[0][0];
    expect(candidateQuery.text).toContain('c."type" = \'INDIVIDUAL\'');
    expect(candidateQuery.text).toContain('c."deletedAt" IS NULL');
    expect(candidateQuery.text).toContain('normalize(c."name", NFKC)');
    expect(candidateQuery.text).toContain('normalize(c."phone", NFKC)');
    expect(candidateQuery.text).not.toContain("LIMIT");

    expect(mocks.tx.client.create).toHaveBeenCalledWith({
      data: {
        name: INDIVIDUAL_NAME,
        type: "INDIVIDUAL",
        phone: INDIVIDUAL_PHONE,
        address: "深圳市南山区测试路 2 号",
        gender: "FEMALE",
        notes: "希望尽快联系",
        cooperationStatus: "POTENTIAL",
        internalCode: "KH-2026-0001",
      },
      select: { id: true },
    });
    expect(mocks.ensureClientSource).toHaveBeenCalledWith(
      "朋友介绍",
      USER_ID,
      mocks.tx,
    );
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        title: "劳动争议咨询",
        contactName: INDIVIDUAL_NAME,
        contactPhone: INDIVIDUAL_PHONE,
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
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_CREATE", "CRM_SALES_LEAD_CREATE"]);
    const auditJson = JSON.stringify(mocks.auditTx.mock.calls);
    expect(auditJson).not.toContain(INDIVIDUAL_NAME);
    expect(auditJson).not.toContain(INDIVIDUAL_PHONE);
    expect(auditJson).not.toContain(individualInput.address);
    expect(auditJson).not.toContain(individualInput.notes);
    expect(auditJson).not.toContain(individualInput.lead.title);
    expect(auditJson).not.toContain(individualInput.lead.summary);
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

  it.each([false, true])(
    "姓名和手机号强重复时即使用户确认重复=%s 也不能绕过已有客户选择",
    async (confirmPossibleDuplicate) => {
      installIndividualRows([
        individualClientRow({
          name: " 张\u200B三 ",
          phone: "+86 (138) 0000-0000",
        }),
      ]);

      await expect(
        createSalesCustomerWithLead({
          ...individualInput,
          confirmPossibleDuplicate,
        }),
      ).rejects.toThrow("姓名和手机号均匹配已有客户，请选择已有客户");
      expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
      expect(mocks.tx.client.create).not.toHaveBeenCalled();
      expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
      expect(mocks.finishOperation).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("10 条新假阳性不能挤掉较旧的真实强命中", async () => {
    installIndividualRows([
      ...sqlFalsePositiveRows(),
      individualClientRow({
        id: "true-strong-client",
        name: " 张\u200B三 ",
        phone: "+86 (138) 0000-0000",
        updatedAt: new Date("2025-01-01T00:00:00.000Z"),
      }),
    ]);

    const failure = createSalesCustomerWithLead({
      ...individualInput,
      confirmPossibleDuplicate: true,
    }).catch((error) => error);

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError;
    expect(error.message).toBe(
      "姓名和手机号均匹配已有客户，请选择已有客户",
    );
    expect(error.message).not.toContain("张三");
    expect(error.message).not.toContain(INDIVIDUAL_PHONE);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("10 条新假阳性不能挤掉较旧的真实电话弱命中", async () => {
    installIndividualRows([
      ...sqlFalsePositiveRows(),
      individualClientRow({
        id: "true-weak-client",
        name: "李四",
        phone: "+86 (138) 0000-0000",
        updatedAt: new Date("2025-01-01T00:00:00.000Z"),
      }),
    ]);

    const failure = createSalesCustomerWithLead(individualInput).catch(
      (error) => error,
    );

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError;
    expect(error.message).toBe(
      "发现可能重复的客户，请确认是否仍按新客户创建",
    );
    expect(error.message).not.toContain("李四");
    expect(error.message).not.toContain(INDIVIDUAL_PHONE);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("较旧真实电话弱命中确认后仍可新建", async () => {
    installIndividualRows([
      ...sqlFalsePositiveRows(),
      individualClientRow({
        id: "true-weak-client",
        name: "李四",
        phone: "+86 (138) 0000-0000",
        updatedAt: new Date("2025-01-01T00:00:00.000Z"),
      }),
    ]);

    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        confirmPossibleDuplicate: true,
      }),
    ).resolves.toMatchObject({
      ok: true,
      createdClient: true,
      createdLead: true,
    });
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["仅姓名", individualClientRow({ phone: "13900000000" })],
    ["仅手机号", individualClientRow({ name: "李四" })],
  ])("%s弱重复未确认时拒绝新建个人客户", async (_label, row) => {
    installIndividualRows([row]);

    await expect(
      createSalesCustomerWithLead(individualInput),
    ).rejects.toThrow("发现可能重复的客户，请确认是否仍按新客户创建");
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      "仅手机号",
      individualClientRow({
        name: "李四",
        phone: INDIVIDUAL_PHONE,
        salesLeads: [
          {
            id: "cmcrmlead0000000000000099",
            ownerId: "other-owner",
            closedAt: null,
          },
        ],
      }),
    ],
    [
      "仅姓名",
      individualClientRow({
        name: INDIVIDUAL_NAME,
        phone: "13900000000",
        salesLeads: [
          {
            id: "cmcrmlead0000000000000098",
            ownerId: "other-owner",
            closedAt: null,
          },
        ],
      }),
    ],
  ])(
    "%s弱重复命中他人开放机会时即使确认也不能新建",
    async (_label, row) => {
      installIndividualRows([row]);

      const failure = createSalesCustomerWithLead({
        ...individualInput,
        confirmPossibleDuplicate: true,
      }).catch((error) => error);

      await expect(failure).resolves.toBeInstanceOf(ActionError);
      const error = (await failure) as ActionError;
      expect(error.message).toBe(
        "发现可能重复的客户已有其他销售跟进，请联系销售负责人处理",
      );
      expect(error.message).not.toContain("other-owner");
      expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
      expect(mocks.tx.client.create).not.toHaveBeenCalled();
      expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
      expect(mocks.finishOperation).not.toHaveBeenCalled();
      expect(mocks.auditTx).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("弱重复确认后创建新的个人客户和销售机会", async () => {
    installIndividualRows([
      individualClientRow({ phone: "13900000000" }),
    ]);

    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        confirmPossibleDuplicate: true,
      }),
    ).resolves.toMatchObject({
      ok: true,
      createdClient: true,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(1);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledWith(
      mocks.tx,
    );
    expect(mocks.tx.client.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: INDIVIDUAL_NAME,
          phone: INDIVIDUAL_PHONE,
          type: "INDIVIDUAL",
          cooperationStatus: "POTENTIAL",
        }),
      }),
    );
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        contactName: INDIVIDUAL_NAME,
        contactPhone: INDIVIDUAL_PHONE,
      }),
      select: { id: true, clientId: true },
    });
  });

  it("显式选择匹配的 existingClientId 时复用客户并创建销售机会", async () => {
    installIndividualRows([individualClientRow()]);

    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        existingClientId: CLIENT_ID,
      }),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: CLIENT_ID,
        contactName: INDIVIDUAL_NAME,
        contactPhone: INDIVIDUAL_PHONE,
      }),
      select: { id: true, clientId: true },
    });
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_REUSE", "CRM_SALES_LEAD_CREATE"]);
    const clientLock = mocks.tx.$queryRaw.mock.calls[0][0];
    expect(clientLock.text).toContain('FROM "Client"');
    expect(clientLock.text).not.toContain('WITH "matched"');
    expect(clientLock.text).toContain('"type" = \'INDIVIDUAL\'::"ClientType"');
    expect(clientLock.text).toContain('"deletedAt" IS NULL');
    expect(clientLock.text).toContain("FOR SHARE");
    expect(clientLock.values).toEqual([CLIENT_ID]);
  });

  it.each([
    [
      "类型不符",
      individualClientRow({ type: "COMPANY" }),
    ],
    [
      "姓名不符",
      individualClientRow({ name: "李四" }),
    ],
    [
      "手机号不符",
      individualClientRow({ phone: "13900000000" }),
    ],
  ])("existingClientId %s 时安全拒绝且不泄露客户信息", async (_label, row) => {
    installIndividualRows([row]);

    const failure = createSalesCustomerWithLead({
      ...individualInput,
      existingClientId: CLIENT_ID,
    }).catch((error) => error);

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError;
    expect(error.message).toBe("所选客户不可用，请重新选择");
    expect(error.message).not.toContain(String(row.name));
    expect(error.message).not.toContain(String(row.phone));
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.auditTx).not.toHaveBeenCalled();
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it.each([
    ["不存在", [], []],
    [
      "已软删",
      [{ id: CLIENT_ID }],
      [
        individualClientRow({
          deletedAt: new Date("2026-12-01T00:00:00.000Z"),
        }),
      ],
    ],
  ])("existingClientId %s时安全拒绝", async (_label, lockedRows, clientRows) => {
    mocks.tx.$queryRaw.mockResolvedValue(lockedRows);
    mocks.tx.client.findMany.mockResolvedValue(clientRows);

    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        existingClientId: CLIENT_ID,
      }),
    ).rejects.toThrow("所选客户不可用，请重新选择");
    expect(mocks.tx.client.findMany).toHaveBeenCalledTimes(
      lockedRows.length === 0 ? 0 : 1,
    );
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
  });

  it("本人已有开放销售机会时复用并更新联系人快照", async () => {
    installIndividualRows(
      [
        individualClientRow({
          salesLeads: [
            { id: LEAD_ID, ownerId: USER_ID, closedAt: null },
          ],
        }),
      ],
      [{ id: LEAD_ID, ownerId: USER_ID, closedAt: null }],
    );

    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        existingClientId: CLIENT_ID,
      }),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: false,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: {
        contactName: INDIVIDUAL_NAME,
        contactPhone: INDIVIDUAL_PHONE,
      },
    });
    expect(
      mocks.auditTx.mock.calls.map(([, audit]) => audit.action),
    ).toEqual(["CRM_CUSTOMER_REUSE"]);
    const auditJson = JSON.stringify(mocks.auditTx.mock.calls);
    expect(auditJson).not.toContain(INDIVIDUAL_NAME);
    expect(auditJson).not.toContain(INDIVIDUAL_PHONE);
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

  it("他人已有开放销售机会时安全拒绝且不泄露负责人", async () => {
    const otherOwnerId = "other-owner-sensitive-id";
    installIndividualRows([
      individualClientRow({
        salesLeads: [
          {
            id: "other-lead-sensitive-id",
            ownerId: otherOwnerId,
            closedAt: null,
          },
        ],
      }),
    ]);

    const failure = createSalesCustomerWithLead({
      ...individualInput,
      existingClientId: CLIENT_ID,
    }).catch((error) => error);

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError;
    expect(error.message).toBe("该客户已有其他销售正在跟进，请刷新后重试");
    expect(error.message).not.toContain(otherOwnerId);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.update).not.toHaveBeenCalled();
    expect(mocks.tx.$queryRaw).toHaveBeenCalledTimes(1);
    const clientLock = mocks.tx.$queryRaw.mock.calls[0][0];
    expect(clientLock.text).toContain('WHERE "id" = $1');
    expect(clientLock.text).not.toContain('FROM "Client" AS c');
    expect(clientLock.values).toEqual([CLIENT_ID]);
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("软删除客户不会作为个人候选阻止新建", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([]);

    await expect(
      createSalesCustomerWithLead(individualInput),
    ).resolves.toMatchObject({
      ok: true,
      createdClient: true,
      clientId: CLIENT_ID,
    });
    const candidateQuery = mocks.tx.$queryRaw.mock.calls[0][0];
    expect(candidateQuery.text).toContain('c."deletedAt" IS NULL');
    expect(mocks.tx.client.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(1);
  });

  it("个人候选按 id 排序 FOR SHARE 锁定后再读取关系", async () => {
    const secondClientId = "cmcrmclient0000000000000002";
    const callOrder: string[] = [];
    mocks.tx.$queryRaw.mockImplementation(async (sql) => {
      if (
        sql.text.includes('FROM "Client"') &&
        sql.text.includes("FOR SHARE")
      ) {
        callOrder.push("candidate-lock");
        return [{ id: CLIENT_ID }, { id: secondClientId }];
      }
      throw new Error(`unexpected query: ${sql.text}`);
    });
    mocks.tx.client.findMany.mockImplementation(async () => {
      callOrder.push("relation-read");
      return [];
    });
    mocks.generateClientCodeWithClient.mockImplementation(async () => {
      callOrder.push("code-generate");
      return "KH-2026-0001";
    });
    mocks.tx.client.create.mockImplementation(async () => {
      callOrder.push("client-create");
      return { id: CLIENT_ID };
    });

    await createSalesCustomerWithLead(individualInput);

    expect(callOrder).toEqual([
      "candidate-lock",
      "relation-read",
      "code-generate",
      "client-create",
    ]);
    const lockSql = mocks.tx.$queryRaw.mock.calls[0][0];
    expect(lockSql.text).toContain('FROM "Client"');
    expect(lockSql.text).toContain('"type" = \'INDIVIDUAL\'::"ClientType"');
    expect(lockSql.text).toContain('"deletedAt" IS NULL');
    expect(lockSql.text).toContain('ORDER BY "id" ASC');
    expect(lockSql.text).toContain("FOR SHARE");
    expect(mocks.tx.client.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [CLIENT_ID, secondClientId] },
        type: "INDIVIDUAL",
        deletedAt: null,
      },
      select: expect.objectContaining({
        id: true,
        name: true,
        phone: true,
        type: true,
        deletedAt: true,
      }),
      orderBy: { id: "asc" },
    });
    expect(mocks.tx.client.findMany.mock.calls[0][0]).not.toHaveProperty(
      "take",
    );
  });

  it("候选在等待锁期间被软删或改类型时不进入复核", async () => {
    let candidateLockSql:
      | { text: string; values: readonly unknown[] }
      | undefined;
    mocks.tx.$queryRaw.mockImplementation(async (sql) => {
      if (
        sql.text.includes('FROM "Client"') &&
        sql.text.includes("FOR SHARE")
      ) {
        candidateLockSql = sql;
        return [];
      }
      throw new Error(`unexpected query: ${sql.text}`);
    });
    mocks.tx.client.findMany.mockResolvedValue([individualClientRow()]);

    await expect(
      createSalesCustomerWithLead(individualInput),
    ).resolves.toMatchObject({
      ok: true,
      createdClient: true,
      clientId: CLIENT_ID,
    });
    expect(candidateLockSql?.text).toContain("FOR SHARE");
    expect(candidateLockSql?.text).toContain('"deletedAt" IS NULL');
    expect(candidateLockSql?.text).toContain(
      '"type" = \'INDIVIDUAL\'::"ClientType"',
    );
    expect(mocks.tx.client.findMany).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).toHaveBeenCalledTimes(1);
  });

  it("operationId replay 返回既有结果且不重复创建", async () => {
    mocks.replayOrReserveOperation.mockResolvedValue({
      replay: true,
      result: {
        ok: true,
        createdClient: true,
        createdLead: true,
        clientId: CLIENT_ID,
        leadId: LEAD_ID,
      },
    });

    await expect(
      createSalesCustomerWithLead(individualInput),
    ).resolves.toEqual({
      ok: true,
      createdClient: true,
      createdLead: true,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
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
      .mockResolvedValueOnce([individualClientRow()])
      .mockResolvedValueOnce([
        individualClientRow({
          salesLeads: [
            { id: LEAD_ID, ownerId: USER_ID, closedAt: null },
          ],
        }),
      ]);
    mocks.tx.$queryRaw.mockImplementation(async (sql) => {
      if (sql.text.includes('FROM "SalesLead"')) {
        return [{ id: LEAD_ID, ownerId: USER_ID, closedAt: null }];
      }
      return [{ id: CLIENT_ID }];
    });
    mocks.tx.salesLead.create.mockRejectedValueOnce(
      uniqueConstraintError({
        target: ["clientId"],
        modelName: "SalesLead",
      }),
    );

    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        existingClientId: CLIENT_ID,
      }),
    ).resolves.toEqual({
      ok: true,
      createdClient: false,
      createdLead: false,
      clientId: CLIENT_ID,
      leadId: LEAD_ID,
    });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).toHaveBeenCalledTimes(1);
    expect(mocks.tx.salesLead.update).toHaveBeenCalledWith({
      where: { id: LEAD_ID },
      data: {
        contactName: INDIVIDUAL_NAME,
        contactPhone: INDIVIDUAL_PHONE,
      },
    });
    expect(mocks.finishOperation).toHaveBeenCalledTimes(1);
  });

  it("个人客户 internalCode P2002 只执行一次事务并安全失败", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([]);
    mocks.tx.client.create.mockRejectedValueOnce(
      uniqueConstraintError("Client_internalCode_key"),
    );

    const failure = createSalesCustomerWithLead(individualInput).catch(
      (caught) => caught,
    );

    await expect(failure).resolves.toBeInstanceOf(ActionError);
    const error = (await failure) as ActionError & { code?: string };
    expect(error.code).toBe("CRM_CUSTOMER_CREATE_CONFLICT");
    expect(error.message).toBe("客户建档发生数据冲突，请刷新后重试");
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.generateClientCodeWithClient).toHaveBeenCalledTimes(1);
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("事务边界单元证明：个人销售机会写入失败时不提交客户和回执", async () => {
    const harness = installTransactionBoundaryHarness({
      failSalesLeadCreate: true,
    });
    mocks.tx.$queryRaw.mockResolvedValue([]);
    mocks.tx.client.findMany.mockResolvedValue([]);

    await expect(
      createSalesCustomerWithLead(individualInput),
    ).rejects.toThrow("SalesLead write failed");
    expect(harness.globalWrites).toEqual([]);
    expect(
      harness.txWrites.every((write) => write.scope === "TX"),
    ).toBe(true);
    expect(harness.committed.clients).toEqual([]);
    expect(harness.committed.salesLeads).toEqual([]);
    expect(harness.committed.ownershipEvents).toEqual([]);
    expect(harness.committed.audits).toEqual([]);
    expect(harness.committed.operations).toEqual([]);
    expect(harness.committed.sources).toEqual([]);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.finishOperation).not.toHaveBeenCalled();
  });

  it("个人输入校验失败时在生成编号和打开事务前停止", async () => {
    await expect(
      createSalesCustomerWithLead({
        ...individualInput,
        operationId: "not-a-uuid",
      }),
    ).rejects.toBeInstanceOf(ZodError);

    expect(mocks.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(mocks.requireEnterpriseSession).not.toHaveBeenCalled();
    expect(mocks.generateClientCodeWithClient).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
