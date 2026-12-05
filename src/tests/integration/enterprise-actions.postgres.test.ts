// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  afterAll,
  afterEach,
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
  searchEnterprises,
  type EnterpriseSearchActionDatabase,
} from "@/server/enterprise/actions";
import {
  searchEnterpriseArchives as searchEnterpriseCore,
  type EnterpriseSearchResult,
} from "@/server/enterprise/search";
import {
  getEnterpriseArchive,
  type EnterpriseDetailDatabase,
} from "@/server/enterprise/detail";
import type { AuditParams } from "@/server/audit";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;
const PII_PHONE = "13800000000";
const FULL_USCC = "91440300MA5T000001";

let prisma: PrismaClient;
let actorId: string;
const enterpriseIds: string[] = [];
const clientIds: string[] = [];
const matterIds: string[] = [];
const temporaryUserIds: string[] = [];

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitFor(signal: Promise<void>, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      signal,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`等待并发屏障超时：${label}`)),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function actorSession() {
  return {
    user: {
      id: actorId,
      role: "PRINCIPAL_LAWYER",
    },
  };
}

async function auditWith(
  tx: Prisma.TransactionClient,
  params: AuditParams,
) {
  await tx.auditLog.create({
    data: {
      userId: params.userId,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      detail: params.detail as Prisma.InputJsonValue | undefined,
    },
  });
}

async function createFixture(options: {
  deletedAt?: Date | null;
  uscc?: string;
} = {}) {
  const suffix = randomUUID();
  const uscc = sealEnterpriseUscc(options.uscc ?? FULL_USCC);
  const phone = sealEnterpriseContact("PHONE", PII_PHONE);
  const email = sealEnterpriseContact(
    "EMAIL",
    `enterprise-${suffix}@example.test`,
  );
  const identifier = sealEnterpriseIdentifier(
    "TAXPAYER_ID",
    `ID${suffix.replace(/-/g, "").slice(0, 12).toUpperCase()}`,
  );
  const enterprise = await prisma.enterpriseArchive.create({
    data: {
      id: `enterprise-actions-${suffix}`,
      name: "企业查询接口集成测试有限公司",
      normalizedName: "企业查询接口集成测试有限公司",
      unifiedSocialCreditCodeEncrypted: uscc.encryptedValue,
      unifiedSocialCreditCodeBlind: uscc.blindIndex,
      unifiedSocialCreditCodeLast4: uscc.last4,
      legalRepresentative: "测试法人",
      registrationStatus: "存续",
      enterpriseType: "有限责任公司",
      registeredCapitalRaw: "1000万人民币",
      registeredCapitalAmount: "10000000.0000",
      registeredCapitalCurrency: "CNY",
      registeredCapitalUnit: "万",
      province: "广东省",
      city: "深圳市",
      district: "南山区",
      registeredAddress: "注册地址",
      annualReportAddress: "年报地址",
      industry: "软件和信息技术服务业",
      insuredCount: 18,
      website: "https://example.test",
      businessScope: "软件开发与技术服务",
      notes: "人工备注",
      sourceType: "MANUAL",
      deletedAt: options.deletedAt ?? null,
      phones: {
        create: {
          encryptedValue: phone.encryptedValue,
          blindIndex: phone.blindIndex,
          last4: phone.last4,
          kind: "PRIMARY",
          isSourceManaged: false,
        },
      },
      emails: {
        create: {
          encryptedValue: email.encryptedValue,
          blindIndex: email.blindIndex,
          last4: email.last4,
          kind: "PRIMARY",
          isSourceManaged: false,
        },
      },
      formerNames: {
        create: {
          name: "企业查询接口旧名有限公司",
          normalizedName: "企业查询接口旧名有限公司",
          isSourceManaged: false,
        },
      },
      identifiers: {
        create: {
          type: "TAXPAYER_ID",
          encryptedValue: identifier.encryptedValue,
          blindIndex: identifier.blindIndex,
          last4: identifier.last4,
          isSourceManaged: false,
        },
      },
    },
    select: { id: true },
  });
  enterpriseIds.push(enterprise.id);
  const client = await prisma.client.create({
    data: {
      name: "企业查询关联客户有限公司",
      type: "COMPANY",
      enterpriseArchiveId: enterprise.id,
    },
    select: { id: true },
  });
  clientIds.push(client.id);
  return {
    clientId: client.id,
    enterpriseId: enterprise.id,
    encryptedUscc: uscc.encryptedValue,
    encryptedPhone: phone.encryptedValue,
  };
}

