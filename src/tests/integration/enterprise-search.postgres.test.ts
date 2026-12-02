// @vitest-environment node
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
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
import { searchEnterpriseArchives } from "@/server/enterprise/search";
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
        target.name,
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
      expect(included[0]).toMatchObject({ id: target.id, rank: 800 });

      const excluded = await searchEnterpriseArchives(
        target.name,
        { filters: { province: "北京市" } },
        prisma,
      );
      expect(excluded.some((item) => item.id === target.id)).toBe(false);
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
  },
);
