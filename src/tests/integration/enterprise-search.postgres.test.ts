// @vitest-environment node
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import {
  sealEnterpriseContact,
  sealEnterpriseIdentifier,
  sealEnterpriseUscc,
} from "@/lib/enterprise/contact-crypto";
import {
  buildEnterpriseFuzzySearchQuery,
  searchEnterpriseArchives,
} from "@/server/enterprise/search";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;

let prisma: PrismaClient;

type SearchFixture = {
  id: string;
  name: string;
  formerName: string;
  uscc: string;
  identifier: string;
  phone: string;
  email: string;
  legalRepresentative: string | null;
};

const fixtureIds: string[] = [];

function uniqueUscc() {
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `91440300MA5T${suffix}`;
}

async function createEnterpriseFixture(input: {
  label: string;
  formerName?: string;
  legalRepresentative?: string | null;
  registrationStatus?: string;
  industry?: string;
  province?: string;
  city?: string;
  district?: string;
  deletedAt?: Date | null;
  withIdentifier?: boolean;
  withContacts?: boolean;
}): Promise<SearchFixture> {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const uscc = uniqueUscc();
  const sealedUscc = sealEnterpriseUscc(uscc);
  const name = `${input.label}${suffix}`;
  const formerName = input.formerName
    ? `${input.formerName}${suffix}`
    : name;
  const phoneTail = String(
    randomBytes(2).readUInt16BE(0) % 10000,
  ).padStart(4, "0");
  const phone = `1380000${phoneTail}`;
  const email = `enterprise-${suffix.toLowerCase()}@test.invalid`;
  const identifier = `9135${suffix}`;

  const enterprise = await prisma.enterpriseArchive.create({
    data: {
      id: `enterprise-search-${randomUUID()}`,
      name,
      normalizedName: name,
      unifiedSocialCreditCodeEncrypted: sealedUscc.encryptedValue,
      unifiedSocialCreditCodeBlind: sealedUscc.blindIndex,
      unifiedSocialCreditCodeLast4: sealedUscc.last4,
      legalRepresentative: input.legalRepresentative ?? null,
      normalizedLegalRepresentative:
        input.legalRepresentative ?? null,
      registrationStatus: input.registrationStatus ?? "存续",
      industry: input.industry ?? "科技推广和应用服务业",
      province: input.province ?? "广东省",
      city: input.city ?? "深圳市",
      district: input.district ?? "南山区",
      deletedAt: input.deletedAt ?? null,
      sourceType: "MANUAL",
    },
  });
  fixtureIds.push(enterprise.id);

  if (input.formerName) {
    await prisma.enterpriseFormerName.create({
      data: {
        enterpriseId: enterprise.id,
        name: formerName,
        normalizedName: formerName,
        isSourceManaged: false,
      },
    });
  }

  if (input.withIdentifier) {
    const sealedIdentifier = sealEnterpriseIdentifier(
      "TAXPAYER_ID",
      identifier,
    );
    await prisma.enterpriseIdentifier.create({
      data: {
        enterpriseId: enterprise.id,
        type: "TAXPAYER_ID",
        encryptedValue: sealedIdentifier.encryptedValue,
        blindIndex: sealedIdentifier.blindIndex,
        last4: sealedIdentifier.last4,
        isSourceManaged: false,
      },
    });
  }

  if (input.withContacts) {
    const sealedPhone = sealEnterpriseContact("PHONE", phone);
    const sealedEmail = sealEnterpriseContact("EMAIL", email);
    await prisma.enterprisePhone.create({
      data: {
        enterpriseId: enterprise.id,
        encryptedValue: sealedPhone.encryptedValue,
        blindIndex: sealedPhone.blindIndex,
        last4: sealedPhone.last4,
        kind: "PRIMARY",
        isSourceManaged: false,
      },
    });
    await prisma.enterpriseEmail.create({
      data: {
        enterpriseId: enterprise.id,
        encryptedValue: sealedEmail.encryptedValue,
        blindIndex: sealedEmail.blindIndex,
        last4: sealedEmail.last4,
        kind: "PRIMARY",
        isSourceManaged: false,
      },
    });
  }

  return {
    id: enterprise.id,
    name,
    formerName,
    uscc,
    identifier,
    phone,
    email,
    legalRepresentative: input.legalRepresentative ?? null,
  };
}

async function createIndexedSearchCorpus(count = 180) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const updatedAt = new Date("2026-11-01T00:00:00.000Z");
  const ids = Array.from(
    { length: count },
    (_, index) =>
      `enterprise-index-${suffix}-${String(index).padStart(3, "0")}`,
  );

  await prisma.enterpriseArchive.createMany({
    data: ids.map((id, index) => ({
      id,
      name: `索引验证批量企业${suffix}${String(index).padStart(3, "0")}有限公司`,
      normalizedName: `索引验证批量企业${suffix}${String(index).padStart(3, "0")}有限公司`,
      unifiedSocialCreditCodeEncrypted: `test-index-encrypted-${index}`,
      unifiedSocialCreditCodeBlind: createHash("sha256")
        .update(id)
        .digest("hex"),
      unifiedSocialCreditCodeLast4: "TEST",
      legalRepresentative: null,
      normalizedLegalRepresentative: null,
      registrationStatus: "存续",
      industry: "软件和信息技术服务业",
      province: "广东省",
      city: "广州市",
      district: "天河区",
      sourceType: "MANUAL",
      createdAt: updatedAt,
      updatedAt,
    })),
  });
  fixtureIds.push(...ids);

  return {
    ids,
    query: "索引",
  };
}

