// @vitest-environment node
import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import {
  ENTERPRISE_DETAIL_TRANSACTION_TIMEOUT_MS,
  enterpriseDetailLockQuery,
  getEnterpriseArchive,
  type EnterpriseDetailRow,
  type EnterpriseDetailDeps,
} from "@/server/enterprise/detail";
import {
  requireEnterpriseSession,
  type EnterpriseSession,
} from "@/server/enterprise/access";

const NOW = new Date("2026-12-03T08:00:00.000Z");
const FULL_USCC = "91440300MA5T000001";
const CIPHERTEXT = "v1.ciphertext-must-not-leak";

function session(
  role: string,
  options: Partial<Omit<EnterpriseSession["user"], "id" | "role">> = {},
): EnterpriseSession {
  return {
    user: {
      id: "user-1",
      role,
      ...options,
    },
  };
}

function requireFor(role: string) {
  return vi.fn((permission: Parameters<typeof requireEnterpriseSession>[0]) =>
    requireEnterpriseSession(permission, {
      requireSession: async () => session(role),
    }),
  );
}

function renderSql(query: Prisma.Sql) {
  const sql = query as unknown as {
    strings: readonly string[];
    values: readonly unknown[];
  };
  return {
    text: sql.strings.join("?").replace(/\s+/g, " ").trim(),
    values: sql.values,
  };
}

function detailRow() {
  return {
    id: "enterprise-1",
    name: "测试科技有限公司",
    unifiedSocialCreditCodeEncrypted: CIPHERTEXT,
    legalRepresentative: "测试法人",
    registrationStatus: "存续",
    enterpriseType: "有限责任公司",
    registeredCapitalRaw: "1000万人民币",
    registeredCapitalAmount: { toString: () => "10000000.0000" },
    registeredCapitalCurrency: "CNY",
    registeredCapitalUnit: "万",
    paidCapitalRaw: "500万人民币",
    paidCapitalAmount: { toString: () => "5000000.0000" },
    paidCapitalCurrency: "CNY",
    paidCapitalUnit: "万",
    establishedAt: new Date("2020-01-02T00:00:00.000Z"),
    approvedAt: new Date("2026-01-02T00:00:00.000Z"),
    businessTermRaw: "2020-01-02 至 长期",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    registeredAddress: "注册地址",
    annualReportAddress: "年报地址",
    industry: "软件和信息技术服务业",
    insuredCount: 18,
    website: "https://example.test",
    businessScope: "软件开发与技术服务",
    updatedAt: NOW,
    formerNames: [
      { id: "former-1", name: "测试科技旧名有限公司" },
    ],
    identifiers: [
      {
        type: "TAXPAYER_ID",
        label: null,
        last4: "0001",
      },
    ],
    phones: [
      {
        id: "phone-1",
        kind: "PRIMARY",
        last4: "0000",
        verifiedAt: NOW,
        isSourceManaged: false,
      },
    ],
    emails: [
      {
        id: "email-1",
        kind: "OTHER",
        last4: "ecom",
        verifiedAt: null,
        isSourceManaged: true,
      },
    ],
  };
}

function createDetailHarness(input: {
  role?: string;
  session?: EnterpriseSession;
  row?: ReturnType<typeof detailRow> | null;
  locked?: boolean;
  auditFailure?: boolean;
  clients?: Array<{ id: string; name: string }>;
} = {}) {
  const events: string[] = [];
  const transactionOptions: unknown[] = [];
  const rawLock = vi.fn(async () => {
    events.push("lock");
    return input.locked === false
      ? []
      : [{ id: "enterprise-1", deletedAt: null }];
  });
  const findFirst = vi.fn(
    async (_args: unknown): Promise<EnterpriseDetailRow | null> => {
      void _args;
      events.push("detail");
      return Object.hasOwn(input, "row") ? input.row ?? null : detailRow();
    },
  );
  const findClients = vi.fn(async (_args: unknown) => {
    void _args;
    events.push("clients");
    return input.clients ?? [
      { id: "client-1", name: "已关联客户有限公司" },
    ];
  });
  const tx = {
    $queryRaw: rawLock,
    enterpriseArchive: { findFirst },
    client: { findMany: findClients },
  } as unknown as Prisma.TransactionClient;
  const transaction = vi.fn(
    async (
      callback: (client: Prisma.TransactionClient) => Promise<unknown>,
      options?: unknown,
    ) => {
      transactionOptions.push(options);
      events.push("tx:start");
      try {
        const result = await callback(tx);
        events.push("tx:commit");
        return result;
      } catch (error) {
        events.push("tx:rollback");
        throw error;
      }
    },
  );
  const decryptUscc = vi.fn(() => FULL_USCC);
  const auditTx = vi.fn(
    async (auditTxClient: Prisma.TransactionClient) => {
      void auditTxClient;
      events.push("audit");
      if (input.auditFailure) throw new Error("raw database path");
    },
  );
  const deps: EnterpriseDetailDeps = {
    requireEnterpriseSession: input.session
      ? vi.fn(async () => input.session!)
      : requireFor(input.role ?? "PRINCIPAL_LAWYER"),
    db: { $transaction: transaction } as EnterpriseDetailDeps["db"],
    decryptUscc,
    auditTx,
  };
  return {
    auditTx,
    decryptUscc,
    deps,
    events,
    findClients,
    findFirst,
    rawLock,
    transaction,
    transactionOptions,
    tx,
  };
}