async function createLinkedClientVisibilityFixture() {
  const fixture = await createFixture();
  const suffix = randomUUID();
  const otherUser = await prisma.user.create({
    data: {
      name: "企业档案客户可见性测试",
      email: `enterprise-visibility-${suffix}@example.test`,
      passwordHash: "integration-test",
      role: "LAWYER",
    },
    select: { id: true },
  });
  temporaryUserIds.push(otherUser.id);
  const ownClient = await prisma.client.create({
    data: {
      name: `律师本人客户-${suffix}`,
      type: "COMPANY",
      enterpriseArchiveId: fixture.enterpriseId,
    },
    select: { id: true, name: true },
  });
  const otherClient = await prisma.client.create({
    data: {
      name: `其他律师客户-${suffix}`,
      type: "COMPANY",
      enterpriseArchiveId: fixture.enterpriseId,
    },
    select: { id: true, name: true },
  });
  clientIds.push(ownClient.id, otherClient.id);
  const ownMatter = await prisma.matter.create({
    data: {
      internalCode: `ENT-VIS-OWN-${suffix}`,
      title: "企业档案本人客户案件",
      ownerId: actorId,
      primaryClientId: ownClient.id,
    },
    select: { id: true },
  });
  const otherMatter = await prisma.matter.create({
    data: {
      internalCode: `ENT-VIS-OTHER-${suffix}`,
      title: "企业档案其他律师客户案件",
      ownerId: otherUser.id,
      primaryClientId: otherClient.id,
    },
    select: { id: true },
  });
  matterIds.push(ownMatter.id, otherMatter.id);
  return {
    ...fixture,
    otherClient,
    ownClient,
  };
}

function searchResult(
  id: string,
  name: string,
  rank: number,
): EnterpriseSearchResult {
  return {
    id,
    name,
    unifiedSocialCreditCodeLast4: FULL_USCC.slice(-4),
    legalRepresentative: "测试法人",
    registrationStatus: "存续",
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    industry: "软件和信息技术服务业",
    updatedAt: new Date("2026-12-03T00:00:00.000Z"),
    rank,
  };
}

async function destroyFixtures() {
  if (!prisma) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SET LOCAL session_replication_role = replica",
    );
    if (enterpriseIds.length > 0) {
      await tx.auditLog.deleteMany({
        where: { targetId: { in: enterpriseIds } },
      });
      await tx.enterprisePhone.deleteMany({
        where: { enterpriseId: { in: enterpriseIds } },
      });
      await tx.enterpriseEmail.deleteMany({
        where: { enterpriseId: { in: enterpriseIds } },
      });
      await tx.enterpriseFormerName.deleteMany({
        where: { enterpriseId: { in: enterpriseIds } },
      });
      await tx.enterpriseIdentifier.deleteMany({
        where: { enterpriseId: { in: enterpriseIds } },
      });
    }
    if (matterIds.length > 0) {
      await tx.matter.deleteMany({ where: { id: { in: matterIds } } });
    }
    if (clientIds.length > 0) {
      await tx.client.deleteMany({ where: { id: { in: clientIds } } });
    }
    if (temporaryUserIds.length > 0) {
      await tx.user.deleteMany({ where: { id: { in: temporaryUserIds } } });
    }
    if (enterpriseIds.length > 0) {
      await tx.enterpriseArchive.deleteMany({
        where: { id: { in: enterpriseIds } },
      });
    }
  });
  enterpriseIds.length = 0;
  clientIds.length = 0;
  matterIds.length = 0;
  temporaryUserIds.length = 0;
}

beforeAll(async () => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 19).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
  const actor = await prisma.user.create({
    data: {
      name: "企业查询接口集成测试",
      email: `enterprise-actions-${randomUUID()}@example.test`,
      passwordHash: "integration-test",
      role: "PRINCIPAL_LAWYER",
    },
    select: { id: true },
  });
  actorId = actor.id;
});

afterEach(async () => {
  await destroyFixtures();
}, 30_000);

afterAll(async () => {
  if (!prisma) return;
  await destroyFixtures();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SET LOCAL session_replication_role = replica",
    );
    await tx.auditLog.deleteMany({ where: { userId: actorId } });
    await tx.user.delete({ where: { id: actorId } });
  });
  await prisma.$disconnect();
});

