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
  buildEnterpriseLegalRepresentativeCandidateQuery,
  buildEnterpriseNameCandidateQuery,
  ENTERPRISE_NAME_SIMILARITY_THRESHOLD,
  LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
  searchEnterpriseArchives,
  TWO_CHARACTER_SEARCH_STATEMENT_TIMEOUT_MS,
  TWO_CHARACTER_SEARCH_TRANSACTION_TIMEOUT_MS,
  type EnterpriseSearchDatabase,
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

async function createLargeSearchCorpus(count = 5_000) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const updatedAt = new Date("2026-11-01T00:00:00.000Z");
  const currentPrefix = `bulk-current-${suffix}-`;
  const formerPrefix = `bulk-former-${suffix}-`;
  const legalPrefix = `bulk-legal-${suffix}-`;
  const matching = 5;
  const currentIds = Array.from(
    { length: count },
    (_, index) => `${currentPrefix}${String(index + 1).padStart(5, "0")}`,
  );
  const formerIds = Array.from(
    { length: count },
    (_, index) => `${formerPrefix}${String(index + 1).padStart(5, "0")}`,
  );
  const legalIds = Array.from(
    { length: count },
    (_, index) => `${legalPrefix}${String(index + 1).padStart(5, "0")}`,
  );

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "EnterpriseArchive" (
        "id", "name", "normalizedName",
        "unifiedSocialCreditCodeEncrypted",
        "unifiedSocialCreditCodeBlind", "unifiedSocialCreditCodeLast4",
        "legalRepresentative", "normalizedLegalRepresentative",
        "registrationStatus", "industry", "province", "city", "district",
        "sourceType", "createdAt", "updatedAt"
      )
      SELECT
        ${currentPrefix} || lpad(i::text, 5, '0'),
        CASE
          WHEN i <= ${matching}
            THEN ${suffix} || '华东索引科技有限公司' || i::text
          ELSE ${suffix} || '普通综合服务有限公司' || i::text
        END,
        CASE
          WHEN i <= ${matching}
            THEN ${suffix} || '华东索引科技有限公司' || i::text
          ELSE ${suffix} || '普通综合服务有限公司' || i::text
        END,
        'bulk-current-encrypted',
        md5(${currentPrefix} || i::text) ||
          md5(${currentPrefix} || i::text || '-blind'),
        'TEST', NULL, NULL,
        CASE WHEN i % 3 = 0 THEN '注销' ELSE '存续' END,
        CASE WHEN i % 2 = 0 THEN '软件业' ELSE '商务服务业' END,
        CASE WHEN i % 2 = 0 THEN '广东省' ELSE '上海市' END,
        CASE WHEN i % 2 = 0 THEN '广州市' ELSE '上海市' END,
        CASE WHEN i % 2 = 0 THEN '天河区' ELSE '浦东新区' END,
        'MANUAL',
        ${updatedAt} - (i % 60) * interval '1 minute',
        ${updatedAt} - (i % 60) * interval '1 minute'
      FROM generate_series(1, ${count}) AS i
    `);

    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "EnterpriseArchive" (
        "id", "name", "normalizedName",
        "unifiedSocialCreditCodeEncrypted",
        "unifiedSocialCreditCodeBlind", "unifiedSocialCreditCodeLast4",
        "registrationStatus", "industry", "province", "city", "district",
        "sourceType", "createdAt", "updatedAt"
      )
      SELECT
        ${formerPrefix} || lpad(i::text, 5, '0'),
        ${suffix} || '常规沿革企业有限公司' || i::text,
        ${suffix} || '常规沿革企业有限公司' || i::text,
        'bulk-former-encrypted',
        md5(${formerPrefix} || i::text) ||
          md5(${formerPrefix} || i::text || '-blind'),
        'TEST', '存续', '商务服务业', '广东省', '深圳市', '南山区',
        'MANUAL',
        ${updatedAt} - (i % 45) * interval '1 minute',
        ${updatedAt} - (i % 45) * interval '1 minute'
      FROM generate_series(1, ${count}) AS i
    `);

    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "EnterpriseFormerName" (
        "id", "enterpriseId", "name", "normalizedName",
        "isSourceManaged", "createdAt"
      )
      SELECT
        ${formerPrefix} || 'former-' || lpad(i::text, 5, '0'),
        ${formerPrefix} || lpad(i::text, 5, '0'),
        CASE
          WHEN i <= ${matching}
            THEN ${suffix} || '华南档案服务有限公司' || i::text
          ELSE ${suffix} || '历史普通贸易有限公司' || i::text
        END,
        CASE
          WHEN i <= ${matching}
            THEN ${suffix} || '华南档案服务有限公司' || i::text
          ELSE ${suffix} || '历史普通贸易有限公司' || i::text
        END,
        false,
        ${updatedAt}
      FROM generate_series(1, ${count}) AS i
    `);

    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "EnterpriseArchive" (
        "id", "name", "normalizedName",
        "unifiedSocialCreditCodeEncrypted",
        "unifiedSocialCreditCodeBlind", "unifiedSocialCreditCodeLast4",
        "legalRepresentative", "normalizedLegalRepresentative",
        "registrationStatus", "industry", "province", "city", "district",
        "sourceType", "createdAt", "updatedAt"
      )
      SELECT
        ${legalPrefix} || lpad(i::text, 5, '0'),
        ${suffix} || '法人检索企业有限公司' || i::text,
        ${suffix} || '法人检索企业有限公司' || i::text,
        'bulk-legal-encrypted',
        md5(${legalPrefix} || i::text) ||
          md5(${legalPrefix} || i::text || '-blind'),
        'TEST',
        CASE WHEN i <= ${matching} THEN '周慕云' ELSE '无关人员' || i::text END,
        CASE WHEN i <= ${matching} THEN '周慕云' ELSE '无关人员' || i::text END,
        '存续', '商务服务业', '上海市', '上海市', '浦东新区',
        'MANUAL',
        ${updatedAt} - (i % 30) * interval '1 minute',
        ${updatedAt} - (i % 30) * interval '1 minute'
      FROM generate_series(1, ${count}) AS i
    `);

    const currentTrigramName = "AlphaCurrentTechnology";
    await tx.$executeRaw(Prisma.sql`
      UPDATE "EnterpriseArchive"
      SET
        "name" = ${currentTrigramName},
        "normalizedName" = ${currentTrigramName}
      WHERE "id" IN (
        ${Prisma.join(currentIds.slice(matching, matching * 2))}
      )
    `);
    const formerTrigramName = "BetaFormerServices";
    await tx.$executeRaw(Prisma.sql`
      UPDATE "EnterpriseFormerName"
      SET
        "name" = ${formerTrigramName},
        "normalizedName" = ${formerTrigramName}
      WHERE "enterpriseId" IN (
        ${Prisma.join(formerIds.slice(matching, matching * 2))}
      )
    `);
    const legalTrigramName = "GammaLegalRepresentative";
    await tx.$executeRaw(Prisma.sql`
      UPDATE "EnterpriseArchive"
      SET
        "legalRepresentative" = ${legalTrigramName},
        "normalizedLegalRepresentative" = ${legalTrigramName}
      WHERE "id" IN (
        ${Prisma.join(legalIds.slice(matching, matching * 2))}
      )
    `);
  }, { timeout: 120_000 });

  fixtureIds.push(...currentIds, ...formerIds, ...legalIds);
  await prisma.$executeRawUnsafe(
    'VACUUM (ANALYZE) "EnterpriseArchive"',
  );
  await prisma.$executeRawUnsafe(
    'VACUUM (ANALYZE) "EnterpriseFormerName"',
  );

  return {
    current: {
      query: "华东索引",
      expectedIds: currentIds.slice(0, matching),
    },
    former: {
      query: "华南档案",
      expectedIds: formerIds.slice(0, matching),
      formerName: formerIds[0]
        ? `${suffix}华南档案服务有限公司1`
        : "",
    },
    legalRepresentative: {
      query: "周慕云",
      expectedIds: legalIds.slice(0, matching),
    },
    trigramPlan: {
      current: {
        query: "AlphaCurrentTeknology",
        expectedIds: currentIds.slice(matching, matching * 2),
      },
      former: {
        query: "BetaFormerServises",
        expectedIds: formerIds.slice(matching, matching * 2),
      },
      legalRepresentative: {
        query: "GammaLegalRepresantative",
        expectedIds: legalIds.slice(matching, matching * 2),
      },
    },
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

async function createTwoCharExactCorpus(count = 55) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const updatedAt = new Date("2026-11-04T00:00:00.000Z");
  const exactIds = Array.from(
    { length: count },
    (_, index) =>
      `two-char-exact-${suffix}-${String(index).padStart(3, "0")}`,
  );
  const internalId = `two-char-internal-${suffix}`;

  await prisma.enterpriseArchive.createMany({
    data: [
      ...exactIds.map((id, index) => ({
        id,
        name: "索引",
        normalizedName: "索引",
        unifiedSocialCreditCodeEncrypted: `two-char-encrypted-${index}`,
        unifiedSocialCreditCodeBlind: createHash("sha256")
          .update(id)
          .digest("hex"),
        unifiedSocialCreditCodeLast4: "TEST",
        legalRepresentative: null,
        normalizedLegalRepresentative: null,
        registrationStatus: "存续",
        industry: "软件业",
        province: "广东省",
        city: "广州市",
        district: "天河区",
        sourceType: "MANUAL" as const,
        createdAt: updatedAt,
        updatedAt,
      })),
      {
        id: internalId,
        name: "华东索引科技有限公司",
        normalizedName: "华东索引科技有限公司",
        unifiedSocialCreditCodeEncrypted: "two-char-internal-encrypted",
        unifiedSocialCreditCodeBlind: createHash("sha256")
          .update(internalId)
          .digest("hex"),
        unifiedSocialCreditCodeLast4: "TEST",
        legalRepresentative: null,
        normalizedLegalRepresentative: null,
        registrationStatus: "存续",
        industry: "软件业",
        province: "广东省",
        city: "广州市",
        district: "天河区",
        sourceType: "MANUAL" as const,
        createdAt: updatedAt,
        updatedAt,
      },
    ],
  });
  fixtureIds.push(...exactIds, internalId);

  return {
    query: "索引",
    expectedTop30: exactIds.slice(0, 30),
    internalId,
  };
}

