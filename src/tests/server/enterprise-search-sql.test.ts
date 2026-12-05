// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  blindEnterpriseContact,
  blindEnterpriseIdentifier,
  blindEnterpriseUscc,
  MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH,
} from "@/lib/enterprise/contact-crypto";
import {
  boundEnterpriseSearchQuery,
  buildEnterpriseLegalRepresentativeCandidateQuery,
  buildEnterpriseNameCandidateQuery,
  ENTERPRISE_CANDIDATE_BRANCH_LIMIT,
  escapeEnterpriseLikePattern,
  LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
  searchEnterpriseArchives,
  TWO_CHARACTER_SEARCH_STATEMENT_TIMEOUT_MS,
  TWO_CHARACTER_SEARCH_TRANSACTION_TIMEOUT_MS,
  type EnterpriseSearchDatabase,
} from "@/server/enterprise/search";

const summary = {
  id: "enterprise-1",
  name: "上海示例科技有限公司",
  unifiedSocialCreditCodeLast4: "0001",
  legalRepresentative: "张三",
  registrationStatus: "存续",
  province: "上海市",
  city: "上海市",
  district: "浦东新区",
  industry: "科技推广和应用服务业",
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
};

function createSearchDb() {
  const asyncMock = () =>
    vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null);
  const transactionRaw = asyncMock();
  const db = {
    enterpriseArchive: {
      findUnique: asyncMock(),
      findMany: asyncMock(),
    },
    enterpriseIdentifier: {
      findMany: asyncMock(),
    },
    enterprisePhone: {
      findMany: asyncMock(),
    },
    enterpriseEmail: {
      findMany: asyncMock(),
    },
    $queryRaw: asyncMock(),
    transactionRaw,
    $transaction: vi.fn(
      async (
        callback: (tx: { $queryRaw: typeof transactionRaw }) => Promise<unknown>,
        options?: { timeout: number },
      ) => {
        void options;
        return callback({ $queryRaw: transactionRaw });
      },
    ),
  };

  return {
    db: db as unknown as EnterpriseSearchDatabase,
    mocks: db,
  };
}

beforeAll(() => {
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 11).toString("base64");
});

