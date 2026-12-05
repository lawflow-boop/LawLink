// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import {
  decryptEnterpriseContact,
  sealEnterpriseContact,
  sealEnterpriseUscc,
} from "@/lib/enterprise/contact-crypto";
import {
  revealEnterprisePhone,
  revealEnterpriseEmail,
  type EnterprisePhoneRevealAuditParams,
  type EnterprisePhoneRevealDatabase,
  type EnterprisePhoneRevealDeps,
} from "@/server/enterprise/access";
import { upsertEnterprisePhones } from "@/server/enterprise/contact-storage";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;
const PII_PHONE = "13800000000";
const PII_EMAIL = "enterprise-reveal@example.test";

let prisma: PrismaClient;
let actorId: string;
const enterpriseIds: string[] = [];
const phoneIds: string[] = [];
const emailIds: string[] = [];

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

function baseDeps(
  role: "PRINCIPAL_LAWYER" | "CLIENT_ADVISOR",
) {
  return {
    requireEnterpriseSession: async () => ({
      user: { id: actorId, role },
    }),
    db: prisma as unknown as EnterprisePhoneRevealDatabase,
    decrypt: decryptEnterpriseContact,
  };
}

async function createPhoneFixture(options: {
  deletedAt?: Date | null;
} = {}) {
  const suffix = randomUUID();
  const uscc = sealEnterpriseUscc(
    `91440300${suffix.replace(/-/g, "").slice(0, 10).toUpperCase()}`,
  );
  const sealedPhone = sealEnterpriseContact("PHONE", PII_PHONE);
  const sealedEmail = sealEnterpriseContact("EMAIL", PII_EMAIL);
  const enterprise = await prisma.enterpriseArchive.create({
    data: {
      name: `企业审计事务测试${suffix}`,
      normalizedName: `企业审计事务测试${suffix}`,
      unifiedSocialCreditCodeEncrypted: uscc.encryptedValue,
      unifiedSocialCreditCodeBlind: uscc.blindIndex,
      unifiedSocialCreditCodeLast4: uscc.last4,
      sourceType: "MANUAL",
      deletedAt: options.deletedAt ?? null,
    },
    select: { id: true },
  });
  enterpriseIds.push(enterprise.id);
  const phone = await prisma.enterprisePhone.create({
    data: {
      enterpriseId: enterprise.id,
      encryptedValue: sealedPhone.encryptedValue,
      blindIndex: sealedPhone.blindIndex,
      last4: sealedPhone.last4,
      kind: "PRIMARY",
      isSourceManaged: false,
    },
    select: { id: true },
  });
  phoneIds.push(phone.id);
  const email = await prisma.enterpriseEmail.create({
    data: {
      enterpriseId: enterprise.id,
      encryptedValue: sealedEmail.encryptedValue,
      blindIndex: sealedEmail.blindIndex,
      last4: sealedEmail.last4,
      kind: "PRIMARY",
      isSourceManaged: false,
    },
    select: { id: true },
  });
  emailIds.push(email.id);
  return {
    emailId: email.id,
    enterpriseId: enterprise.id,
    encryptedEmail: sealedEmail.encryptedValue,
    phoneId: phone.id,
    encryptedValue: sealedPhone.encryptedValue,
  };
}

async function destroyFixtures() {
  if (!prisma) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SET LOCAL session_replication_role = replica",
    );
    if (phoneIds.length > 0) {
      await tx.auditLog.deleteMany({
        where: { targetId: { in: phoneIds } },
      });
      await tx.enterprisePhone.deleteMany({
        where: { id: { in: phoneIds } },
      });
    }
    if (emailIds.length > 0) {
      await tx.auditLog.deleteMany({
        where: { targetId: { in: emailIds } },
      });
      await tx.enterpriseEmail.deleteMany({
        where: { id: { in: emailIds } },
      });
    }
    if (enterpriseIds.length > 0) {
      await tx.enterpriseArchive.deleteMany({
        where: { id: { in: enterpriseIds } },
      });
    }
  });
  enterpriseIds.length = 0;
  phoneIds.length = 0;
  emailIds.length = 0;
}