async function createHighConfidenceNameCorpus(count = 55) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const updatedAt = new Date("2026-11-05T00:00:00.000Z");
  const exactIds = Array.from(
    { length: count },
    (_, index) =>
      `high-confidence-exact-${suffix}-${String(index).padStart(3, "0")}`,
  );
  const prefixIds = Array.from(
    { length: count },
    (_, index) =>
      `high-confidence-prefix-${suffix}-${String(index).padStart(3, "0")}`,
  );

  await prisma.enterpriseArchive.createMany({
    data: [
      ...exactIds.map((id, index) => ({
        id,
        name: "高置信保留",
        normalizedName: "高置信保留",
        unifiedSocialCreditCodeEncrypted: `high-exact-encrypted-${index}`,
        unifiedSocialCreditCodeBlind: createHash("sha256")
          .update(id)
          .digest("hex"),
        unifiedSocialCreditCodeLast4: "TEST",
        legalRepresentative: null,
        normalizedLegalRepresentative: null,
        registrationStatus: "存续",
        industry: "软件业",
        province: "广东省",
        city: "广州市",
        district: "天河区",
        sourceType: "MANUAL" as const,
        createdAt: updatedAt,
        updatedAt,
      })),
      ...prefixIds.map((id, index) => ({
        id,
        name: `高置信保留科技有限公司${index}`,
        normalizedName: `高置信保留科技有限公司${index}`,
        unifiedSocialCreditCodeEncrypted: `high-prefix-encrypted-${index}`,
        unifiedSocialCreditCodeBlind: createHash("sha256")
          .update(id)
          .digest("hex"),
        unifiedSocialCreditCodeLast4: "TEST",
        legalRepresentative: null,
        normalizedLegalRepresentative: null,
        registrationStatus: "存续",
        industry: "软件业",
        province: "广东省",
        city: "广州市",
        district: "天河区",
        sourceType: "MANUAL" as const,
        createdAt: updatedAt,
        updatedAt,
      })),
    ],
  });
  fixtureIds.push(...exactIds, ...prefixIds);

  return {
    query: "高置信保留",
    expectedExactTop30: exactIds.slice(0, 30),
  };
}