describe("企业模糊检索 SQL", () => {
  it("名称候选按限流分支使用 Prisma.sql、LIKE 转义和 trigram 运算符", () => {
    expect(ENTERPRISE_CANDIDATE_BRANCH_LIMIT).toBe(50);
    const malicious = "上海_%公司' OR 1=1 --";
    const query = buildEnterpriseNameCandidateQuery(malicious, {
      registrationStatus: "存续",
      industry: "科技",
      province: "上海市",
      city: "上海市",
      district: "浦东新区",
    });
    const sql = query.strings.join("");
    const compactSql = sql.replace(/\s+/g, " ");

    expect(sql).not.toContain(malicious);
    expect(sql).not.toContain("OR 1=1");
    expect(sql).toContain('"EnterpriseFormerName"');
    expect(sql).toContain("ESCAPE '\\'");
    expect(sql).toContain('"normalizedName" % ');
    expect(sql).toContain('e."normalizedName" %');
    expect(sql).toContain('f."normalizedName" %');
    expect(sql).not.toContain('"normalizedLegalRepresentative"');
    expect(sql.match(/LIMIT 50/g)).toHaveLength(9);
    expect(sql.match(/ORDER BY/g)?.length).toBeGreaterThanOrEqual(8);
    expect(compactSql).toContain(") UNION ALL (");
    expect(query.values).toContain("上海_%公司'OR1=1--");
    expect(query.values).toContain("%上海\\_\\%公司'OR1=1--%");
    expect(query.values).toContain("存续");
    expect(query.values).toContain("科技");
    expect(query.values).toContain("浦东新区");
  });

  it("三字法人候选始终包含精确、前缀、包含 fallback 并保留 trigram", () => {
    const query =
      buildEnterpriseLegalRepresentativeCandidateQuery("周慕云");
    const sql = query.strings.join("");
    const compactSql = sql.replace(/\s+/g, " ");

    expect(compactSql).toContain(
      'e."normalizedLegalRepresentative" = ',
    );
    expect(compactSql).toContain(
      'e."normalizedLegalRepresentative" ILIKE',
    );
    expect(sql).toContain("ESCAPE '\\'");
    expect(compactSql).toContain(
      'e."normalizedLegalRepresentative" %',
    );
    expect(compactSql).toContain('AS "similarity"');
    expect(compactSql).toContain(") UNION ALL (");
    expect(query.values).toContain(1);
    expect(query.values).toContain(0.8);
    expect(query.values).toContain(0.6);
    expect(query.values).toContain(LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD);
    expect(sql.match(/LIMIT 50/g)).toHaveLength(5);
    expect(query.values).toContain("周慕云");
  });

  it("模糊查询输入按 Unicode 字符数限制为 200", () => {
    const bounded = boundEnterpriseSearchQuery(
      `  上海${"甲".repeat(250)}  `,
    );

    expect([...bounded]).toHaveLength(200);
    expect(bounded.startsWith("上海")).toBe(true);
  });

  it("LIKE 转义反斜杠、百分号和下划线", () => {
    expect(escapeEnterpriseLikePattern("A\\B%C_D")).toBe(
      "A\\\\B\\%C\\_D",
    );
  });

  it("模糊 SQL 构建器对短文本返回空 SQL", () => {
    expect(buildEnterpriseNameCandidateQuery("甲").strings.join("")).toBe("");
    expect(
      buildEnterpriseLegalRepresentativeCandidateQuery("甲").strings.join(""),
    ).toBe("");
  });

  it("法人 fallback 的 ILIKE 模式沿用反斜杠、百分号和下划线转义", () => {
    const query =
      buildEnterpriseLegalRepresentativeCandidateQuery("A\\B%C_D法");

    expect(query.strings.join("")).toContain("ESCAPE '\\'");
    expect(query.values).toContain("A\\\\B\\%C\\_D法%");
    expect(query.values).toContain("%A\\\\B\\%C\\_D法%");
  });

  it("两字查询生成精确、前缀和包含 fallback，但不使用 trigram 运算符", () => {
    const sql = buildEnterpriseNameCandidateQuery("上海").strings.join("");
    const compactSql = sql.replace(/\s+/g, " ");

    expect(sql).toContain('e."normalizedName" = ');
    expect(sql).toContain('f."normalizedName" = ');
    expect(sql).toContain("ILIKE");
    expect(sql).not.toContain('"normalizedName" % ');
    expect(compactSql).toContain(") UNION ALL (");
    expect(sql.match(/LIMIT 50/g)).toHaveLength(7);

    const legalSql =
      buildEnterpriseLegalRepresentativeCandidateQuery("上海").strings.join(
        "",
      );
    const compactLegalSql = legalSql.replace(/\s+/g, " ");
    expect(compactLegalSql).toContain(
      'e."normalizedLegalRepresentative" = ',
    );
    expect(compactLegalSql).toContain(
      'e."normalizedLegalRepresentative" ILIKE',
    );
    expect(compactLegalSql).not.toContain("%");
    expect(compactLegalSql).toContain(") UNION ALL (");
    expect(legalSql.match(/LIMIT 50/g)).toHaveLength(4);
  });
});

