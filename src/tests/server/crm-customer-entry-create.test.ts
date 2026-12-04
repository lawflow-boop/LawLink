// @vitest-environment node
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    client: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    contact: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    salesLead: {
      create: vi.fn(),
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
  contacts: Array<Record<string, unknown>>;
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
    contacts: [],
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
    contact: {
      create: rejectGlobalWrite("Contact", "create"),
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
      contact: {
        findFirst: vi.fn(
          async ({
            where,
          }: {
            where: {
              clientId: string;
              name: string;
              phone: string | null;
            };
          }) =>
            committed.contacts.find(
              (contact) =>
                contact.clientId === where.clientId &&
                contact.name === where.name &&
                contact.phone === where.phone,
            ) ?? null,
        ),
        create: vi.fn(
          async ({ data }: { data: Record<string, unknown> }) => {
            recordTxWrite("Contact", "create", data);
            const contact = { id: "contact-1", ...data };
            staged.contacts.push(contact);
            return contact;
          },
        ),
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
      committed.contacts.push(...staged.contacts);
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
    mocks.tx.client.create.mockResolvedValue({
      id: CLIENT_ID,
      name: "测试企业有限公司",
    });
    mocks.tx.contact.findFirst.mockResolvedValue(null);
    mocks.tx.contact.create.mockResolvedValue({ id: "contact-1" });
    mocks.tx.salesLead.create.mockResolvedValue({
      id: LEAD_ID,
      clientId: CLIENT_ID,
    });
    mocks.tx.salesLeadOwnershipEvent.create.mockResolvedValue({});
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
        select: { id: true, name: true },
      }),
    );
    expect(mocks.tx.contact.findFirst).toHaveBeenCalledWith({
      where: {
        clientId: CLIENT_ID,
        name: "王经理",
        phone: "13800000000",
      },
      select: { id: true },
    });
    expect(mocks.tx.contact.create).toHaveBeenCalledWith({
      data: {
        clientId: CLIENT_ID,
        name: "王经理",
        phone: "13800000000",
        isPrimary: true,
      },
      select: { id: true },
    });
    expect(
      mocks.tx.contact.create.mock.invocationCallOrder[0],
    ).toBeGreaterThan(
      mocks.tx.client.create.mock.invocationCallOrder[0],
    );
    expect(
      mocks.tx.contact.create.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mocks.tx.salesLead.create.mock.invocationCallOrder[0],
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
    const customerAudit = mocks.auditTx.mock.calls.find(
      ([, audit]) => audit.action === "CRM_CUSTOMER_CREATE",
    )?.[1];
    expect(customerAudit).toEqual(
      expect.objectContaining({
        detail: expect.objectContaining({
          contactCreated: true,
          contactId: "contact-1",
        }),
      }),
    );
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
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.contact.create).toHaveBeenCalledWith({
      data: {
        clientId: CLIENT_ID,
        name: "王经理",
        phone: "13800000000",
        isPrimary: false,
      },
      select: { id: true },
    });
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
    expect(
      mocks.auditTx.mock.calls.find(
        ([, audit]) => audit.action === "CRM_CUSTOMER_REUSE",
      )?.[1].detail,
    ).toEqual(
      expect.objectContaining({
        contactCreated: true,
        contactId: "contact-1",
      }),
    );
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

  it("复用客户只填电话时使用现有客户名作为 Contact 名称", async () => {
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

    expect(mocks.tx.contact.create).toHaveBeenCalledWith({
      data: {
        clientId: CLIENT_ID,
        name: "已有客户名称",
        phone: "13900000000",
        isPrimary: false,
      },
      select: { id: true },
    });
  });

  it("联系人与企业名称均为空时 Contact 名称回退为联系人", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([
      { ...enterpriseRow(), name: "" },
    ]);
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        name: "",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: undefined,
      contactPhone: "13900000000",
    });

    expect(mocks.tx.contact.create).toHaveBeenCalledWith({
      data: {
        clientId: CLIENT_ID,
        name: "联系人",
        phone: "13900000000",
        isPrimary: false,
      },
      select: { id: true },
    });
  });

  it("联系人与电话都为空时不创建 Contact", async () => {
    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: undefined,
      contactPhone: undefined,
    });

    expect(mocks.tx.contact.findFirst).not.toHaveBeenCalled();
    expect(mocks.tx.contact.create).not.toHaveBeenCalled();
  });

  it("同一客户同名同电话已有联系人时不重复创建", async () => {
    mocks.tx.client.findMany.mockResolvedValue([
      {
        id: CLIENT_ID,
        name: "测试企业有限公司",
        deletedAt: null,
        salesLeads: [],
      },
    ]);
    mocks.tx.contact.findFirst.mockResolvedValue({
      id: "contact-existing",
    });

    await createSalesCustomerWithLead({
      ...enterpriseInput,
      contactName: " 王经理 ",
      contactPhone: " 13800000000 ",
    });

    expect(mocks.tx.contact.findFirst).toHaveBeenCalledWith({
      where: {
        clientId: CLIENT_ID,
        name: "王经理",
        phone: "13800000000",
      },
      select: { id: true },
    });
    expect(mocks.tx.contact.create).not.toHaveBeenCalled();
    expect(
      mocks.auditTx.mock.calls.find(
        ([, audit]) => audit.action === "CRM_CUSTOMER_REUSE",
      )?.[1].detail,
    ).toEqual(
      expect.objectContaining({
        contactCreated: false,
        contactId: "contact-existing",
      }),
    );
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
    expect(mocks.tx.contact.create).toHaveBeenCalledWith({
      data: {
        clientId: CLIENT_ID,
        name: "王经理",
        phone: "13800000000",
        isPrimary: false,
      },
      select: { id: true },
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
        contactCreated: true,
        contactId: "contact-1",
      }),
    );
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
    expect(mocks.tx.contact.create).not.toHaveBeenCalled();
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
    expect(mocks.tx.contact.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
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
    expect(mocks.tx.contact.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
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
    expect(mocks.tx.contact.findFirst).not.toHaveBeenCalled();
    expect(mocks.tx.contact.create).not.toHaveBeenCalled();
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
      uniqueConstraintError({
        target: ["idType", "idNumberBlind"],
        constraint: "Client_idType_idNumberBlind_active_key",
        modelName: "Client",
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

  it("operation receipt P2002 使用真实索引名后回滚重放，不重复创建", async () => {
    mocks.replayOrReserveOperation
      .mockRejectedValueOnce(
        uniqueConstraintError(
          "CrmOperationReceipt_actorId_operationId_key",
        ),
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
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.tx.client.create).not.toHaveBeenCalled();
    expect(mocks.tx.salesLead.create).not.toHaveBeenCalled();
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
    expect(mocks.generateClientCode).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("事务边界单元证明：SalesLead 写入失败不提交 Client（真实 PostgreSQL 原子性由 Task 15 集成测试覆盖）", async () => {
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
          entity: "Contact",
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
    expect(harness.committed.contacts).toEqual([]);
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
          entity: "Contact",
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
    expect(harness.committed.contacts).toHaveLength(1);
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