async function createFormerAliasCorpus(aliasCount = 100, peers = 30) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const updatedAt = new Date("2026-11-06T00:00:00.000Z");
  const targetId = `former-alias-${suffix}-000`;
  const peerIds = Array.from(
    { length: peers },
    (_, index) =>
      `former-alias-${suffix}-${String(index + 1).padStart(3, "0")}`,
  );
  const ids = [targetId, ...peerIds];

  await prisma.enterpriseArchive.createMany({
    data: ids.map((id, index) => ({
      id,
      name: `曾用名去重测试企业${suffix}${index}`,
      normalizedName: `曾用名去重测试企业${suffix}${index}`,
      unifiedSocialCreditCodeEncrypted: `former-alias-encrypted-${index}`,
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
      sourceType: "MANUAL" as const,
      createdAt: updatedAt,
      updatedAt,
    })),
  });
  await prisma.enterpriseFormerName.createMany({
    data: [
      ...Array.from({ length: aliasCount }, (_, index) => ({
        id: `${targetId}-former-${String(index).padStart(3, "0")}`,
        enterpriseId: targetId,
        name: `曾用名重复目标历史企业${index}有限公司`,
        normalizedName: `曾用名重复目标历史企业${index}有限公司`,
        isSourceManaged: false,
        createdAt: updatedAt,
      })),
      ...peerIds.map((id, index) => ({
        id: `${id}-former`,
        enterpriseId: id,
        name: `曾用名重复其他历史企业${index}有限公司`,
        normalizedName: `曾用名重复其他历史企业${index}有限公司`,
        isSourceManaged: false,
        createdAt: updatedAt,
      })),
    ],
  });
  fixtureIds.push(...ids);

  return {
    query: "曾用名重复",
    targetId,
    peerIds,
  };
}

