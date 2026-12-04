// @vitest-environment node
import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import type { EnterpriseSearchResult } from "@/server/enterprise/search";
import {
  listEnterpriseImportBatches,
  searchEnterprises,
  ENTERPRISE_SEARCH_SNAPSHOT_TIMEOUT_MS,
  type EnterpriseSearchActionDeps,
  type EnterpriseImportBatchDatabase,
} from "@/server/enterprise/actions";
import { requireEnterpriseSession } from "@/server/enterprise/access";

const NOW = new Date("2026-12-03T08:00:00.000Z");

function session(role: string) {
  return {
    user: {
      id: "user-1",
      role,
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

function searchResult(
  id: string,
  rank: number,
  overrides: Partial<EnterpriseSearchResult> = {},
): EnterpriseSearchResult {
  return {
    id,
    name: `测试企业${id}`,
    unifiedSocialCreditCodeLast4: `L${rank}`,
    legalRepresentative: "测试法人",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    industry: "软件和信息技术服务业",
    updatedAt: NOW,
    rank,
    ...overrides,
  };
}

function archiveRow(
  result: EnterpriseSearchResult,
  encrypted = `cipher-${result.id}`,
) {
  return {
    id: result.id,
    name: result.name,
    unifiedSocialCreditCodeEncrypted: encrypted,
    legalRepresentative: result.legalRepresentative,
    registrationStatus: result.registrationStatus,
    province: result.province,
    city: result.city,
    district: result.district,
    industry: result.industry,
    updatedAt: result.updatedAt,
    deletedAt: null,
  };
}

function createSearchHarness(input: {
  role?: string;
  results?: EnterpriseSearchResult[];
  archiveRows?: Array<{
    id: string;
    name: string;
    unifiedSocialCreditCodeEncrypted: string;
    legalRepresentative: string | null;
    registrationStatus: string | null;
    province: string | null;
    city: string | null;
    district: string | null;
    industry: string | null;
    updatedAt: Date;
    deletedAt: Date | null;
  }>;
  phoneRows?: Array<{ enterpriseId: string; last4: string }>;
  auditFailure?: boolean;
} = {}) {
  const results = input.results ?? [searchResult("e1", 1000)];
  const archiveRows =
    input.archiveRows ??
    results.map((result) => ({
      id: result.id,
      name: result.name,
      unifiedSocialCreditCodeEncrypted: `cipher-${result.id}`,
      legalRepresentative: result.legalRepresentative,
      registrationStatus: result.registrationStatus,
      province: result.province,
      city: result.city,
      district: result.district,
      industry: result.industry,
      updatedAt: result.updatedAt,
      deletedAt: null,
    }));
  const phoneRows = input.phoneRows ?? [];
  const events: string[] = [];
  const transactionOptions: unknown[] = [];
  const archiveFindMany = vi.fn(async () => {
    events.push("archive");
    return archiveRows;
  });
  const phoneFindMany = vi.fn(async () => {
    events.push("phone");
    return phoneRows;
  });
  const flatQueryRaw = vi.fn(async () => {
    events.push("flat:query");
    return [{ ok: 1 }];
  });
  const tx = {
    $queryRaw: flatQueryRaw,
    enterpriseArchive: { findMany: archiveFindMany },
    enterpriseIdentifier: { findMany: vi.fn(async () => []) },
    enterprisePhone: { findMany: phoneFindMany },
    enterpriseEmail: { findMany: vi.fn(async () => []) },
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
  const search = vi.fn(
    async (
      _query: string,
      _options: unknown,
      searchDb: { $transaction: (callback: (client: Prisma.TransactionClient) => Promise<unknown>) => Promise<unknown> },
    ) => {
      events.push("search");
      await searchDb.$transaction(async (flatTx) => {
        events.push("flat:tx");
        await flatTx.$queryRaw(Prisma.sql`SELECT 1`);
      });
      return results;
    },
  );
  const decryptUscc = vi.fn(
    (ciphertext: string) =>
      ciphertext === "cipher-e1"
        ? "91440300MA5T000001"
        : `USCC-${ciphertext.replace("cipher-", "")}`,
  );
  const auditTx = vi.fn(
    async (
      auditTxClient: Prisma.TransactionClient,
      _params: unknown,
    ) => {
      void auditTxClient;
      void _params;
      events.push("audit");
      if (input.auditFailure) throw new Error("raw sql audit failure");
    },
  );
  const deps: EnterpriseSearchActionDeps = {
    requireEnterpriseSession: requireFor(input.role ?? "PRINCIPAL_LAWYER"),
    searchEnterpriseArchives: search,
    db: {
      $transaction: transaction,
    } as EnterpriseSearchActionDeps["db"],
    decryptUscc,
    auditTx,
  };
  return {
    archiveFindMany,
    auditTx,
    decryptUscc,
    deps,
    events,
    phoneFindMany,
    flatQueryRaw,
    search,
    transaction,
    transactionOptions,
    tx,
  };
}

describe("企业搜索服务", () => {
  it("要求 enterprise.read，并允许客户顾问与合伙人", async () => {
    for (const role of ["CLIENT_ADVISOR", "PRINCIPAL_LAWYER"]) {
      const harness = createSearchHarness({ role });
      await expect(
        searchEnterprises({ query: "测试企业" }, harness.deps),
      ).resolves.toMatchObject({ total: 1 });
      expect(harness.deps.requireEnterpriseSession).toHaveBeenCalledWith(
        "enterprise.read",
      );
    }
  });

  it("普通律师没有企业读取权限时拒绝且不调用搜索", async () => {
    const harness = createSearchHarness({ role: "LAWYER" });

    await expect(
      searchEnterprises({ query: "测试企业" }, harness.deps),
    ).rejects.toThrow("无权访问企业档案");
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("空查询在 NFKC trim 后返回空页，不访问数据库或审计", async () => {
    const harness = createSearchHarness();

    await expect(
      searchEnterprises(
        { query: "　  ", filters: { status: "　" } },
        harness.deps,
      ),
    ).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 30,
      atLimit: false,
    });
    expect(harness.search).not.toHaveBeenCalled();
    expect(harness.transaction).not.toHaveBeenCalled();
    expect(harness.archiveFindMany).not.toHaveBeenCalled();
    expect(harness.auditTx).not.toHaveBeenCalled();
  });

  it("无关键词但存在有效筛选时允许浏览档案并映射筛选字段", async () => {
    const harness = createSearchHarness({
      results: [searchResult("e1", 0, { registrationStatus: "开业" })],
    });

    const response = await searchEnterprises(
      {
        query: "  ",
        filters: {
          status: " 开业 ",
          province: " 湖北省 ",
          city: " 武汉市 ",
        },
      },
      harness.deps,
    );

    expect(response.total).toBe(1);
    expect(harness.search).toHaveBeenCalledWith(
      "",
      {
        filters: {
          registrationStatus: "开业",
          industry: undefined,
          province: "湖北省",
          city: "武汉市",
          district: undefined,
        },
      },
      expect.anything(),
    );
  });

  it.each(["企", "１"])(
    "少于 2 个 Unicode 字符的查询 %s 返回空页且不进入事务",
    async (query) => {
      const harness = createSearchHarness();

      await expect(
        searchEnterprises({ query }, harness.deps),
      ).resolves.toEqual({
        items: [],
        total: 0,
        page: 1,
        pageSize: 30,
        atLimit: false,
      });
      expect(harness.search).not.toHaveBeenCalled();
      expect(harness.transaction).not.toHaveBeenCalled();
      expect(harness.auditTx).not.toHaveBeenCalled();
    },
  );

  it("query 与过滤器先 NFKC trim，status 映射为 registrationStatus", async () => {
    const harness = createSearchHarness({
      results: [searchResult("e1", 800)],
    });

    await searchEnterprises(
      {
        query: "  ＡＢＣ  ",
        page: 1,
        filters: {
          status: " 存续 ",
          industry: " 软件 ",
          province: " 广东 ",
          city: " 深圳 ",
          district: " 南山 ",
        },
      },
      harness.deps,
    );

    expect(harness.search).toHaveBeenCalledWith(
      "ABC",
      {
        filters: {
          registrationStatus: "存续",
          industry: "软件",
          province: "广东",
          city: "深圳",
          district: "南山",
        },
      },
      expect.objectContaining({
        enterpriseArchive: expect.objectContaining({
          findMany: harness.archiveFindMany,
        }),
        enterpriseIdentifier: expect.anything(),
        enterprisePhone: expect.objectContaining({
          findMany: harness.phoneFindMany,
        }),
        enterpriseEmail: expect.anything(),
        $queryRaw: expect.any(Function),
        $transaction: expect.any(Function),
      }),
    );
  });

  it("拒绝 page>1、未知过滤器与超长过滤值，并映射稳定 ActionError", async () => {
    const harness = createSearchHarness();

    await expect(
      searchEnterprises(
        { query: "测试", page: 2 } as never,
        harness.deps,
      ),
    ).rejects.toThrow("企业档案查询条件无效");
    await expect(
      searchEnterprises(
        {
          query: "测试",
          filters: { unexpected: "x" } as never,
        },
        harness.deps,
      ),
    ).rejects.toThrow("企业档案查询条件无效");
    await expect(
      searchEnterprises(
        {
          query: "测试",
          filters: { industry: "x".repeat(101) },
        },
        harness.deps,
      ),
    ).rejects.toThrow("企业档案查询条件无效");
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("底层返回达到 30 条时标记 atLimit，total 始终是本次快照可见数", async () => {
    const results = Array.from({ length: 30 }, (_, index) =>
      searchResult(`e${index + 1}`, 1000 - index),
    );
    const harness = createSearchHarness({ results });

    const response = await searchEnterprises(
      { query: "测试企业" },
      harness.deps,
    );

    expect(response).toMatchObject({
      total: 30,
      page: 1,
      pageSize: 30,
      atLimit: true,
    });
    expect(response.items).toHaveLength(30);
  });

  it("批量查询一次 archive 与一次 PRIMARY phone，并按 rank 投影最小 DTO", async () => {
    const harness = createSearchHarness({
      results: [
        searchResult("e2", 900),
        searchResult("e1", 1000),
      ],
      archiveRows: [
        archiveRow(searchResult("e1", 1000)),
        archiveRow(searchResult("e2", 900)),
      ],
      phoneRows: [{ enterpriseId: "e1", last4: "0000" }],
    });

    const response = await searchEnterprises(
      { query: "测试企业" },
      harness.deps,
    );

    expect(harness.archiveFindMany).toHaveBeenCalledOnce();
    expect(harness.phoneFindMany).toHaveBeenCalledOnce();
    expect(harness.flatQueryRaw).toHaveBeenCalledOnce();
    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.events).toEqual([
      "tx:start",
      "search",
      "flat:tx",
      "flat:query",
      "archive",
      "phone",
      "tx:commit",
    ]);
    expect(response.atLimit).toBe(false);
    expect(response.items.map((item) => item.id)).toEqual(["e2", "e1"]);
    expect(response.items[1].maskedPrimaryPhone).toBe("***0000");
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain("businessScope");
    expect(serialized).not.toContain("registeredAddress");
    expect(serialized).not.toContain("encryptedValue");
    expect(serialized).not.toContain("blindIndex");
    expect(serialized).not.toContain("domain");
    expect(serialized).not.toContain(PII_PHONE);
  });

  it("搜索后已软删或不再存在的企业从结果与 total 中剔除", async () => {
    const harness = createSearchHarness({
      results: [
        searchResult("e2", 900),
        searchResult("e1", 1000),
      ],
      archiveRows: [
        archiveRow(searchResult("e1", 1000)),
      ],
    });

    const response = await searchEnterprises(
      { query: "测试企业" },
      harness.deps,
    );

    expect(response.items.map((item) => item.id)).toEqual(["e1"]);
    expect(response.total).toBe(1);
    expect(harness.archiveFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["e2", "e1"] }, deletedAt: null },
      }),
    );
  });

  it("Task9 搜索先执行，随后使用 RepeatableRead 5s 快照且无行锁", async () => {
    const harness = createSearchHarness();

    await searchEnterprises({ query: "测试企业" }, harness.deps);

    expect(harness.events.indexOf("tx:start")).toBeLessThan(
      harness.events.indexOf("search"),
    );
    expect(harness.events).not.toContain("lock");
    expect(harness.transactionOptions).toEqual([
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: ENTERPRISE_SEARCH_SNAPSHOT_TIMEOUT_MS,
      },
    ]);
  });

  it.each([
    ["91440300MA5T000001", "USCC"],
    ["13800000000", "PHONE"],
  ])("唯一精确命中 %s 时审计 matchType=%s 且不记录原值", async (query, matchType) => {
    const harness = createSearchHarness();

    await searchEnterprises({ query }, harness.deps);

    expect(harness.auditTx).toHaveBeenCalledOnce();
    expect(harness.auditTx).toHaveBeenCalledWith(harness.tx, {
      userId: "user-1",
      action: "ENTERPRISE_SEARCH_EXACT",
      targetType: "EnterpriseArchive",
      targetId: "e1",
      detail: { matchType },
    });
    const auditPayload = JSON.stringify(
      (harness.auditTx.mock.calls as unknown as Array<[unknown, unknown]>)[0]?.[1],
    );
    expect(auditPayload).not.toContain(query);
    expect(harness.events).toEqual([
      "tx:start",
      "search",
      "flat:tx",
      "flat:query",
      "archive",
      "phone",
      "audit",
      "tx:commit",
    ]);
  });

  it("普通名称检索不写敏感精确审计", async () => {
    const harness = createSearchHarness();

    await searchEnterprises({ query: "测试企业" }, harness.deps);

    expect(harness.auditTx).not.toHaveBeenCalled();
  });

  it("精确审计失败时不返回唯一敏感结果且错误不含查询值", async () => {
    const harness = createSearchHarness({ auditFailure: true });
    const query = "91440300MA5T000001";

    const failure = await searchEnterprises(
      { query },
      harness.deps,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业档案检索失败");
    expect((failure as Error).message).not.toContain(query);
    expect((failure as Error).message).not.toContain("raw sql");
    expect(harness.events).toEqual([
      "tx:start",
      "search",
      "flat:tx",
      "flat:query",
      "archive",
      "phone",
      "audit",
      "tx:rollback",
    ]);
  });

  it("最终 response schema 校验失败时不写审计并回滚", async () => {
    const harness = createSearchHarness({
      results: [
        searchResult("e1", 1000, {
          updatedAt: "not-a-date" as unknown as Date,
        }),
      ],
    });

    await expect(
      searchEnterprises(
        { query: "91440300MA5T000001" },
        harness.deps,
      ),
    ).rejects.toThrow("企业档案检索失败");
    expect(harness.auditTx).not.toHaveBeenCalled();
    expect(harness.events.at(-1)).toBe("tx:rollback");
  });
});

const PII_PHONE = "13800000000";

describe("企业导入批次服务", () => {
  function requireImportAdmin() {
    return vi.fn(async () => ({
      user: {
        id: "admin-1",
        role: "CUSTOM",
        systemRole: "SUPER_ADMIN",
      },
    }));
  }

  function createBatchHarness() {
    const findMany = vi.fn(
      async (
        _args: Parameters<
          EnterpriseImportBatchDatabase["enterpriseImportBatch"]["findMany"]
        >[0],
      ) => {
        void _args;
        return [{
          id: "batch-1",
          fileName: "企业导出.xlsx",
          status: "COMPLETED",
          totalRows: 10,
          insertedRows: 7,
          updatedRows: 2,
          skippedRows: 1,
          failedRows: 0,
          errorSummary: {
            conflictCount: 2,
            issues: [{ reason: "SECRET_INTERNAL_PATH" }],
          },
          startedAt: NOW,
          completedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        }];
      },
    );
    const deps = {
      requireEnterpriseImportAdmin: requireImportAdmin(),
      db: {
        enterpriseImportBatch: { findMany },
      },
      take: 50,
    };
    return { deps, findMany };
  }

  it("统一导入守卫拒绝时不读取数据库", async () => {
    const findMany = vi.fn();
    const requireEnterpriseImportAdmin = vi.fn(async () => {
      throw new ActionError("仅系统超级管理员可导入企业档案");
    });

    await expect(
      listEnterpriseImportBatches({
        requireEnterpriseImportAdmin,
        db: {
          enterpriseImportBatch: { findMany },
        },
      }),
    ).rejects.toThrow("仅系统超级管理员可导入企业档案");
    expect(findMany).not.toHaveBeenCalled();
  });

  it("返回安全批次元数据且不返回 storagePath、hash 或原始 issues", async () => {
    const harness = createBatchHarness();

    const batches = await listEnterpriseImportBatches(harness.deps);

    expect(harness.deps.requireEnterpriseImportAdmin).toHaveBeenCalledOnce();
    expect(batches).toEqual([
      {
        id: "batch-1",
        fileName: "企业导出.xlsx",
        status: "COMPLETED",
        counts: {
          total: 10,
          inserted: 7,
          updated: 2,
          skipped: 1,
          failed: 0,
        },
        times: {
          startedAt: NOW,
          completedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        },
        errorSummary: {
          present: true,
          conflictCount: 2,
        },
      },
    ]);
    expect(harness.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 50,
      }),
    );
    const selected = JSON.stringify(
      (harness.findMany.mock.calls as unknown as Array<[unknown]>)[0]?.[0],
    );
    expect(selected).not.toContain("storagePath");
    expect(selected).not.toContain("fileSha256");
    expect(JSON.stringify(batches)).not.toContain("SECRET_INTERNAL_PATH");
  });

  it("take 默认 50，允许 1..100，越界或非整数走 Zod 拒绝", async () => {
    const harness = createBatchHarness();

    await listEnterpriseImportBatches({ ...harness.deps, take: undefined });
    await listEnterpriseImportBatches({ ...harness.deps, take: 100 });
    await expect(
      listEnterpriseImportBatches({ ...harness.deps, take: 0 }),
    ).rejects.toThrow("企业导入批次参数无效");
    await expect(
      listEnterpriseImportBatches({ ...harness.deps, take: 101 }),
    ).rejects.toThrow("企业导入批次参数无效");
    await expect(
      listEnterpriseImportBatches({ ...harness.deps, take: 1.5 }),
    ).rejects.toThrow("企业导入批次参数无效");
    expect(harness.findMany.mock.calls[0]?.[0]).toMatchObject({ take: 50 });
    expect(harness.findMany.mock.calls[1]?.[0]).toMatchObject({ take: 100 });
  });

  it("批次数据库异常返回通用错误，不泄露 SQL 或内部路径", async () => {
    const harness = createBatchHarness();
    harness.findMany.mockRejectedValueOnce(
      new Error("SELECT storagePath FROM secret"),
    );

    const failure = await listEnterpriseImportBatches(harness.deps).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业导入批次读取失败");
    expect((failure as Error).message).not.toContain("storagePath");
  });
});