describe("企业精确检索路径", () => {
  it("USCC 使用域分离盲索引并返回 1000 分", async () => {
    const { db, mocks } = createSearchDb();
    mocks.enterpriseArchive.findUnique.mockResolvedValue({
      ...summary,
      deletedAt: null,
    });

    const results = await searchEnterpriseArchives(
      "91440300MA5T000001",
      {},
      db,
    );

    expect(mocks.enterpriseArchive.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          unifiedSocialCreditCodeBlind: blindEnterpriseUscc(
            "91440300MA5T000001",
          ),
        },
      }),
    );
    expect(results).toEqual([{ ...summary, rank: 1000 }]);
  });

  it("USCC 精确命中软删除企业时仍返回空结果", async () => {
    const { db, mocks } = createSearchDb();
    mocks.enterpriseArchive.findUnique.mockResolvedValue({
      ...summary,
      deletedAt: new Date("2026-12-02T00:00:00.000Z"),
    });

    await expect(
      searchEnterpriseArchives("91440300MA5T000001", {}, db),
    ).resolves.toEqual([]);
  });

  it("备用编号按三个标准类型生成独立盲索引并返回 950 分", async () => {
    const { db, mocks } = createSearchDb();
    const identifier = "91350211M00010";
    mocks.enterpriseIdentifier.findMany.mockResolvedValue([
      { enterprise: summary },
    ]);

    const results = await searchEnterpriseArchives(identifier, {}, db);

    const call = mocks.enterpriseIdentifier.findMany.mock.calls[0]?.[0] as
      | {
          orderBy?: unknown;
          where?: { blindIndex?: { in?: string[] } };
        }
      | undefined;
    const where = call?.where;
    expect(where?.blindIndex?.in).toEqual([
      blindEnterpriseIdentifier("TAXPAYER_ID", identifier),
      blindEnterpriseIdentifier("REGISTRATION_NUMBER", identifier),
      blindEnterpriseIdentifier("ORGANIZATION_CODE", identifier),
    ]);
    expect(call?.orderBy).toEqual([
      { enterprise: { updatedAt: "desc" } },
      { enterprise: { id: "asc" } },
      { id: "asc" },
    ]);
    expect(results).toEqual([{ ...summary, rank: 950 }]);
  });

  it("OTHER 编号仅在提供 label 时使用独立盲索引检索", async () => {
    const { db, mocks } = createSearchDb();
    const identifier = "CUSTOM-0001";
    mocks.enterpriseIdentifier.findMany.mockResolvedValue([
      { enterprise: summary },
    ]);

    await searchEnterpriseArchives(
      identifier,
      { identifierType: "OTHER", identifierLabel: " 海关备案 " },
      db,
    );

    const call = mocks.enterpriseIdentifier.findMany.mock.calls[0]?.[0] as
      | { where?: { blindIndex?: { in?: string[] } } }
      | undefined;
    const where = call?.where;
    expect(where?.blindIndex?.in).toEqual([
      blindEnterpriseIdentifier("OTHER", identifier, "海关备案"),
    ]);
  });

  it("OTHER 编号缺少 label 时在 HMAC 前明确拒绝", async () => {
    const { db, mocks } = createSearchDb();

    await expect(
      searchEnterpriseArchives(
        "CUSTOM-0001",
        { identifierType: "OTHER" },
        db,
      ),
    ).rejects.toThrow("自定义企业编号必须填写编号名称");
    expect(mocks.enterpriseIdentifier.findMany).not.toHaveBeenCalled();
  });

  it("OTHER 编号 label 超过 40 个 Unicode 字符时明确拒绝", async () => {
    const { db, mocks } = createSearchDb();

    await expect(
      searchEnterpriseArchives(
        "CUSTOM-0001",
        {
          identifierType: "OTHER",
          identifierLabel: "备".repeat(
            MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH + 1,
          ),
        },
        db,
      ),
    ).rejects.toThrow("企业编号名称不能超过 40 个字符");
    expect(mocks.enterpriseIdentifier.findMany).not.toHaveBeenCalled();
  });

  it("同一企业多个编号类型命中时只返回一次", async () => {
    const { db, mocks } = createSearchDb();
    mocks.enterpriseIdentifier.findMany.mockResolvedValue([
      { enterprise: summary },
      { enterprise: summary },
    ]);

    const results = await searchEnterpriseArchives(
      "91350211M00010",
      {},
      db,
    );

    expect(results).toEqual([{ ...summary, rank: 950 }]);
  });

  it("编号渠道的并列合成结果按稳定输入顺序截断 Top30", async () => {
    const { db, mocks } = createSearchDb();
    const rows = Array.from({ length: 35 }, (_, index) => ({
      enterprise: {
        ...summary,
        id: `identifier-enterprise-${String(index).padStart(3, "0")}`,
      },
    }));
    mocks.enterpriseIdentifier.findMany.mockResolvedValue(rows);

    const results = await searchEnterpriseArchives(
      "91350211M00010",
      {},
      db,
    );

    expect(results.map((item) => item.id)).toEqual(
      rows.slice(0, 30).map((row) => row.enterprise.id),
    );
  });

  it("电话和邮箱分别使用 PHONE、EMAIL 域盲索引并返回 900 分", async () => {
    const phoneDb = createSearchDb();
    phoneDb.mocks.enterprisePhone.findMany.mockResolvedValue([
      { enterprise: summary },
    ]);
    await expect(
      searchEnterpriseArchives("138-0000-0000", {}, phoneDb.db),
    ).resolves.toEqual([{ ...summary, rank: 900 }]);
    const phoneCall = phoneDb.mocks.enterprisePhone.findMany.mock.calls[0]?.[0] as
      | { orderBy?: unknown; where?: unknown }
      | undefined;
    expect(
      phoneCall?.where,
    ).toMatchObject({
      blindIndex: blindEnterpriseContact("PHONE", "13800000000"),
    });
    expect(phoneCall?.orderBy).toEqual([
      { enterprise: { updatedAt: "desc" } },
      { enterprise: { id: "asc" } },
      { id: "asc" },
    ]);

    const emailDb = createSearchDb();
    emailDb.mocks.enterpriseEmail.findMany.mockResolvedValue([
      { enterprise: summary },
    ]);
    await expect(
      searchEnterpriseArchives(" ADMIN@EXAMPLE.COM ", {}, emailDb.db),
    ).resolves.toEqual([{ ...summary, rank: 900 }]);
    const emailCall = emailDb.mocks.enterpriseEmail.findMany.mock.calls[0]?.[0] as
      | { orderBy?: unknown; where?: unknown }
      | undefined;
    expect(
      emailCall?.where,
    ).toMatchObject({
      blindIndex: blindEnterpriseContact("EMAIL", "admin@example.com"),
    });
    expect(emailCall?.orderBy).toEqual([
      { enterprise: { updatedAt: "desc" } },
      { enterprise: { id: "asc" } },
      { id: "asc" },
    ]);
  });

  it("电话精确命中多个企业时最多返回 30 个", async () => {
    const { db, mocks } = createSearchDb();
    mocks.enterprisePhone.findMany.mockResolvedValue(
      Array.from({ length: 35 }, (_, index) => ({
        enterprise: {
          ...summary,
          id: `phone-enterprise-${index}`,
        },
      })),
    );

    const results = await searchEnterpriseArchives(
      "138-0000-0000",
      {},
      db,
    );

    expect(results).toHaveLength(30);
  });

  it("文本同时查询当前名称精确值和模糊候选，同企业去重", async () => {
    const { db, mocks } = createSearchDb();
    const fuzzyRows = [
      {
        ...summary,
        score: 800,
      },
      {
        ...summary,
        id: "enterprise-2",
        name: "上海示例网络有限公司",
        score: 600,
      },
    ];
    const legalRows = [
      {
        ...summary,
        id: "enterprise-3",
        name: "上海示例咨询有限公司",
        similarity: 0.75,
      },
    ];
    mocks.transactionRaw
      .mockResolvedValueOnce([{ setConfig: "0.22" }])
      .mockResolvedValueOnce(fuzzyRows)
      .mockResolvedValueOnce(legalRows);

    const results = await searchEnterpriseArchives(
      "上海示例科技有限公司",
      {
        filters: {
          registrationStatus: "存续",
          industry: "科技推广和应用服务业",
          province: "上海市",
        },
      },
      db,
    );

    expect(mocks.enterpriseArchive.findMany).not.toHaveBeenCalled();
    expect(mocks.$queryRaw).not.toHaveBeenCalled();
    expect(mocks.$transaction).toHaveBeenCalledOnce();
    expect(mocks.$transaction.mock.calls[0]?.[1]).toBeUndefined();
    const thresholdCall = mocks.transactionRaw.mock.calls[0]?.[0] as
      | { strings?: string[]; values?: unknown[] }
      | undefined;
    expect(thresholdCall?.strings?.join("")).toContain("set_config");
    expect(thresholdCall?.strings?.join("")).toContain(
      "pg_trgm.similarity_threshold",
    );
    expect(thresholdCall?.values).toContain("0.22");
    expect(thresholdCall?.strings?.join("").toLowerCase()).toContain(
      "true",
    );
    const nameCall = mocks.transactionRaw.mock.calls[1]?.[0] as
      | { values?: unknown[] }
      | undefined;
    expect(nameCall?.values).toContain("存续");
    expect(nameCall?.values).toContain("科技推广和应用服务业");
    expect(nameCall?.values).toContain("上海市");
    expect(mocks.transactionRaw).toHaveBeenCalledTimes(3);
    const legalCall = mocks.transactionRaw.mock.calls[2]?.[0] as
      | { values?: unknown[] }
      | undefined;
    expect(legalCall?.values).toContain("存续");
    expect(results.map((item) => [item.id, item.rank])).toEqual([
      ["enterprise-1", 800],
      ["enterprise-2", 600],
      ["enterprise-3", 300],
    ]);
  });

  it("两个汉字设置 2 秒 statement_timeout 后执行受限 fallback", async () => {
    const { db, mocks } = createSearchDb();
    mocks.transactionRaw
      .mockResolvedValueOnce([{ setConfig: "2000ms" }])
      .mockResolvedValueOnce([{ ...summary, score: 800 }])
      .mockResolvedValueOnce([
        {
          ...summary,
          id: "legal-exact",
          name: "上海法人命中有限公司",
          similarity: 1,
        },
      ]);

    const results = await searchEnterpriseArchives("上海", {}, db);

    expect(mocks.$transaction).toHaveBeenCalledOnce();
    expect(mocks.$transaction.mock.calls[0]?.[1]).toEqual({
      timeout: TWO_CHARACTER_SEARCH_TRANSACTION_TIMEOUT_MS,
    });
    expect(mocks.transactionRaw).toHaveBeenCalledTimes(3);
    const timeoutCall = mocks.transactionRaw.mock.calls[0]?.[0] as
      | { strings?: string[]; values?: unknown[] }
      | undefined;
    expect(timeoutCall?.strings?.join("")).toContain(
      "statement_timeout",
    );
    expect(timeoutCall?.values).toContain(
      `${TWO_CHARACTER_SEARCH_STATEMENT_TIMEOUT_MS}ms`,
    );
    expect(timeoutCall?.strings?.join("")).not.toContain(
      "pg_trgm.similarity_threshold",
    );
    expect(results.map((item) => [item.id, item.rank])).toEqual([
      ["enterprise-1", 800],
      ["legal-exact", 400],
    ]);
  });

  it("名称与法人同分时统一按 updatedAt DESC、id ASC 稳定排序", async () => {
    const { db, mocks } = createSearchDb();
    const at = (minute: number) =>
      new Date(`2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`);
    mocks.transactionRaw
      .mockResolvedValueOnce([{ setConfig: "0.22" }])
      .mockResolvedValueOnce([
        {
          ...summary,
          id: "name-z",
          name: "名称旧结果",
          score: 300,
          updatedAt: at(0),
        },
        {
          ...summary,
          id: "name-b",
          name: "名称同刻结果",
          score: 300,
          updatedAt: at(1),
        },
      ])
      .mockResolvedValueOnce([
        {
          ...summary,
          id: "legal-z",
          name: "法人新结果",
          similarity: 0.75,
          updatedAt: at(2),
        },
        {
          ...summary,
          id: "legal-a",
          name: "法人同刻结果",
          similarity: 0.75,
          updatedAt: at(1),
        },
      ]);

    const results = await searchEnterpriseArchives(
      "同分稳定排序企业",
      {},
      db,
    );

    expect(results.map((item) => item.id)).toEqual([
      "legal-z",
      "legal-a",
      "name-b",
      "name-z",
    ]);
  });

  it("空白和短文本直接返回空结果且不访问数据库", async () => {
    const { db, mocks } = createSearchDb();

    await expect(searchEnterpriseArchives("甲", {}, db)).resolves.toEqual([]);
    await expect(searchEnterpriseArchives("  ", {}, db)).resolves.toEqual([]);
    expect(mocks.enterpriseArchive.findMany).not.toHaveBeenCalled();
    expect(mocks.$queryRaw).not.toHaveBeenCalled();
  });

  it("无关键词但有关键筛选时按更新时间浏览过滤后的前 30 条", async () => {
    const { db, mocks } = createSearchDb();
    mocks.enterpriseArchive.findMany.mockResolvedValue([summary]);

    const results = await searchEnterpriseArchives(
      "",
      {
        filters: {
          registrationStatus: "存续",
          industry: "科技推广和应用服务业",
          province: "上海市",
          city: "上海市",
          district: "浦东新区",
        },
      },
      db,
    );

    expect(mocks.enterpriseArchive.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        registrationStatus: "存续",
        industry: "科技推广和应用服务业",
        province: "上海市",
        city: "上海市",
        district: "浦东新区",
      },
      select: expect.objectContaining({
        id: true,
        name: true,
        registrationStatus: true,
        province: true,
        city: true,
        district: true,
        industry: true,
      }),
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: 30,
    });
    expect(results).toEqual([{ ...summary, rank: 0 }]);
  });

  it("数据库异常不把原始查询值写入错误信息", async () => {
    const { db, mocks } = createSearchDb();
    const rawQuery = "13800000000";
    mocks.enterprisePhone.findMany.mockRejectedValueOnce(
      new Error(`database failed for ${rawQuery}`),
    );

    const error = await searchEnterpriseArchives(rawQuery, {}, db).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("企业档案检索失败");
    expect((error as Error).message).not.toContain(rawQuery);
  });
});