beforeAll(async () => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 17).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
  const suffix = randomUUID();
  const actor = await prisma.user.create({
    data: {
      name: "企业揭明文集成测试",
      email: `enterprise-access-${suffix}@example.test`,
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
  describe("企业揭明文 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "企业电话揭明文 PostgreSQL 事务",
  () => {
    it("事务提交后审计行存在，且 detail 不含电话或密文", async () => {
      const fixture = await createPhoneFixture();

      await expect(
        revealEnterprisePhone(fixture.phoneId, baseDeps("PRINCIPAL_LAWYER")),
      ).resolves.toBe(PII_PHONE);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
          action: "ENTERPRISE_PHONE_REVEAL",
          targetId: fixture.phoneId,
        },
      });
      expect(audit).toMatchObject({
        userId: actorId,
        targetType: "EnterprisePhone",
        detail: { enterpriseId: fixture.enterpriseId },
      });
      const auditText = JSON.stringify(audit);
      expect(auditText).not.toContain(PII_PHONE);
      expect(auditText).not.toContain(fixture.encryptedValue);
    });

    it("真实查询锁拒绝软删除企业", async () => {
      const fixture = await createPhoneFixture({
        deletedAt: new Date("2026-12-03T00:00:00.000Z"),
      });

      await expect(
        revealEnterprisePhone(fixture.phoneId, baseDeps("PRINCIPAL_LAWYER")),
      ).rejects.toThrow("企业档案已删除");
      expect(
        await prisma.auditLog.count({
          where: {
            action: "ENTERPRISE_PHONE_REVEAL",
            targetId: fixture.phoneId,
          },
        }),
      ).toBe(0);
    });

    it("企业行 FOR SHARE 锁阻塞并发软删除直至揭明文事务提交", async () => {
      const fixture = await createPhoneFixture();
      const locked = deferred();
      const release = deferred();
      const revealPromise = revealEnterprisePhone(fixture.phoneId, {
        ...baseDeps("CLIENT_ADVISOR"),
        canRevealOwn: async () => {
          locked.resolve();
          await release.promise;
          return { allowed: true, salesLeadId: "lead-lock-test" };
        },
      });
      await waitFor(locked.promise, "揭明文事务持有行锁");

      let softDeleteSettled = false;
      const softDelete = prisma.enterpriseArchive
        .update({
          where: { id: fixture.enterpriseId },
          data: { deletedAt: new Date("2026-12-03T01:00:00.000Z") },
        })
        .then(() => {
          softDeleteSettled = true;
        });

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(softDeleteSettled).toBe(false);

      release.resolve();
      await expect(revealPromise).resolves.toBe(PII_PHONE);
      await softDelete;
      expect(
        await prisma.enterpriseArchive.findUniqueOrThrow({
          where: { id: fixture.enterpriseId },
          select: { deletedAt: true },
        }),
      ).toMatchObject({
        deletedAt: new Date("2026-12-03T01:00:00.000Z"),
      });
    }, 20_000);

    it("企业邮箱揭明文写入严格审计，软删除后拒绝", async () => {
      const fixture = await createPhoneFixture();

      await expect(
        revealEnterpriseEmail(fixture.emailId, baseDeps("PRINCIPAL_LAWYER")),
      ).resolves.toBe(PII_EMAIL);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
          action: "ENTERPRISE_EMAIL_REVEAL",
          targetId: fixture.emailId,
        },
      });
      expect(audit).toMatchObject({
        userId: actorId,
        targetType: "EnterpriseEmail",
        detail: { enterpriseId: fixture.enterpriseId },
      });
      const auditText = JSON.stringify(audit);
      expect(auditText).not.toContain(PII_EMAIL);
      expect(auditText).not.toContain(fixture.encryptedEmail);

      await prisma.enterpriseArchive.update({
        where: { id: fixture.enterpriseId },
        data: { deletedAt: new Date("2026-12-03T02:30:00.000Z") },
      });
      await expect(
        revealEnterpriseEmail(fixture.emailId, baseDeps("PRINCIPAL_LAWYER")),
      ).rejects.toThrow("企业档案已删除");
    });

    it("揭明文锁顺序与联系写入一致，等待而非产生 40P01 死锁", async () => {
      const fixture = await createPhoneFixture();
      const locked = deferred();
      const release = deferred();
      const revealPromise = revealEnterprisePhone(fixture.phoneId, {
        ...baseDeps("CLIENT_ADVISOR"),
        canRevealOwn: async () => {
          locked.resolve();
          await release.promise;
          return { allowed: true, salesLeadId: "lead-upsert-lock-test" };
        },
      });
      await waitFor(locked.promise, "揭明文事务持有企业及电话锁");

      let writerSettled = false;
      const writerPromise = prisma
        .$transaction(
          async (tx) =>
            upsertEnterprisePhones(
              tx,
              fixture.enterpriseId,
              ["13900000000"],
              {},
            ),
          { timeout: 20_000 },
        )
        .then((result) => {
          writerSettled = true;
          return result;
        });

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(writerSettled).toBe(false);

      release.resolve();
      await expect(revealPromise).resolves.toBe(PII_PHONE);
      await expect(writerPromise).resolves.toMatchObject({
        created: 1,
        primaryResult: "NO_PRIMARY",
      });
      expect(
        await prisma.enterprisePhone.count({
          where: { enterpriseId: fixture.enterpriseId },
        }),
      ).toBe(2);
    }, 25_000);

    it("auditTx 抛错时同事务写入回滚且不返回明文", async () => {
      const fixture = await createPhoneFixture();
      const failingAudit = async (
        tx: Parameters<
          NonNullable<EnterprisePhoneRevealDeps["auditTx"]>
        >[0],
        params: EnterprisePhoneRevealAuditParams,
      ) => {
        await tx.auditLog.create({
          data: {
            userId: params.userId,
            action: params.action,
            targetType: params.targetType,
            targetId: params.targetId,
            detail: params.detail,
          },
        });
        throw new Error("审计写入失败");
      };

      await expect(
        revealEnterprisePhone(fixture.phoneId, {
          ...baseDeps("PRINCIPAL_LAWYER"),
          auditTx: failingAudit,
        }),
      ).rejects.toThrow("企业联系方式读取失败");
      expect(
        await prisma.auditLog.count({
          where: {
            action: "ENTERPRISE_PHONE_REVEAL",
            targetId: fixture.phoneId,
          },
        }),
      ).toBe(0);
    });
  },
);