async function createStableContactCorpus(count = 55) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const phoneDigits = String(
    randomBytes(4).readUInt32BE(0) % 100_000_000,
  ).padStart(8, "0");
  const phone = `139${phoneDigits}`;
  const sealedPhone = sealEnterpriseContact("PHONE", phone);
  const updatedAt = new Date("2026-11-02T00:00:00.000Z");
  const ids = Array.from(
    { length: count },
    (_, index) =>
      `contact-enterprise-${suffix}-${String(index).padStart(3, "0")}`,
  );

  await prisma.enterpriseArchive.createMany({
    data: ids.map((id, index) => ({
      id,
      name: `联系排序批量企业${suffix}${String(index).padStart(3, "0")}有限公司`,
      normalizedName: `联系排序批量企业${suffix}${String(index).padStart(3, "0")}有限公司`,
      unifiedSocialCreditCodeEncrypted: `test-contact-encrypted-${index}`,
      unifiedSocialCreditCodeBlind: createHash("sha256")
        .update(id)
        .digest("hex"),
      unifiedSocialCreditCodeLast4: "TEST",
      legalRepresentative: null,
      normalizedLegalRepresentative: null,
      registrationStatus: "存续",
      industry: "商务服务业",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      sourceType: "MANUAL",
      createdAt: updatedAt,
      updatedAt,
    })),
  });
  fixtureIds.push(...ids);
  await prisma.enterprisePhone.createMany({
    data: ids.map((enterpriseId, index) => ({
      id: `contact-row-${suffix}-${String(index).padStart(3, "0")}`,
      enterpriseId,
      encryptedValue: sealedPhone.encryptedValue,
      blindIndex: sealedPhone.blindIndex,
      last4: sealedPhone.last4,
      kind: "OTHER" as const,
      isSourceManaged: false,
      createdAt: updatedAt,
      updatedAt,
    })),
  });

  return {
    phone,
    expectedTop30: ids.slice(0, 30),
  };
}

async function destroyFixtures() {
  if (!prisma || fixtureIds.length === 0) return;

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        "SET LOCAL session_replication_role = replica",
      );
      await tx.enterprisePhone.deleteMany({
        where: { enterpriseId: { in: fixtureIds } },
      });
      await tx.enterpriseEmail.deleteMany({
        where: { enterpriseId: { in: fixtureIds } },
      });
      await tx.enterpriseFormerName.deleteMany({
        where: { enterpriseId: { in: fixtureIds } },
      });
      await tx.enterpriseIdentifier.deleteMany({
        where: { enterpriseId: { in: fixtureIds } },
      });
      await tx.enterpriseArchive.deleteMany({
        where: { id: { in: fixtureIds } },
      });
    },
    { timeout: 20_000 },
  );
}

beforeAll(() => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 13).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
});

afterAll(async () => {
  await destroyFixtures();
  await prisma?.$disconnect();
});