async function createPrefixTieCorpus(count = 55) {
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  const baseUpdatedAt = new Date("2026-11-07T00:00:00.000Z");
  const ids = Array.from(
    { length: count },
    (_, index) =>
      `prefix-tie-${suffix}-${String(index).padStart(3, "0")}`,
  );

  await prisma.enterpriseArchive.createMany({
    data: ids.map((id, index) => {
      const updatedAt = new Date(
        baseUpdatedAt.getTime() - index * 60_000,
      );
      return {
        id,
        name: `前缀稳定${"甲".repeat(count - index)}有限公司`,
        normalizedName: `前缀稳定${"甲".repeat(count - index)}有限公司`,
        unifiedSocialCreditCodeEncrypted: `prefix-tie-encrypted-${index}`,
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
        sourceType: "MANUAL" as const,
        createdAt: updatedAt,
        updatedAt,
      };
    }),
  });
  fixtureIds.push(...ids);

  return {
    query: "前缀稳定",
    expectedTop30: ids.slice(0, 30),
  };
}

type PlanRow = {
  "QUERY PLAN": unknown;
};

type PlanNode = Record<string, unknown> & {
  "Node Type"?: string;
  "Relation Name"?: string;
  "Index Name"?: string;
};

function collectPlanNodes(value: unknown, nodes: PlanNode[] = []): PlanNode[] {
  if (Array.isArray(value)) {
    for (const item of value) collectPlanNodes(item, nodes);
    return nodes;
  }
  if (typeof value === "string" && value.trim().startsWith("[")) {
    try {
      collectPlanNodes(JSON.parse(value) as unknown, nodes);
    } catch {
      // Non-JSON planner text cannot contain the structured nodes we assert.
    }
    return nodes;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record["Node Type"] === "string") {
      nodes.push(record as PlanNode);
    }
    for (const nested of Object.values(record)) {
      collectPlanNodes(nested, nodes);
    }
  }
  return nodes;
}