if (postgresConfig.mode === "fail") {
  describe("企业查询接口 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "企业查询接口 PostgreSQL 集成",
  () => {
    it("唯一 USCC 搜索解密 DTO、mask 电话并写入无 PII 精确审计", async () => {
      const fixture = await createFixture();

      const result = await searchEnterprises(
        { query: FULL_USCC },
        {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseSearchActionDatabase,
          auditTx: auditWith,
        },
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: fixture.enterpriseId,
        unifiedSocialCreditCode: FULL_USCC,
        maskedPrimaryPhone: "***0000",
      });
      expect(JSON.stringify(result)).not.toContain(PII_PHONE);
      expect(JSON.stringify(result)).not.toContain(fixture.encryptedPhone);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
          action: "ENTERPRISE_SEARCH_EXACT",
          targetId: fixture.enterpriseId,
        },
      });
      expect(audit.detail).toEqual({ matchType: "USCC" });
      expect(JSON.stringify(audit)).not.toContain(FULL_USCC);
      expect(JSON.stringify(audit)).not.toContain(PII_PHONE);
    });

    it("详情返回完整 USCC、mask 联系方式、关联 Client 和空 SalesLead", async () => {
      const fixture = await createFixture();

      const detail = await getEnterpriseArchive(
        fixture.enterpriseId,
        {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseDetailDatabase,
          auditTx: auditWith,
        },
      );

      expect(detail).toMatchObject({
        id: fixture.enterpriseId,
        unifiedSocialCreditCode: FULL_USCC,
        linkedClients: [
          {
            id: fixture.clientId,
            name: "企业查询关联客户有限公司",
          },
        ],
        salesLeads: [],
      });
      expect(detail.phones[0]).toMatchObject({
        maskedValue: "***0000",
        last4: "0000",
      });
      expect(detail.emails[0].maskedValue).toMatch(/^\*\*\*/);
      const serialized = JSON.stringify(detail);
      expect(serialized).not.toContain(fixture.encryptedUscc);
      expect(serialized).not.toContain(fixture.encryptedPhone);
      expect(serialized).not.toContain(PII_PHONE);
      expect(
        await prisma.auditLog.count({
          where: {
            action: "ENTERPRISE_DETAIL_OPEN",
            targetId: fixture.enterpriseId,
          },
        }),
      ).toBe(1);
    });

    it("关联客户按当前用户客户读取权限过滤", async () => {
      const fixture = await createLinkedClientVisibilityFixture();

      const advisor = await getEnterpriseArchive(fixture.enterpriseId, {
        requireEnterpriseSession: async () => ({
          user: { id: actorId, role: "CLIENT_ADVISOR" },
        }),
        db: prisma as unknown as EnterpriseDetailDatabase,
        auditTx: auditWith,
      });
      expect(advisor.linkedClients).toEqual([]);

      const lawyer = await getEnterpriseArchive(fixture.enterpriseId, {
        requireEnterpriseSession: async () => ({
          user: { id: actorId, role: "LAWYER" },
        }),
        db: prisma as unknown as EnterpriseDetailDatabase,
        auditTx: auditWith,
      });
      expect(lawyer.linkedClients).toEqual([fixture.ownClient]);

      const principal = await getEnterpriseArchive(fixture.enterpriseId, {
        requireEnterpriseSession: async () => actorSession(),
        db: prisma as unknown as EnterpriseDetailDatabase,
        auditTx: auditWith,
      });
      expect(principal.linkedClients).toEqual(
        expect.arrayContaining([
          fixture.ownClient,
          fixture.otherClient,
          {
            id: fixture.clientId,
            name: "企业查询关联客户有限公司",
          },
        ]),
      );
      expect(principal.linkedClients).toHaveLength(3);
    });

    it("软删除企业不进入搜索且详情返回不存在", async () => {
      const fixture = await createFixture({
        deletedAt: new Date("2026-12-03T00:00:00.000Z"),
      });

      const search = await searchEnterprises(
        { query: FULL_USCC },
        {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseSearchActionDatabase,
          auditTx: auditWith,
        },
      );
      expect(search.items).toEqual([]);
      expect(search.total).toBe(0);
      await expect(
        getEnterpriseArchive(fixture.enterpriseId, {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseDetailDatabase,
          auditTx: auditWith,
        }),
      ).rejects.toThrow("企业档案不存在");
      expect(
        await prisma.auditLog.count({
          where: { targetId: fixture.enterpriseId },
        }),
      ).toBe(0);
    });

    it("搜索快照期间并发软删除不阻塞，当前快照返回且下一请求排除", async () => {
      const fixture = await createFixture();
      const snapshotReady = deferred();
      const release = deferred();
      const searchPromise = searchEnterprises(
        { query: FULL_USCC },
        {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseSearchActionDatabase,
          auditTx: async (tx, params) => {
            snapshotReady.resolve();
            await release.promise;
            await auditWith(tx, params);
          },
        },
      );
      await waitFor(snapshotReady.promise, "搜索快照就绪");

      await prisma.enterpriseArchive.update({
        where: { id: fixture.enterpriseId },
        data: { deletedAt: new Date("2026-12-03T02:00:00.000Z") },
      });

      release.resolve();
      await expect(searchPromise).resolves.toMatchObject({
        total: 1,
        atLimit: false,
        items: [{ id: fixture.enterpriseId }],
      });
      await expect(
        searchEnterprises(
          { query: FULL_USCC },
          {
            requireEnterpriseSession: async () => actorSession(),
            db: prisma as unknown as EnterpriseSearchActionDatabase,
            auditTx: auditWith,
          },
        ),
      ).resolves.toMatchObject({
        total: 0,
        items: [],
        atLimit: false,
      });
    }, 20_000);

    it("B→A 企业锁事务与 A/B 搜索结果快照并发无 40P01", async () => {
      const first = await createFixture();
      const second = await createFixture({
        uscc: "91440300MA5T000002",
      });
      const lockedSecond = deferred();
      const releaseImport = deferred();
      const importLockPromise = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "EnterpriseArchive"
            WHERE "id" = ${second.enterpriseId}
            FOR UPDATE
          `);
          lockedSecond.resolve();
          await releaseImport.promise;
          await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "EnterpriseArchive"
            WHERE "id" = ${first.enterpriseId}
            FOR UPDATE
          `);
        },
        { timeout: 20_000 },
      );
      await waitFor(lockedSecond.promise, "模拟导入锁住第二企业");

      const searchPromise = searchEnterprises(
        { query: "并发搜索" },
        {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseSearchActionDatabase,
          searchEnterpriseArchives: async () => [
            searchResult(first.enterpriseId, "企业查询接口集成测试有限公司", 800),
            searchResult(second.enterpriseId, "企业查询接口集成测试有限公司", 700),
          ],
          auditTx: auditWith,
        },
      );

      await expect(searchPromise).resolves.toMatchObject({
        total: 2,
        atLimit: false,
      });
      releaseImport.resolve();
      await expect(importLockPromise).resolves.toBeUndefined();
    }, 20_000);

    it("搜索核心与投影同快照，并发改名当前响应旧值下一响应新值", async () => {
      const fixture = await createFixture();
      const searched = deferred();
      const release = deferred();
      const oldName = "企业查询接口集成测试有限公司";
      const newName = "企业查询接口并发新名称有限公司";
      const first = searchEnterprises(
        { query: FULL_USCC },
        {
          requireEnterpriseSession: async () => actorSession(),
          db: prisma as unknown as EnterpriseSearchActionDatabase,
          searchEnterpriseArchives: async (query, options, db) => {
            const results = await searchEnterpriseCore(query, options, db);
            searched.resolve();
            await release.promise;
            return results;
          },
          auditTx: auditWith,
        },
      );
      await waitFor(searched.promise, "Task9 搜索已建立快照");

      await prisma.enterpriseArchive.update({
        where: { id: fixture.enterpriseId },
        data: {
          name: newName,
          normalizedName: newName,
        },
      });
      release.resolve();

      await expect(first).resolves.toMatchObject({
        total: 1,
        items: [{ id: fixture.enterpriseId, name: oldName }],
      });
      await expect(
        searchEnterprises(
          { query: FULL_USCC },
          {
            requireEnterpriseSession: async () => actorSession(),
            db: prisma as unknown as EnterpriseSearchActionDatabase,
            auditTx: auditWith,
          },
        ),
      ).resolves.toMatchObject({
        total: 1,
        items: [{ id: fixture.enterpriseId, name: newName }],
      });
    }, 20_000);

    it("详情持有企业锁时并发软删除等待事务提交", async () => {
      const fixture = await createFixture();
      const locked = deferred();
      const release = deferred();
      const detailPromise = getEnterpriseArchive(fixture.enterpriseId, {
        requireEnterpriseSession: async () => actorSession(),
        db: prisma as unknown as EnterpriseDetailDatabase,
        auditTx: async (tx, params) => {
          locked.resolve();
          await release.promise;
          await auditWith(tx, params);
        },
      });
      await waitFor(locked.promise, "详情持锁");

      let settled = false;
      const softDelete = prisma.enterpriseArchive
        .update({
          where: { id: fixture.enterpriseId },
          data: { deletedAt: new Date("2026-12-03T03:00:00.000Z") },
        })
        .then(() => {
          settled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);

      release.resolve();
      await expect(detailPromise).resolves.toMatchObject({
        id: fixture.enterpriseId,
      });
      await softDelete;
    }, 20_000);
  },
);