if (postgresConfig.mode === "fail") {
  describe("企业检索 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "企业档案精确优先与中文 trigram 检索",
  () => {
    it("覆盖 USCC、编号、电话、邮箱、当前名和曾用名精确路径", async () => {
      const target = await createEnterpriseFixture({
        label: "东海星河档案科技有限公司",
        formerName: "东海星河档案网络有限公司旧",
        legalRepresentative: "林见山",
        withIdentifier: true,
        withContacts: true,
      });

      await expect(
        searchEnterpriseArchives(target.uscc, {}, prisma),
      ).resolves.toMatchObject([
        { id: target.id, rank: 1000 },
      ]);
      await expect(
        searchEnterpriseArchives(target.identifier, {}, prisma),
      ).resolves.toMatchObject([
        { id: target.id, rank: 950 },
      ]);
      await expect(
        searchEnterpriseArchives(target.phone, {}, prisma),
      ).resolves.toMatchObject([
        { id: target.id, rank: 900 },
      ]);
      await expect(
        searchEnterpriseArchives(target.email, {}, prisma),
      ).resolves.toMatchObject([
        { id: target.id, rank: 900 },
      ]);
      await expect(
        searchEnterpriseArchives(target.name, {}, prisma),
      ).resolves.toMatchObject([
        { id: target.id, rank: 800 },
      ]);

      const former = await searchEnterpriseArchives(
        target.formerName,
        {},
        prisma,
      );
      expect(former[0]).toMatchObject({ id: target.id, rank: 750 });
      expect(former.filter((item) => item.id === target.id)).toHaveLength(1);
    });

    it("当前名、曾用名和法人姓名使用 pg_trgm 模糊匹配且法人空值安全", async () => {
      const target = await createEnterpriseFixture({
        label: "华东星河科技有限公司",
        formerName: "华东星河网络有限公司旧",
        legalRepresentative: "周慕云",
      });
      const nullLegalRepresentative = await createEnterpriseFixture({
        label: "江南制造有限公司",
        legalRepresentative: null,
      });

      const prefix = await searchEnterpriseArchives(
        "华东星河科技",
        {},
        prisma,
      );
      expect(prefix[0]).toMatchObject({ id: target.id, rank: 700 });

      const fuzzyName = await searchEnterpriseArchives(
        "华东星何科技有限公司",
        {},
        prisma,
      );
      const fuzzyRank = fuzzyName.find(
        (item) => item.id === target.id,
      )?.rank;
      expect(fuzzyRank).toBeGreaterThan(0);
      expect(fuzzyRank).toBeLessThanOrEqual(600);

      const formerFuzzy = await searchEnterpriseArchives(
        "华东星河网络有限公司",
        {},
        prisma,
      );
      expect(
        formerFuzzy.find((item) => item.id === target.id)?.rank,
      ).toBe(700);

      const formerContains = await searchEnterpriseArchives(
        "星河网络",
        {},
        prisma,
      );
      const formerContainsRank = formerContains.find(
        (item) => item.id === target.id,
      )?.rank;
      expect(formerContainsRank).toBeGreaterThan(0);
      expect(formerContainsRank).toBeLessThanOrEqual(600);

      const legalRepresentative = await searchEnterpriseArchives(
        target.legalRepresentative!,
        {},
        prisma,
      );
      expect(
        legalRepresentative.find((item) => item.id === target.id)?.rank,
      ).toBe(400);

      const nullLegal = await searchEnterpriseArchives(
        "江南制造有限公司",
        {},
        prisma,
      );
      expect(nullLegal[0]).toMatchObject({
        id: nullLegalRepresentative.id,
        rank: 800,
      });
    });

    it("状态、行业和三级地区筛选同时作用于精确与模糊结果", async () => {
      const target = await createEnterpriseFixture({
        label: "华南筛选测试有限公司",
        registrationStatus: "存续",
        industry: "软件和信息技术服务业",
        province: "广东省",
        city: "广州市",
        district: "天河区",
      });

      const included = await searchEnterpriseArchives(
        "筛选测试",
        {
          filters: {
            registrationStatus: "存续",
            industry: "软件和信息技术服务业",
            province: "广东省",
            city: "广州市",
            district: "天河区",
          },
        },
        prisma,
      );
      expect(
        included.find((item) => item.id === target.id)?.rank,
      ).toBeGreaterThan(0);

      const excluded = await searchEnterpriseArchives(
        "筛选测试",
        { filters: { province: "北京市" } },
        prisma,
      );
      expect(excluded.some((item) => item.id === target.id)).toBe(false);
    });

    it("电话同分候选按企业更新时间、企业和记录 ID 稳定截断 Top30", async () => {
      const corpus = await createStableContactCorpus();

      const results = await searchEnterpriseArchives(
        corpus.phone,
        {},
        prisma,
      );

      expect(results.map((item) => item.id)).toEqual(corpus.expectedTop30);
    });

    it("同名精确和 trigram 命中不会重复返回同一企业", async () => {
      const target = await createEnterpriseFixture({
        label: "去重测试科技有限公司",
      });

      const results = await searchEnterpriseArchives(
        target.name,
        {},
        prisma,
      );

      expect(results.filter((item) => item.id === target.id)).toHaveLength(1);
    });

    it("两个汉字查询可命中足量合成数据且 EXPLAIN 无全表 Seq Scan", async () => {
      const corpus = await createIndexedSearchCorpus();

      const results = await searchEnterpriseArchives(
        corpus.query,
        {},
        prisma,
      );
      expect(results).toHaveLength(30);
      expect(results.some((item) => corpus.ids.includes(item.id))).toBe(true);

      const plan = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT set_config(
            'pg_trgm.similarity_threshold',
            ${"0.22"},
            true
          )
        `;
        await tx.$queryRaw`
          SELECT set_config('enable_seqscan', ${"off"}, true)
        `;
        return tx.$queryRaw<Array<{ "QUERY PLAN": unknown }>>(
          Prisma.sql`
            EXPLAIN (FORMAT JSON)
            ${buildEnterpriseFuzzySearchQuery(corpus.query)}
          `,
        );
      });
      const planText = JSON.stringify(plan);
      expect(planText).not.toMatch(/Seq Scan/);
      expect(planText).toMatch(/Bitmap Index Scan|Index Scan/);
    });

    it("软删除企业不进入模糊候选和最终结果", async () => {
      const deleted = await createEnterpriseFixture({
        label: "索引软删除企业",
        deletedAt: new Date("2026-11-03T00:00:00.000Z"),
      });

      const results = await searchEnterpriseArchives(
        "索引软删除",
        {},
        prisma,
      );

      expect(results.some((item) => item.id === deleted.id)).toBe(false);
    });
  },
);
