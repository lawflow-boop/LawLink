// @vitest-environment node
process.env.STORAGE_ENCRYPTION_KEY ??=
  Buffer.alloc(32, 7).toString("base64");

import { describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import { normalizeIdNumber } from "@/lib/clients/identity";
import { blindIdNumber } from "@/lib/clients/id-number-crypto";
import {
  INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX,
  INDIVIDUAL_DUPLICATE_RATE_LIMIT_WINDOW_MS,
  INDIVIDUAL_DUPLICATE_STATEMENT_TIMEOUT_MS,
  INDIVIDUAL_DUPLICATE_TRANSACTION_TIMEOUT_MS,
  previewSalesEnterpriseCandidate,
  searchSalesEnterpriseCandidates,
  searchSalesIndividualDuplicates,
  type SalesCustomerSearchDeps,
} from "@/server/crm/customer-entry/search";
import {
  individualPhoneAliases as actualIndividualPhoneAliases,
} from "@/server/crm/customer-entry/individual-match";

const USER_ID = "cmcrmuser0000000000000001";
const OTHER_USER_ID = "cmcrmuser0000000000000002";
const FULL_USCC = "91440300MA5T000001";
const NOW = new Date("2026-12-04T08:00:00.000Z");
const CLIENT_USCC_BLIND = blindIdNumber(
  normalizeIdNumber(FULL_USCC)!,
);

function enterpriseItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "cmcrmarchive000000000001",
    name: "测试企业有限公司",
    unifiedSocialCreditCode: FULL_USCC,
    legalRepresentative: "张三",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    industry: "软件",
    maskedPrimaryPhone: "***0000",
    rank: 1000,
    updatedAt: NOW,
    ...overrides,
  };
}

function clientRow(
  id: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    enterpriseArchiveId: null,
    idType: "USCC",
    idNumberBlind: CLIENT_USCC_BLIND,
    deletedAt: null,
    salesLeads: [],
    ...overrides,
  };
}

function createHarness() {
  const requireCrmSession = vi.fn().mockResolvedValue({
    session: { user: { id: USER_ID, role: "LAWYER" } },
    scope: "OWN",
  });
  const requireEnterpriseSession = vi.fn().mockResolvedValue({
    user: { id: USER_ID, role: "LAWYER" },
  });
  const searchEnterprises = vi.fn().mockResolvedValue({
    items: [enterpriseItem()],
    total: 1,
    page: 1,
    pageSize: 30,
    atLimit: false,
  });
  const findClients = vi.fn().mockResolvedValue([]);
  const findEnterprise = vi.fn();
  const queryRaw = vi.fn().mockResolvedValue([]);
  const transactionRaw = vi.fn(
    async (sql: { text?: string }) => {
      if (sql.text?.includes("statement_timeout")) {
        return [{ setConfig: "3000ms" }];
      }
      return queryRaw(sql);
    },
  );
  const transaction = vi.fn(
    async (
      work: (tx: {
        $queryRaw: typeof transactionRaw;
        client: { findMany: typeof findClients };
      }) => Promise<unknown>,
    ) =>
      work({
        $queryRaw: transactionRaw,
        client: { findMany: findClients },
      }),
  );
  let currentTime = 0;
  const now = vi.fn(() => currentTime);
  const rateLimitStore = new Map();
  const individualPhoneAliases = vi.fn(
    actualIndividualPhoneAliases,
  );
  const auditStrict = vi.fn().mockResolvedValue(undefined);
  const decryptUscc = vi.fn((ciphertext: string) =>
    ciphertext === "sealed-uscc" ? FULL_USCC : ciphertext,
  );
  const deps = {
    requireCrmSession,
    requireEnterpriseSession,
    searchEnterprises,
    db: {
      client: { findMany: findClients },
      enterpriseArchive: { findFirst: findEnterprise },
      $queryRaw: queryRaw,
      $transaction: transaction,
    },
    now,
    rateLimitStore,
    individualPhoneAliases,
    decryptUscc,
    auditStrict,
  } as unknown as SalesCustomerSearchDeps;

  return {
    auditStrict,
    deps,
    decryptUscc,
    findClients,
    findEnterprise,
    individualPhoneAliases,
    now,
    queryRaw,
    rateLimitStore,
    requireCrmSession,
    requireEnterpriseSession,
    searchEnterprises,
    setNow(value: number) {
      currentTime = value;
    },
    transaction,
    transactionRaw,
  };
}