async function explainNaturalPlan(
  query: Prisma.Sql,
  threshold: number,
): Promise<PlanNode[]> {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT set_config(
        'pg_trgm.similarity_threshold',
        ${String(threshold)},
        true
      )
    `;
    return tx.$queryRaw<PlanRow[]>(
      Prisma.sql`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        ${query}
      `,
    );
  });
  return collectPlanNodes(rows);
}

function expectNaturalTrigramPlan(
  nodes: PlanNode[],
  indexName: string,
) {
  const summary = JSON.stringify(
    nodes.map((node) => ({
      nodeType: node["Node Type"],
      relation: node["Relation Name"],
      index: node["Index Name"],
    })),
  );
  expect(
    nodes.some((node) => node["Index Name"] === indexName),
    summary,
  ).toBe(true);
  // Candidate SQL always UNIONs deterministic exact/prefix/contains fallback
  // branches. PostgreSQL may choose sequential scans for those branches while
  // still using the asserted trigram GIN index for the fuzzy branch.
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
    { timeout: 120_000 },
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
}, 120_000);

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

    it("C locale 下当前名、曾用名和法人 exact/prefix/contains fallback 仍命中且法人空值安全", async () => {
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

      const nameContains = await searchEnterpriseArchives(
        "星河科技",
        {},
        prisma,
      );
      const nameContainsRank = nameContains.find(
        (item) => item.id === target.id,
      )?.rank;
      expect(nameContainsRank).toBeGreaterThan(0);
      expect(nameContainsRank).toBeLessThanOrEqual(600);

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
      const [formerSimilarity] = await prisma.$queryRaw<
        Array<{ similarity: number }>
      >(Prisma.sql`
        SELECT similarity(
          ${target.formerName},
          ${"星河网络"}
        )::double precision AS "similarity"
      `);
      expect(formerSimilarity?.similarity).toBeLessThan(
        ENTERPRISE_NAME_SIMILARITY_THRESHOLD,
      );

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
        rank: 700,
      });
    });

    it("C locale 下法人精确、前缀、包含 fallback 命中且保留真实 trigram 模糊匹配", async () => {
      const query = "测试法人甲";
      const exact = await createEnterpriseFixture({
        label: "法人精确命中企业",
        legalRepresentative: query,
        industry: "C locale 法律检索业",
      });
      const prefix = await createEnterpriseFixture({
        label: "法人前缀命中企业",
        legalRepresentative: `${query}乙`,
      });
      const contains = await createEnterpriseFixture({
        label: "法人包含命中企业",
        legalRepresentative: `华东${query}工作室`,
      });
      const deleted = await createEnterpriseFixture({
        label: "法人删除企业",
        legalRepresentative: query,
        deletedAt: new Date("2026-12-05T00:00:00.000Z"),
      });
      const filteredOut = await createEnterpriseFixture({
        label: "法人筛选外企业",
        legalRepresentative: query,
        industry: "其他行业",
      });
      const latinTypo = await createEnterpriseFixture({
        label: "Latin typo enterprise",
        legalRepresentative: "Acme Legal Representative",
      });

      const [cLocaleSimilarity] = await prisma.$queryRaw<
        Array<{ similarity: number }>
      >(Prisma.sql`
        SELECT similarity(
          ${query} COLLATE "C",
          ${query} COLLATE "C"
        )::double precision AS "similarity"
      `);
      expect(cLocaleSimilarity?.similarity).toBeTypeOf("number");
      expect(Number.isFinite(cLocaleSimilarity?.similarity)).toBe(true);
      expect(cLocaleSimilarity?.similarity).toBeGreaterThanOrEqual(0);
      expect(cLocaleSimilarity?.similarity).toBeLessThanOrEqual(1);

      const directRows = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT set_config(
            'pg_trgm.similarity_threshold',
            ${String(ENTERPRISE_NAME_SIMILARITY_THRESHOLD)},
            true
          )
        `;
        return tx.$queryRaw<
          Array<{ id: string; similarity: number }>
        >(buildEnterpriseLegalRepresentativeCandidateQuery(query));
      });
      expect(directRows).toContainEqual(
        expect.objectContaining({ id: exact.id, similarity: 1 }),
      );
      expect(
        directRows.filter((item) => item.id === exact.id),
      ).toHaveLength(1);
      expect(directRows.some((item) => item.id === deleted.id)).toBe(false);

      const results = await searchEnterpriseArchives(query, {}, prisma);
      expect(results).toContainEqual(
        expect.objectContaining({ id: exact.id, rank: 400 }),
      );
      expect(results).toContainEqual(
        expect.objectContaining({ id: prefix.id, rank: 320 }),
      );
      expect(results).toContainEqual(
        expect.objectContaining({ id: contains.id, rank: 240 }),
      );
      expect(results.filter((item) => item.id === exact.id)).toHaveLength(1);
      expect(results.some((item) => item.id === deleted.id)).toBe(false);

      const filtered = await searchEnterpriseArchives(
        query,
        {
          filters: {
            industry: "C locale 法律检索业",
          },
        },
        prisma,
      );
      expect(filtered).toMatchObject([
        { id: exact.id, rank: 400 },
      ]);
      expect(
        filtered.some((item) => item.id === filteredOut.id),
      ).toBe(false);

      const latinQuery = "Acme Legal Representativ";
      const [latinSimilarity] = await prisma.$queryRaw<
        Array<{ similarity: number }>
      >(Prisma.sql`
        SELECT similarity(
          "normalizedLegalRepresentative",
          ${latinQuery}
        )::double precision AS "similarity"
        FROM "EnterpriseArchive"
        WHERE "id" = ${latinTypo.id}
      `);
      expect(latinSimilarity?.similarity).toBeGreaterThanOrEqual(
        LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
      );
      await expect(
        searchEnterpriseArchives(latinQuery, {}, prisma),
      ).resolves.toContainEqual(
        expect.objectContaining({ id: latinTypo.id }),
      );
    });

    it("法人候选与评分共同使用 0.35 阈值并排除阈值下方命中", async () => {
      const query = "abcdefgh";
      const candidates = await prisma.$queryRaw<
        Array<{ similarity: number; value: string }>
      >(Prisma.sql`
        SELECT
          'abcd' || substr(md5(i::text), 1, 8) AS "value",
          similarity(
            'abcd' || substr(md5(i::text), 1, 8),
            ${query}
          )::double precision AS "similarity"
        FROM generate_series(1, 10000) AS i
        ORDER BY abs(
          similarity(
            'abcd' || substr(md5(i::text), 1, 8),
            ${query}
          ) - ${LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD}
        )
        LIMIT 40
      `);
      const below = candidates.find(
        (item) =>
          item.similarity < LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
      );
      const atOrAbove = candidates.find(
        (item) =>
          item.similarity >= LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
      );
      expect(below).toBeDefined();
      expect(atOrAbove).toBeDefined();

      const belowFixture = await createEnterpriseFixture({
        label: "法人阈值下方企业",
        legalRepresentative: below!.value,
      });
      const aboveFixture = await createEnterpriseFixture({
        label: "法人阈值命中的企业",
        legalRepresentative: atOrAbove!.value,
      });
      const directRows = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT set_config(
            'pg_trgm.similarity_threshold',
            ${String(ENTERPRISE_NAME_SIMILARITY_THRESHOLD)},
            true
          )
        `;
        return tx.$queryRaw<
          Array<{ id: string; similarity: number }>
        >(
          buildEnterpriseLegalRepresentativeCandidateQuery(query),
        );
      });
      expect(directRows.some((item) => item.id === belowFixture.id)).toBe(false);
      expect(
        directRows.find((item) => item.id === aboveFixture.id)?.similarity,
      ).toBeGreaterThanOrEqual(LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD);
      expect(
        directRows.every(
          (item) =>
            item.similarity >= LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
        ),
      ).toBe(true);

      const results = await searchEnterpriseArchives(query, {}, prisma);

      expect(results.some((item) => item.id === belowFixture.id)).toBe(false);
      expect(
        results.find((item) => item.id === aboveFixture.id)?.rank,
      ).toBeCloseTo(400 * atOrAbove!.similarity, 6);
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

      const exact = await searchEnterpriseArchives(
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
      expect(exact[0]).toMatchObject({ id: target.id, rank: 800 });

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

    it("两字精确候选按稳定顺序截断 Top30", async () => {
      const corpus = await createTwoCharExactCorpus();

      const results = await searchEnterpriseArchives(
        corpus.query,
        {},
        prisma,
      );

      expect(results.map((item) => item.id)).toEqual(
        corpus.expectedTop30,
      );
    });

    it("两字 query 通过受限 fallback 命中当前名、曾用名和法人前缀", async () => {
      const current = await createEnterpriseFixture({
        label: "华为技术有限公司",
      });
      const former = await createEnterpriseFixture({
        label: "远山通信有限公司",
        formerName: "华为通信有限公司",
      });
      const legal = await createEnterpriseFixture({
        label: "法人华为检索企业有限公司",
        legalRepresentative: "华为技术",
      });

      const results = await searchEnterpriseArchives("华为", {}, prisma);

      expect(results.find((item) => item.id === current.id)?.rank).toBe(700);
      expect(results.find((item) => item.id === former.id)?.rank).toBe(700);
      expect(
        results.find((item) => item.id === legal.id)?.rank,
      ).toBeGreaterThan(0);
    });

    it("两字真实 Prisma 交互事务携带 2.5 秒总超时，三字不携带", async () => {
      const target = await createEnterpriseFixture({
        label: "华为事务超时企业有限公司",
      });
      const transactionOptions: Array<{ timeout: number } | undefined> = [];
      const database = {
        enterpriseArchive: prisma.enterpriseArchive,
        enterpriseIdentifier: prisma.enterpriseIdentifier,
        enterprisePhone: prisma.enterprisePhone,
        enterpriseEmail: prisma.enterpriseEmail,
        $queryRaw: prisma.$queryRaw.bind(prisma),
        $transaction: (
          callback: Parameters<typeof prisma.$transaction>[0],
          options?: { timeout: number },
        ) => {
          transactionOptions.push(options);
          return prisma.$transaction(callback as never, options);
        },
      } as unknown as EnterpriseSearchDatabase;

      await searchEnterpriseArchives("华为", {}, database);
      await searchEnterpriseArchives(target.name, {}, database);

      expect(transactionOptions).toEqual([
        { timeout: TWO_CHARACTER_SEARCH_TRANSACTION_TIMEOUT_MS },
        undefined,
      ]);
    });

    it("固定 700 分前缀层在 LIMIT 前按 updatedAt 和 ID 稳定排序", async () => {
      const corpus = await createPrefixTieCorpus();

      const results = await searchEnterpriseArchives(
        corpus.query,
        {},
        prisma,
      );

      expect(results.map((item) => item.id)).toEqual(corpus.expectedTop30);
    });

    it("一家企业 100 个曾用名在 LIMIT 前按企业收敛，不挤占其他企业", async () => {
      const corpus = await createFormerAliasCorpus();

      const results = await searchEnterpriseArchives(
        corpus.query,
        {},
        prisma,
      );

      expect(results).toHaveLength(30);
      expect(results.filter((item) => item.id === corpus.targetId)).toHaveLength(
        1,
      );
      expect(
        corpus.peerIds.some((id) => results.some((item) => item.id === id)),
      ).toBe(true);
    });

    it("超过 50 个精确命中时高置信分支不会被前缀或模糊结果挤出 Top30", async () => {
      const corpus = await createHighConfidenceNameCorpus();

      const results = await searchEnterpriseArchives(
        corpus.query,
        {},
        prisma,
      );

      expect(results.map((item) => item.id)).toEqual(
        corpus.expectedExactTop30,
      );
    });

    it("两字和三字候选 builder 在真实 PostgreSQL 中可执行", async () => {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT set_config(
            'pg_trgm.similarity_threshold',
            ${String(ENTERPRISE_NAME_SIMILARITY_THRESHOLD)},
            true
          )
        `;
        await tx.$queryRaw`
          SELECT set_config(
            'statement_timeout',
            ${`${TWO_CHARACTER_SEARCH_STATEMENT_TIMEOUT_MS}ms`},
            true
          )
        `;
        await tx.$queryRaw(
          buildEnterpriseNameCandidateQuery("华为"),
        );
        await tx.$queryRaw(
          buildEnterpriseLegalRepresentativeCandidateQuery("华为"),
        );
        await tx.$queryRaw(
          buildEnterpriseNameCandidateQuery("华为技术"),
        );
        await tx.$queryRaw(
          buildEnterpriseLegalRepresentativeCandidateQuery("华为技术"),
        );
      });
    });

    it("数千行 ASCII 语料自然计划分别命中当前名、曾用名和法人 trigram GIN 索引", async () => {
      const corpus = await createLargeSearchCorpus();

      const current = await searchEnterpriseArchives(
        corpus.trigramPlan.current.query,
        {},
        prisma,
      );
      expect(
        current.some((item) =>
          corpus.trigramPlan.current.expectedIds.includes(item.id),
        ),
      ).toBe(true);
      expectNaturalTrigramPlan(
        await explainNaturalPlan(
          buildEnterpriseNameCandidateQuery(
            corpus.trigramPlan.current.query,
          ),
          ENTERPRISE_NAME_SIMILARITY_THRESHOLD,
        ),
        "EnterpriseArchive_normalizedName_trgm",
      );

      const former = await searchEnterpriseArchives(
        corpus.trigramPlan.former.query,
        {},
        prisma,
      );
      expect(
        former.some((item) =>
          corpus.trigramPlan.former.expectedIds.includes(item.id),
        ),
      ).toBe(true);
      expectNaturalTrigramPlan(
        await explainNaturalPlan(
          buildEnterpriseNameCandidateQuery(
            corpus.trigramPlan.former.query,
          ),
          ENTERPRISE_NAME_SIMILARITY_THRESHOLD,
        ),
        "EnterpriseFormerName_normalizedName_trgm",
      );

      const legalRepresentative = await searchEnterpriseArchives(
        corpus.trigramPlan.legalRepresentative.query,
        {},
        prisma,
      );
      expect(
        legalRepresentative.some((item) =>
          corpus.trigramPlan.legalRepresentative.expectedIds.includes(
            item.id,
          ),
        ),
      ).toBe(true);
      expectNaturalTrigramPlan(
        await explainNaturalPlan(
          buildEnterpriseLegalRepresentativeCandidateQuery(
            corpus.trigramPlan.legalRepresentative.query,
          ),
          LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD,
        ),
        "EnterpriseArchive_legalRepresentative_trgm",
      );
    }, 180_000);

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
