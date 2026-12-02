// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  blindEnterpriseContact,
  blindEnterpriseIdentifier,
  blindEnterpriseUscc,
} from "@/lib/enterprise/contact-crypto";
import {
  boundEnterpriseSearchQuery,
  buildEnterpriseFuzzySearchQuery,
  escapeEnterpriseLikePattern,
  searchEnterpriseArchives,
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
  it("用 Prisma.sql 绑定查询值并转义 LIKE 通配符", () => {
    const malicious = "上海_%公司' OR 1=1 --";
    const query = buildEnterpriseFuzzySearchQuery(malicious, {
      registrationStatus: "存续",
      industry: "科技",
      province: "上海市",
      city: "上海市",
      district: "浦东新区",
    });
    const sql = query.strings.join("");

    expect(sql).not.toContain(malicious);
    expect(sql).not.toContain("OR 1=1");
    expect(sql).toContain('"EnterpriseFormerName"');
    expect(sql).toContain('"normalizedLegalRepresentative" IS NOT NULL');
    expect(sql).toContain("ESCAPE '\\'");
    expect(sql).toContain("LIMIT 50");
    expect(query.values).toContain("上海_%公司'OR1=1--");
    expect(query.values).toContain("%上海\\_\\%公司'OR1=1--%");
    expect(query.values).toContain("存续");
    expect(query.values).toContain("科技");
    expect(query.values).toContain("浦东新区");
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
    expect(buildEnterpriseFuzzySearchQuery("甲").strings.join("")).toBe("");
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
      | { where?: { blindIndex?: { in?: string[] } } }
      | undefined;
    const where = call?.where;
    expect(where?.blindIndex?.in).toEqual([
      blindEnterpriseIdentifier("TAXPAYER_ID", identifier),
      blindEnterpriseIdentifier("REGISTRATION_NUMBER", identifier),
      blindEnterpriseIdentifier("ORGANIZATION_CODE", identifier),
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

  it("电话和邮箱分别使用 PHONE、EMAIL 域盲索引并返回 900 分", async () => {
    const phoneDb = createSearchDb();
    phoneDb.mocks.enterprisePhone.findMany.mockResolvedValue([
      { enterprise: summary },
    ]);
    await expect(
      searchEnterpriseArchives("138-0000-0000", {}, phoneDb.db),
    ).resolves.toEqual([{ ...summary, rank: 900 }]);
    const phoneCall = phoneDb.mocks.enterprisePhone.findMany.mock.calls[0]?.[0] as
      | { where?: unknown }
      | undefined;
    expect(
      phoneCall?.where,
    ).toMatchObject({
      blindIndex: blindEnterpriseContact("PHONE", "13800000000"),
    });

    const emailDb = createSearchDb();
    emailDb.mocks.enterpriseEmail.findMany.mockResolvedValue([
      { enterprise: summary },
    ]);
    await expect(
      searchEnterpriseArchives(" ADMIN@EXAMPLE.COM ", {}, emailDb.db),
    ).resolves.toEqual([{ ...summary, rank: 900 }]);
    const emailCall = emailDb.mocks.enterpriseEmail.findMany.mock.calls[0]?.[0] as
      | { where?: unknown }
      | undefined;
    expect(
      emailCall?.where,
    ).toMatchObject({
      blindIndex: blindEnterpriseContact("EMAIL", "admin@example.com"),
    });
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
    mocks.enterpriseArchive.findMany.mockResolvedValue([summary]);
    mocks.$queryRaw.mockResolvedValue([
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
    ]);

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

    expect(mocks.enterpriseArchive.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          normalizedName: "上海示例科技有限公司",
          deletedAt: null,
          registrationStatus: "存续",
          industry: "科技推广和应用服务业",
          province: "上海市",
        }),
      }),
    );
    expect(mocks.$queryRaw).toHaveBeenCalledOnce();
    expect(results.map((item) => [item.id, item.rank])).toEqual([
      ["enterprise-1", 800],
      ["enterprise-2", 600],
    ]);
  });

  it("空白和短文本直接返回空结果且不访问数据库", async () => {
    const { db, mocks } = createSearchDb();

    await expect(searchEnterpriseArchives("甲", {}, db)).resolves.toEqual([]);
    await expect(searchEnterpriseArchives("  ", {}, db)).resolves.toEqual([]);
    expect(mocks.enterpriseArchive.findMany).not.toHaveBeenCalled();
    expect(mocks.$queryRaw).not.toHaveBeenCalled();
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