describe("销售客户企业候选检索", () => {
  it("检索企业时要求 crm.write 和 enterprise.read", async () => {
    const harness = createHarness();

    await searchSalesEnterpriseCandidates(
      { query: "测试企业" },
      harness.deps,
    );

    expect(harness.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(harness.requireEnterpriseSession).toHaveBeenCalledWith(
      "enterprise.read",
    );
    expect(harness.searchEnterprises).toHaveBeenCalledWith({
      query: "测试企业",
      page: 1,
    });
  });

  it("任一权限缺失时拒绝且不进入企业搜索", async () => {
    const crmDenied = createHarness();
    crmDenied.requireCrmSession.mockRejectedValue(
      new ActionError("当前岗位无权执行客户经营操作"),
    );

    await expect(
      searchSalesEnterpriseCandidates(
        { query: "测试企业" },
        crmDenied.deps,
      ),
    ).rejects.toThrow("当前岗位无权执行客户经营操作");
    expect(crmDenied.requireEnterpriseSession).not.toHaveBeenCalled();
    expect(crmDenied.searchEnterprises).not.toHaveBeenCalled();

    const enterpriseDenied = createHarness();
    enterpriseDenied.requireEnterpriseSession.mockRejectedValue(
      new ActionError("当前角色无权访问企业档案功能"),
    );

    await expect(
      searchSalesEnterpriseCandidates(
        { query: "测试企业" },
        enterpriseDenied.deps,
      ),
    ).rejects.toThrow("当前角色无权访问企业档案功能");
    expect(enterpriseDenied.searchEnterprises).not.toHaveBeenCalled();
  });

  it("单字符查询返回空结果且不检索企业或客户", async () => {
    const harness = createHarness();

    const result = await searchSalesEnterpriseCandidates(
      { query: " 企 " },
      harness.deps,
    );

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(harness.searchEnterprises).not.toHaveBeenCalled();
    expect(harness.findClients).not.toHaveBeenCalled();
  });

  it("按企业档案 ID 或 USCC 盲索引批量关联客户并返回安全状态", async () => {
    const harness = createHarness();
    const closedAt = new Date("2026-12-01T00:00:00.000Z");
    harness.findClients.mockResolvedValue([
      clientRow("c1", {
        enterpriseArchiveId: null,
        idNumberBlind: CLIENT_USCC_BLIND,
      }),
      clientRow("retired-client", {
        deletedAt: closedAt,
      }),
    ]);

    const result = await searchSalesEnterpriseCandidates(
      { query: " 测试企业有限公司 " },
      harness.deps,
    );

    expect(harness.searchEnterprises).toHaveBeenCalledWith({
      query: "测试企业有限公司",
      page: 1,
    });
    expect(harness.findClients).toHaveBeenCalledTimes(1);
    const findArgs = harness.findClients.mock.calls[0][0];
    expect(findArgs.where.OR).toEqual([
      {
        enterpriseArchiveId: {
          in: ["cmcrmarchive000000000001"],
        },
      },
      {
        idType: "USCC",
        idNumberBlind: {
          in: [CLIENT_USCC_BLIND],
        },
      },
    ]);
    expect(findArgs.select.salesLeads).toEqual({
      where: { closedAt: null },
      select: { id: true, ownerId: true, closedAt: true },
      take: 1,
    });
    expect(result.items[0]).toMatchObject({
      id: "cmcrmarchive000000000001",
      relation: { status: "REUSE", clientId: "c1" },
    });
  });

  it("兼容 Client 以身份域盲索引关联且无 enterpriseArchiveId 的企业", async () => {
    const harness = createHarness();
    const ownLeadId = "cmcrmlead000000000010";
    harness.findClients.mockResolvedValue([
      clientRow("client-from-uscc", {
        enterpriseArchiveId: null,
        idNumberBlind: blindIdNumber(
          normalizeIdNumber(FULL_USCC)!,
        ),
        salesLeads: [
          {
            id: ownLeadId,
            ownerId: USER_ID,
            closedAt: null,
          },
        ],
      }),
    ]);

    const result = await searchSalesEnterpriseCandidates(
      { query: "测试企业有限公司" },
      harness.deps,
    );

    expect(result.items[0].relation).toStrictEqual({
      status: "OWN_OPEN",
      clientId: "client-from-uscc",
      leadId: ownLeadId,
    });
  });

  it("不返回负责人 ID 或他人机会 ID", async () => {
    const harness = createHarness();
    const otherLeadId = "cmcrmlead000000000009";
    harness.searchEnterprises.mockResolvedValue({
      items: [
        enterpriseItem({
          ownerId: USER_ID,
          leadId: otherLeadId,
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 30,
      atLimit: false,
    });
    harness.findClients.mockResolvedValue([
      clientRow("c1", {
        salesLeads: [
          {
            id: otherLeadId,
            ownerId: OTHER_USER_ID,
            closedAt: null,
          },
        ],
      }),
    ]);

    const result = await searchSalesEnterpriseCandidates(
      { query: "测试企业有限公司" },
      harness.deps,
    );

    expect(result.items[0].relation).toStrictEqual({
      status: "OTHER_OPEN",
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("ownerId");
    expect(serialized).not.toContain(USER_ID);
    expect(serialized).not.toContain(OTHER_USER_ID);
    expect(serialized).not.toContain(otherLeadId);
  });

  it("预览重查双权限并只返回列明的公开企业字段", async () => {
    const harness = createHarness();
    harness.findEnterprise.mockResolvedValue({
      id: "cmcrmarchive000000000001",
      name: "测试企业有限公司",
      unifiedSocialCreditCodeEncrypted: "sealed-uscc",
      legalRepresentative: "张三",
      registrationStatus: "存续",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      registeredAddress: "深圳市南山区测试路 1 号",
      industry: "软件",
      deletedAt: null,
      notes: "TOP_SECRET_NOTE",
      contacts: [{ phone: "TOP_SECRET_CONTACT" }],
      matters: [{ id: "TOP_SECRET_MATTER" }],
      clients: [{ internalCode: "TOP_SECRET_CLIENT_LINK" }],
      phones: [{ last4: "0000" }],
    });
    harness.findClients.mockResolvedValue([clientRow("c1")]);

    const result = await previewSalesEnterpriseCandidate(
      "cmcrmarchive000000000001",
      harness.deps,
    );

    expect(harness.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(harness.requireEnterpriseSession).toHaveBeenCalledWith(
      "enterprise.read",
    );
    expect(result).toStrictEqual({
      id: "cmcrmarchive000000000001",
      name: "测试企业有限公司",
      unifiedSocialCreditCode: FULL_USCC,
      legalRepresentative: "张三",
      registrationStatus: "存续",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      registeredAddress: "深圳市南山区测试路 1 号",
      industry: "软件",
      maskedPrimaryPhone: "***0000",
      relation: { status: "REUSE", clientId: "c1" },
    });
    expect(
      harness.findClients.mock.calls[0][0].where.OR[1]
        .idNumberBlind.in,
    ).toEqual([CLIENT_USCC_BLIND]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("TOP_SECRET");
    expect(serialized).not.toContain("ownerId");
    expect(serialized).not.toContain("contacts");
    expect(serialized).not.toContain("matters");
    expect(serialized).not.toContain("linkedClients");

    const select = harness.findEnterprise.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("notes");
    expect(select).not.toHaveProperty("contacts");
    expect(select).not.toHaveProperty("matters");
    expect(select).not.toHaveProperty("clients");
    expect(select.phones.select).toEqual({ last4: true });
  });

  it("已删除企业预览抛出企业档案不存在", async () => {
    const harness = createHarness();
    harness.findEnterprise.mockResolvedValue({
      id: "cmcrmarchive000000000001",
      deletedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    await expect(
      previewSalesEnterpriseCandidate(
        "cmcrmarchive000000000001",
        harness.deps,
      ),
    ).rejects.toThrow("企业档案不存在");
    expect(harness.decryptUscc).not.toHaveBeenCalled();
    expect(harness.findClients).not.toHaveBeenCalled();
  });

  it("多个有效关联客户返回 MULTIPLE_CLIENTS", async () => {
    const harness = createHarness();
    harness.findEnterprise.mockResolvedValue({
      id: "cmcrmarchive000000000001",
      name: "测试企业有限公司",
      unifiedSocialCreditCodeEncrypted: "sealed-uscc",
      legalRepresentative: "张三",
      registrationStatus: "存续",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      registeredAddress: "深圳市南山区测试路 1 号",
      industry: "软件",
      deletedAt: null,
      phones: [],
    });
    harness.findClients.mockResolvedValue([
      clientRow("c1"),
      clientRow("c2", {
        enterpriseArchiveId: "cmcrmarchive000000000001",
        idNumberBlind: null,
        idType: "USCC",
      }),
    ]);

    const result = await previewSalesEnterpriseCandidate(
      "cmcrmarchive000000000001",
      harness.deps,
    );

    expect(result.relation).toStrictEqual({
      status: "MULTIPLE_CLIENTS",
    });
    expect(JSON.stringify(result)).not.toContain("c1");
    expect(JSON.stringify(result)).not.toContain("c2");
  });
});

describe("销售个人客户疑似重复检索", () => {
  it("要求 crm.write，空姓名和无效手机号均拒绝且不查询", async () => {
    const denied = createHarness();
    denied.requireCrmSession.mockRejectedValue(
      new ActionError("当前岗位无权执行客户经营操作"),
    );

    await expect(
      searchSalesIndividualDuplicates(
        { name: "", phone: "" },
        denied.deps,
      ),
    ).rejects.toThrow("当前岗位无权执行客户经营操作");
    expect(denied.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(denied.queryRaw).not.toHaveBeenCalled();
    expect(denied.auditStrict).not.toHaveBeenCalled();

    const invalid = createHarness();
    await expect(
      searchSalesIndividualDuplicates(
        { name: "  ", phone: "123" },
        invalid.deps,
      ),
    ).rejects.toThrow("请至少填写姓名或有效手机号");
    expect(invalid.transaction).not.toHaveBeenCalled();
    expect(invalid.transactionRaw).not.toHaveBeenCalled();
    expect(invalid.queryRaw).not.toHaveBeenCalled();
    expect(invalid.auditStrict).not.toHaveBeenCalled();
  });

  it.each([
    { label: "null", input: null },
    { label: "undefined", input: undefined },
    {
      label: "额外字段",
      input: { name: "张三", role: "SUPER_ADMIN" },
    },
    {
      label: "121 字符姓名",
      input: { name: "张".repeat(121) },
    },
    {
      label: "超长手机号",
      input: { phone: "1".repeat(31) },
    },
    {
      label: "非法手机号",
      input: { name: "张三", phone: "not-a-phone" },
    },
    {
      label: "10 位中国手机号",
      input: { name: "张三", phone: "1380000000" },
    },
    {
      label: "3-3-4 分组 10 位号码",
      input: { name: "张三", phone: "138 000 0000" },
    },
    {
      label: "+86 10 位中国手机号",
      input: { name: "张三", phone: "+86 138 000 0000" },
    },
    {
      label: "12 位中国手机号",
      input: { name: "张三", phone: "138000000000" },
    },
    {
      label: "无国际上下文的美国号码",
      input: { name: "张三", phone: "141555526710" },
    },
    {
      label: "ext 扩展号",
      input: { name: "张三", phone: "13800000000 ext123" },
    },
    {
      label: "转扩展号",
      input: { name: "张三", phone: "13800000000 转123" },
    },
    {
      label: "括号扩展号",
      input: { name: "张三", phone: "13800000000 (123)" },
    },
    {
      label: "连字符扩展号",
      input: { name: "张三", phone: "13800000000-123" },
    },
    {
      label: "NFKC 扩张后超长姓名",
      input: { name: "ﬃ".repeat(60) },
    },
    {
      label: "NFKC 扩张后超长姓名和有效手机",
      input: {
        name: "ﬃ".repeat(60),
        phone: "13800000000",
      },
    },
  ])(
    "个人查重 service 拒绝 $label，且不归一、不查库、不审计",
    async ({ input }) => {
      const harness = createHarness();
      const error = await Reflect.apply(
        searchSalesIndividualDuplicates,
        undefined,
        [input, harness.deps],
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ActionError);
      expect(error).toMatchObject({
        message: "请至少填写姓名或有效手机号",
        digest: "ACTION_ERROR:请至少填写姓名或有效手机号",
      });
      expect(harness.requireCrmSession).toHaveBeenCalledWith(
        "crm.write",
      );
      expect(harness.transaction).not.toHaveBeenCalled();
      expect(harness.transactionRaw).not.toHaveBeenCalled();
      expect(harness.queryRaw).not.toHaveBeenCalled();
      expect(harness.auditStrict).not.toHaveBeenCalled();
      expect(harness.individualPhoneAliases).not.toHaveBeenCalled();
      expect(harness.rateLimitStore.size).toBe(0);
    },
  );

  it("姓名归一化后为空但手机有效时按手机查重，不误拒", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([]);

    await expect(
      searchSalesIndividualDuplicates(
        {
          name: "\u200B\u2066",
          phone: "13800000000",
        },
        harness.deps,
      ),
    ).resolves.toEqual({ items: [] });

    expect(harness.auditStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          matchType: "PHONE",
        }),
      }),
    );
  });

  it("按用户和动作限流，超限不查库且窗口到期后恢复", async () => {
    const harness = createHarness();
    const windowStart = Date.parse("2026-12-05T00:00:00.000Z");
    harness.setNow(windowStart);

    for (let index = 0; index < INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX; index += 1) {
      await expect(
        searchSalesIndividualDuplicates(
          { name: `查询客户${index}` },
          harness.deps,
        ),
      ).resolves.toEqual({ items: [] });
    }
    expect(harness.queryRaw).toHaveBeenCalledTimes(
      INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX,
    );
    expect(harness.auditStrict).toHaveBeenCalledTimes(
      INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX,
    );
    expect([...harness.rateLimitStore.keys()]).toEqual([
      `${USER_ID}:searchSalesIndividualDuplicates`,
    ]);

    harness.setNow(windowStart + 1_000);
    const error = await searchSalesIndividualDuplicates(
      { name: "超限查询" },
      harness.deps,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ActionError);
    expect(error).toMatchObject({
      message: "查询过于频繁，请稍后再试",
      digest: "ACTION_ERROR:查询过于频繁，请稍后再试",
    });
    expect(harness.transaction).toHaveBeenCalledTimes(
      INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX,
    );
    expect(harness.queryRaw).toHaveBeenCalledTimes(
      INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX,
    );
    expect(harness.auditStrict).toHaveBeenCalledTimes(
      INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX,
    );

    harness.setNow(
      windowStart + INDIVIDUAL_DUPLICATE_RATE_LIMIT_WINDOW_MS,
    );
    await expect(
      searchSalesIndividualDuplicates(
        { name: "窗口恢复查询" },
        harness.deps,
      ),
    ).resolves.toEqual({ items: [] });
    expect(harness.queryRaw).toHaveBeenCalledTimes(
      INDIVIDUAL_DUPLICATE_RATE_LIMIT_MAX + 1,
    );
  });

  it("个人查重使用事务级参数化 statement_timeout", async () => {
    const harness = createHarness();

    await searchSalesIndividualDuplicates(
      { name: "张三" },
      harness.deps,
    );

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.transaction.mock.calls[0]?.[1]).toEqual({
      timeout: INDIVIDUAL_DUPLICATE_TRANSACTION_TIMEOUT_MS,
    });
    const timeoutCall = harness.transactionRaw.mock.calls[0]?.[0] as
      | { strings?: string[]; values?: unknown[] }
      | undefined;
    expect(timeoutCall?.strings?.join("")).toContain("set_config");
    expect(timeoutCall?.strings?.join("")).toContain(
      "statement_timeout",
    );
    expect(timeoutCall?.values).toContain(
      `${INDIVIDUAL_DUPLICATE_STATEMENT_TIMEOUT_MS}ms`,
    );
    expect(timeoutCall?.strings?.join("").toLowerCase()).toContain(
      "true",
    );
    expect(harness.transactionRaw).toHaveBeenCalledTimes(2);
    expect(harness.queryRaw).toHaveBeenCalledOnce();
  });

  it("仅姓名和电话同时语义命中时返回强疑似，并审计安全元数据", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: " \u202E张\u200B 三\u2066 ",
        phone: "138-0000-0000",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { name: "张\u200B三", phone: "+86 13800000000" },
      harness.deps,
    );

    expect(result.items[0]).toStrictEqual({
      id: "c1",
      matchStrength: "STRONG",
      displayName: "张 三",
      relation: { status: "REUSE", clientId: "c1" },
    });

    expect(harness.queryRaw).toHaveBeenCalledTimes(1);
    const query = harness.queryRaw.mock.calls[0][0] as {
      strings: readonly string[];
    };
    const querySql = query.strings.join(" ");
    expect(querySql).toContain('normalize(c."name", NFKC)');
    expect(querySql).toContain('normalize(c."phone", NFKC)');
    expect(querySql).toContain("regexp_replace(");
    expect(querySql).toContain('c."phone"');
    expect(querySql).toContain("'[^0-9]'");
    expect(querySql).not.toContain("LIMIT");
    expect(harness.findClients).toHaveBeenCalledWith({
      where: {
        id: { in: ["c1"] },
        type: "INDIVIDUAL",
        deletedAt: null,
      },
      select: expect.objectContaining({
        id: true,
        name: true,
        phone: true,
        updatedAt: true,
        deletedAt: true,
      }),
    });
    const findArgs = harness.findClients.mock.calls[0][0];
    expect(findArgs.select.salesLeads).toEqual({
      where: { closedAt: null },
      select: { id: true, ownerId: true, closedAt: true },
      take: 1,
    });
    expect(harness.auditStrict).toHaveBeenCalledWith({
      userId: USER_ID,
      action: "CRM_CUSTOMER_SEARCH",
      targetType: "Client",
      detail: {
        matchType: "NAME_AND_PHONE",
        resultCount: 1,
        matchedClientIds: ["c1"],
      },
    });
    const auditDetail = JSON.stringify(
      harness.auditStrict.mock.calls[0][0].detail,
    );
    expect(auditDetail).not.toContain("张");
    expect(auditDetail).not.toContain("13800000000");
  });

  it("SQL 假阳性不能挤掉较旧的真实强命中，并在内存排序后截断 10", async () => {
    const harness = createHarness();
    const phone = "13800000000";
    const candidateIds = [
      ...Array.from({ length: 10 }, (_, index) => `false-${index + 1}`),
      "true-strong",
    ];
    harness.queryRaw.mockResolvedValue(
      candidateIds.map((id) => ({ id })),
    );
    harness.findClients.mockResolvedValue([
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `false-${index + 1}`,
        name: "目标客户",
        phone: `${phone}-${index + 1}a`,
        updatedAt: new Date(
          `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        ),
        deletedAt: null,
        salesLeads: [],
      })),
      {
        id: "true-strong",
        name: "目标客户",
        phone,
        updatedAt: new Date("2025-01-01T00:00:00.000Z"),
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { name: "目标客户", phone },
      harness.deps,
    );

    expect(result.items).toHaveLength(10);
    expect(result.items[0]).toMatchObject({
      id: "true-strong",
      matchStrength: "STRONG",
    });
    expect(result.items.map((item) => item.id)).toEqual([
      "true-strong",
      "false-10",
      "false-9",
      "false-8",
      "false-7",
      "false-6",
      "false-5",
      "false-4",
      "false-3",
      "false-2",
    ]);
    expect(
      result.items.slice(1).every((item) => item.matchStrength === "WEAK"),
    ).toBe(true);
  });

  it("同强度同更新时间按客户 ID 升序稳定排序", async () => {
    const harness = createHarness();
    const updatedAt = new Date("2026-12-04T08:00:00.000Z");
    harness.queryRaw.mockResolvedValue([{ id: "b" }, { id: "a" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "b",
        name: "同名客户",
        phone: null,
        updatedAt,
        deletedAt: null,
        salesLeads: [],
      },
      {
        id: "a",
        name: "同名客户",
        phone: null,
        updatedAt,
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { name: "同名客户" },
      harness.deps,
    );

    expect(result.items.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("同名但电话不同时标记弱疑似并显示真实候选姓名", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: "张三",
        phone: "13900000000",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { name: "张三", phone: "13800000000" },
      harness.deps,
    );

    expect(result.items[0]).toStrictEqual({
      id: "c1",
      matchStrength: "WEAK",
      displayName: "张三",
      relation: { status: "REUSE", clientId: "c1" },
    });
    expect(harness.auditStrict.mock.calls[0][0].detail).toMatchObject({
      matchType: "NAME_AND_PHONE",
      resultCount: 1,
    });
  });

  it("个人查重 schema 归一化 3-4-4 分组主号码", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([]);

    await expect(
      searchSalesIndividualDuplicates(
        { name: "张三", phone: "138 0000 0000" },
        harness.deps,
      ),
    ).resolves.toEqual({ items: [] });

    expect(harness.individualPhoneAliases).toHaveBeenCalledWith(
      "13800000000",
    );
    expect(harness.rateLimitStore.size).toBe(1);
    expect(harness.queryRaw).toHaveBeenCalledOnce();
  });

  it("只有姓名命中时标记弱疑似并显示真实候选姓名", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: " 张三 ",
        phone: null,
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { name: "张\u200B三", phone: "" },
      harness.deps,
    );

    expect(result.items[0]).toStrictEqual({
      id: "c1",
      matchStrength: "WEAK",
      displayName: "张三",
      relation: { status: "REUSE", clientId: "c1" },
    });
    expect(harness.auditStrict.mock.calls[0][0].detail).toMatchObject({
      matchType: "NAME",
      resultCount: 1,
    });
  });

  it("只有电话命中时遮罩姓名并标记弱疑似", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: "李四",
        phone: "+86 (138) 0000-0000",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { phone: "138-0000-0000" },
      harness.deps,
    );

    expect(result.items[0]).toStrictEqual({
      id: "c1",
      matchStrength: "WEAK",
      displayName: "李*",
      relation: { status: "REUSE", clientId: "c1" },
    });
    expect(harness.auditStrict.mock.calls[0][0].detail).toMatchObject({
      matchType: "PHONE",
      resultCount: 1,
    });
  });

  it("国内座机的区号和 +86 省略前导 0 形式按同一号码匹配", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: "王五",
        phone: "+86 10 1234 5678",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { phone: "010-1234-5678" },
      harness.deps,
    );

    expect(result.items[0]).toMatchObject({
      id: "c1",
      matchStrength: "WEAK",
      displayName: "王*",
    });
    const query = harness.queryRaw.mock.calls[0][0] as {
      values: readonly unknown[];
    };
    expect(query.values).toContain("861012345678");
  });

  it("全角数字和分机存储按 normalizeEnterprisePhone 语义匹配", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: "赵六",
        phone: "１３８－００００－００００-１２３",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { phone: "13800000000" },
      harness.deps,
    );

    expect(result.items[0]).toMatchObject({
      id: "c1",
      matchStrength: "WEAK",
      displayName: "赵*",
    });
  });

  it("只加载数据库确认的候选 ID，内存复核后不泄露内部字段", async () => {
    const harness = createHarness();
    const otherLeadId = "cmcrmlead000000000099";
    harness.queryRaw.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: "张三",
        phone: "13800000000",
        deletedAt: null,
        notes: "TOP_SECRET_NOTE",
        idNumber: "TOP_SECRET_ID",
        salesLeads: [
          {
            id: otherLeadId,
            ownerId: OTHER_USER_ID,
            closedAt: null,
          },
        ],
      },
      {
        id: "c2",
        name: "李四",
        phone: "13900000000",
        deletedAt: null,
        salesLeads: [],
      },
    ]);

    const result = await searchSalesIndividualDuplicates(
      { name: "张三", phone: "13800000000" },
      harness.deps,
    );

    expect(result.items).toStrictEqual([
      {
        id: "c1",
        matchStrength: "STRONG",
        displayName: "张三",
        relation: { status: "OTHER_OPEN" },
      },
    ]);
    expect(harness.findClients.mock.calls[0][0].where.id).toEqual({
      in: ["c1", "c2"],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("13800000000");
    expect(serialized).not.toContain("TOP_SECRET");
    expect(serialized).not.toContain(OTHER_USER_ID);
    expect(serialized).not.toContain(otherLeadId);
  });

  it("严格审计写入失败时映射为统一检索错误且不返回结果", async () => {
    const harness = createHarness();
    harness.queryRaw.mockResolvedValue([{ id: "c1" }]);
    harness.findClients.mockResolvedValue([
      {
        id: "c1",
        name: "张三",
        phone: "13800000000",
        deletedAt: null,
        salesLeads: [],
      },
    ]);
    harness.auditStrict.mockRejectedValue(new Error("audit unavailable"));

    await expect(
      searchSalesIndividualDuplicates(
        { name: "张三", phone: "13800000000" },
        harness.deps,
      ),
    ).rejects.toMatchObject({
      name: "ActionError",
      message: "个人客户疑似重复检索失败",
    });
  });
});
