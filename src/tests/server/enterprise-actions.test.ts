// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import type { EnterpriseSearchResult } from "@/server/enterprise/search";
import {
  listEnterpriseImportBatches,
  searchEnterprises,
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

function createSearchHarness(input: {
  role?: string;
  results?: EnterpriseSearchResult[];
  archiveRows?: Array<{
    id: string;
    unifiedSocialCreditCodeEncrypted: string;
  }>;
  phoneRows?: Array<{ enterpriseId: string; last4: string }>;
  auditFailure?: boolean;
} = {}) {
  const results = input.results ?? [searchResult("e1", 1000)];
  const archiveRows =
    input.archiveRows ??
    results.map((result) => ({
      id: result.id,
      unifiedSocialCreditCodeEncrypted: `cipher-${result.id}`,
    }));
  const phoneRows = input.phoneRows ?? [];
  const archiveFindMany = vi.fn(async () => archiveRows);
  const phoneFindMany = vi.fn(async () => phoneRows);
  const search = vi.fn(async () => results);
  const decryptUscc = vi.fn(
    (ciphertext: string) =>
      ciphertext === "cipher-e1"
        ? "91440300MA5T000001"
        : `USCC-${ciphertext.replace("cipher-", "")}`,
  );
  const auditStrict = vi.fn(async () => {
    if (input.auditFailure) throw new Error("raw sql audit failure");
  });
  const deps: EnterpriseSearchActionDeps = {
    requireEnterpriseSession: requireFor(input.role ?? "PRINCIPAL_LAWYER"),
    searchEnterpriseArchives: search,
    db: {
      enterpriseArchive: { findMany: archiveFindMany },
      enterprisePhone: { findMany: phoneFindMany },
    },
    decryptUscc,
    auditStrict,
  };
  return {
    archiveFindMany,
    auditStrict,
    decryptUscc,
    deps,
    phoneFindMany,
    search,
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
    });
    expect(harness.search).not.toHaveBeenCalled();
    expect(harness.archiveFindMany).not.toHaveBeenCalled();
    expect(harness.auditStrict).not.toHaveBeenCalled();
  });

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
      harness.deps.db,
    );
  });

  it("拒绝非法 page、未知过滤器与超长过滤值", async () => {
    const harness = createSearchHarness();

    await expect(
      searchEnterprises({ query: "测试", page: 0 }, harness.deps),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      searchEnterprises(
        {
          query: "测试",
          filters: { unexpected: "x" } as never,
        },
        harness.deps,
      ),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      searchEnterprises(
        {
          query: "测试",
          filters: { industry: "x".repeat(101) },
        },
        harness.deps,
      ),
    ).rejects.toBeInstanceOf(Error);
    expect(harness.search).not.toHaveBeenCalled();
  });

  it("只切当前 Top30，page 2 自然为空但 total 保持真实", async () => {
    const results = Array.from({ length: 30 }, (_, index) =>
      searchResult(`e${index + 1}`, 1000 - index),
    );
    const harness = createSearchHarness({ results });

    const page2 = await searchEnterprises(
      { query: "测试企业", page: 2 },
      harness.deps,
    );

    expect(page2).toMatchObject({
      items: [],
      total: 30,
      page: 2,
      pageSize: 30,
    });
  });

  it("批量查询一次 archive 与一次 PRIMARY phone，并按 rank 投影最小 DTO", async () => {
    const harness = createSearchHarness({
      results: [
        searchResult("e2", 900),
        searchResult("e1", 1000),
      ],
      archiveRows: [
        {
          id: "e1",
          unifiedSocialCreditCodeEncrypted: "cipher-e1",
        },
        {
          id: "e2",
          unifiedSocialCreditCodeEncrypted: "cipher-e2",
        },
      ],
      phoneRows: [{ enterpriseId: "e1", last4: "0000" }],
    });

    const response = await searchEnterprises(
      { query: "测试企业" },
      harness.deps,
    );

    expect(harness.archiveFindMany).toHaveBeenCalledOnce();
    expect(harness.phoneFindMany).toHaveBeenCalledOnce();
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
        {
          id: "e1",
          unifiedSocialCreditCodeEncrypted: "cipher-e1",
        },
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

  it.each([
    ["91440300MA5T000001", "USCC"],
    ["13800000000", "PHONE"],
  ])("唯一精确命中 %s 时审计 matchType=%s 且不记录原值", async (query, matchType) => {
    const harness = createSearchHarness();

    await searchEnterprises({ query }, harness.deps);

    expect(harness.auditStrict).toHaveBeenCalledOnce();
    expect(harness.auditStrict).toHaveBeenCalledWith({
      userId: "user-1",
      action: "ENTERPRISE_SEARCH_EXACT",
      targetType: "EnterpriseArchive",
      targetId: "e1",
      detail: { matchType },
    });
    const auditPayload = JSON.stringify(
      (harness.auditStrict.mock.calls as unknown as Array<[unknown]>)[0]?.[0],
    );
    expect(auditPayload).not.toContain(query);
  });

  it("普通名称检索不写敏感精确审计", async () => {
    const harness = createSearchHarness();

    await searchEnterprises({ query: "测试企业" }, harness.deps);

    expect(harness.auditStrict).not.toHaveBeenCalled();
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
  });
});

const PII_PHONE = "13800000000";

describe("企业导入批次服务", () => {
  function createBatchHarness(role = "PRINCIPAL_LAWYER") {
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
      requireEnterpriseSession: requireFor(role),
      db: {
        enterpriseImportBatch: { findMany },
      },
      take: 50,
    };
    return { deps, findMany };
  }

  it("只接受 enterprise.import，read-only 角色拒绝", async () => {
    const readOnly = createBatchHarness("CLIENT_ADVISOR");

    await expect(
      listEnterpriseImportBatches(readOnly.deps),
    ).rejects.toThrow("无权访问企业档案");
    expect(readOnly.findMany).not.toHaveBeenCalled();
  });

  it("返回安全批次元数据且不返回 storagePath、hash 或原始 issues", async () => {
    const harness = createBatchHarness();

    const batches = await listEnterpriseImportBatches(harness.deps);

    expect(harness.deps.requireEnterpriseSession).toHaveBeenCalledWith(
      "enterprise.import",
    );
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
    ).rejects.toBeInstanceOf(Error);
    await expect(
      listEnterpriseImportBatches({ ...harness.deps, take: 101 }),
    ).rejects.toBeInstanceOf(Error);
    await expect(
      listEnterpriseImportBatches({ ...harness.deps, take: 1.5 }),
    ).rejects.toBeInstanceOf(Error);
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