describe("企业档案详情", () => {
  it("客户顾问不查询客户；合伙人按客户可见规则返回关联客户", async () => {
    const advisor = createDetailHarness({ role: "CLIENT_ADVISOR" });
    const principal = createDetailHarness({ role: "PRINCIPAL_LAWYER" });

    const advisorDetail = await getEnterpriseArchive(
      " enterprise-1 ",
      advisor.deps,
    );
    const principalDetail = await getEnterpriseArchive(
      "enterprise-1",
      principal.deps,
    );

    expect(advisor.deps.requireEnterpriseSession).toHaveBeenCalledWith(
      "enterprise.read",
    );
    expect(advisorDetail.linkedClients).toEqual([]);
    expect(advisor.findClients).not.toHaveBeenCalled();
    expect(principalDetail.linkedClients).toEqual([
      { id: "client-1", name: "已关联客户有限公司" },
    ]);
    expect(principal.findClients).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          enterpriseArchiveId: "enterprise-1",
          deletedAt: null,
          AND: [{}],
        },
        take: 100,
      }),
    );
  });

  it("普通律师只返回本人案件可见的未删除客户", async () => {
    const harness = createDetailHarness({
      role: "LAWYER",
      session: session("LAWYER"),
      clients: [
        { id: "client-own", name: "本人客户有限公司" },
      ],
    });

    const detail = await getEnterpriseArchive("enterprise-1", harness.deps);

    expect(detail.linkedClients).toEqual([
      { id: "client-own", name: "本人客户有限公司" },
    ]);
    const query = harness.findClients.mock.calls[0]?.[0] as {
      where: {
        deletedAt: string;
        AND: Array<{
          OR?: unknown[];
        }>;
      };
      take: number;
    };
    expect(query.where.deletedAt).toBeNull();
    expect(query.take).toBe(100);
    expect(query.where.AND[0].OR).toEqual([
      {
        matters: {
          some: {
            deletedAt: null,
            OR: [
              { ownerId: "user-1" },
              { members: { some: { userId: "user-1" } } },
            ],
          },
        },
      },
      {
        intakes: {
          some: {
            OR: [
              { createdById: "user-1" },
              { ownerUserId: "user-1" },
              { coUserIds: { has: "user-1" } },
            ],
          },
        },
      },
    ]);
  });

  it("自定义角色没有 clients.read 时不查询关联客户", async () => {
    const harness = createDetailHarness({
      role: "CUSTOM",
      session: {
        user: {
          id: "user-1",
          role: "CUSTOM",
          rolePermissions: [
            { permissionKey: "enterprise.read", scope: "ALL" },
          ],
        },
      },
    });

    const detail = await getEnterpriseArchive("enterprise-1", harness.deps);

    expect(detail.linkedClients).toEqual([]);
    expect(harness.findClients).not.toHaveBeenCalled();
  });

  it("普通律师没有企业读取权限时拒绝且不查询", async () => {
    const harness = createDetailHarness({ role: "LAWYER" });

    await expect(
      getEnterpriseArchive("enterprise-1", harness.deps),
    ).rejects.toThrow("无权访问企业档案");
    expect(harness.transaction).not.toHaveBeenCalled();
    expect(harness.findFirst).not.toHaveBeenCalled();
  });

  it("软删除和不存在统一返回不存在", async () => {
    const harness = createDetailHarness({ locked: false });

    await expect(
      getEnterpriseArchive("enterprise-1", harness.deps),
    ).rejects.toThrow("企业档案不存在");
    expect(harness.rawLock).toHaveBeenCalledOnce();
    expect(harness.findFirst).not.toHaveBeenCalled();
  });

  it("详情锁定 SQL 参数化 id，仅取 id/deletedAt 并 FOR SHARE", () => {
    const rendered = renderSql(enterpriseDetailLockQuery("enterprise-1"));

    expect(rendered.values).toEqual(["enterprise-1"]);
    expect(rendered.text).not.toContain("enterprise-1");
    expect(rendered.text).toContain(
      'SELECT "id", "deletedAt" FROM "EnterpriseArchive"',
    );
    expect(rendered.text).toContain('"deletedAt" IS NULL FOR SHARE');
  });

  it("返回完整解密 USCC 和业务字段，但不返回密文/盲索引/联系明文", async () => {
    const harness = createDetailHarness();

    const detail = await getEnterpriseArchive("enterprise-1", harness.deps);

    expect(detail).toMatchObject({
      id: "enterprise-1",
      name: "测试科技有限公司",
      unifiedSocialCreditCode: FULL_USCC,
      legalRepresentative: "测试法人",
      registrationStatus: "存续",
      enterpriseType: "有限责任公司",
      registeredCapital: {
        raw: "1000万人民币",
        amount: "10000000.0000",
        currency: "CNY",
        unit: "万",
      },
      paidCapital: {
        raw: "500万人民币",
        amount: "5000000.0000",
        currency: "CNY",
        unit: "万",
      },
      registeredAddress: "注册地址",
      annualReportAddress: "年报地址",
      businessScope: "软件开发与技术服务",
      identifiers: [
        {
          type: "TAXPAYER_ID",
          label: null,
          last4: "0001",
          maskedValue: "***0001",
        },
      ],
      phones: [
        {
          id: "phone-1",
          kind: "PRIMARY",
          maskedValue: "***0000",
          last4: "0000",
        },
      ],
      emails: [
        {
          id: "email-1",
          kind: "OTHER",
          maskedValue: "***ecom",
          last4: "ecom",
        },
      ],
      linkedClients: [
        { id: "client-1", name: "已关联客户有限公司" },
      ],
      salesLeads: [],
    });
    expect(detail).not.toHaveProperty("notes");
    expect("notes" in detail).toBe(false);
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain(CIPHERTEXT);
    expect(serialized).not.toContain("encryptedValue");
    expect(serialized).not.toContain("blindIndex");
    expect(serialized).not.toContain("domain");
    expect(serialized).not.toContain("13800000000");
    const select = (
      harness.findFirst.mock.calls[0]?.[0] as {
        select: Record<string, unknown>;
      }
    ).select;
    expect(select).not.toHaveProperty("notes");
    for (const relation of [
      "formerNames",
      "identifiers",
      "phones",
      "emails",
    ]) {
      expect(select[relation]).toMatchObject({ take: 100 });
    }
    expect(select).not.toHaveProperty("clients");
  });

  it("详情严格审计使用空对象 detail，且不写 PII", async () => {
    const harness = createDetailHarness();

    await getEnterpriseArchive("enterprise-1", harness.deps);

    expect(harness.auditTx).toHaveBeenCalledOnce();
    expect(harness.auditTx).toHaveBeenCalledWith(harness.tx, {
      userId: "user-1",
      action: "ENTERPRISE_DETAIL_OPEN",
      targetType: "EnterpriseArchive",
      targetId: "enterprise-1",
      detail: {},
    });
    const payload = JSON.stringify(
      (harness.auditTx.mock.calls as unknown as Array<[unknown, unknown]>)[0]?.[1],
    );
    expect(payload).not.toContain(FULL_USCC);
    expect(payload).not.toContain(CIPHERTEXT);
    expect(payload).not.toContain("13800000000");
    expect(harness.events).toEqual([
      "tx:start",
      "lock",
      "detail",
      "clients",
      "audit",
      "tx:commit",
    ]);
    expect(harness.transactionOptions).toEqual([
      { timeout: ENTERPRISE_DETAIL_TRANSACTION_TIMEOUT_MS },
    ]);
  });

  it("严格审计失败时不返回详情，也不泄露底层错误", async () => {
    const harness = createDetailHarness({ auditFailure: true });

    const failure = await getEnterpriseArchive(
      "enterprise-1",
      harness.deps,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业档案读取失败");
    expect((failure as Error).message).not.toContain("raw database");
    expect((failure as Error).message).not.toContain(FULL_USCC);
    expect(harness.events).toEqual([
      "tx:start",
      "lock",
      "detail",
      "clients",
      "audit",
      "tx:rollback",
    ]);
  });

  it("最终 detail schema 校验失败时不写审计", async () => {
    const malformed = detailRow();
    malformed.phones[0].kind = 1 as unknown as string;
    const harness = createDetailHarness({ row: malformed });

    await expect(
      getEnterpriseArchive("enterprise-1", harness.deps),
    ).rejects.toThrow("企业档案读取失败");
    expect(harness.auditTx).not.toHaveBeenCalled();
    expect(harness.events.at(-1)).toBe("tx:rollback");
  });

  it("id 经 NFKC trim，空值和超长值被 Zod 拒绝", async () => {
    const harness = createDetailHarness();

    await getEnterpriseArchive("　enterprise-1　", harness.deps);
    expect(harness.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "enterprise-1", deletedAt: null } }),
    );
    await expect(
      getEnterpriseArchive("   ", harness.deps),
    ).rejects.toThrow("企业档案编号无效");
    await expect(
      getEnterpriseArchive("x".repeat(101), harness.deps),
    ).rejects.toThrow("企业档案编号无效");
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it("详情首查数据库异常返回通用错误", async () => {
    const harness = createDetailHarness();
    harness.findFirst.mockRejectedValueOnce(
      new Error("SELECT encryptedValue FROM secret"),
    );

    const failure = await getEnterpriseArchive(
      "enterprise-1",
      harness.deps,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业档案读取失败");
    expect((failure as Error).message).not.toContain("encryptedValue");
  });
});
