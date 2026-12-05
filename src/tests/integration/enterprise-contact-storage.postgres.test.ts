// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import {
  blindEnterpriseContact,
  encryptEnterpriseContact,
  enterpriseContactLast4,
} from "@/lib/enterprise/contact-crypto";
import {
  upsertEnterprisePhones,
  type EnterpriseContactUpsertResult,
} from "@/server/enterprise/contact-storage";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;

let prisma: PrismaClient;
let roguePrisma: PrismaClient;

beforeAll(() => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 9).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
  roguePrisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
});

afterAll(async () => {
  await Promise.all([
    prisma?.$disconnect(),
    roguePrisma?.$disconnect(),
  ]);
});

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

function phoneRecord(
  phone: string,
  kind: "PRIMARY" | "OTHER",
  isSourceManaged: boolean,
) {
  return {
    encryptedValue: encryptEnterpriseContact("PHONE", phone),
    blindIndex: blindEnterpriseContact("PHONE", phone),
    last4: enterpriseContactLast4("PHONE", phone),
    kind,
    isSourceManaged,
  };
}

function lockEnterprise(
  tx: Prisma.TransactionClient,
  enterpriseId: string,
) {
  return tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "EnterpriseArchive"
    WHERE "id" = ${enterpriseId}
    FOR UPDATE
  `;
}

async function createEnterpriseFixture() {
  const id = `contact-integration-${randomUUID()}`;
  await prisma.$executeRaw`
    INSERT INTO "EnterpriseArchive" (
      "id", "name", "normalizedName",
      "unifiedSocialCreditCodeEncrypted", "unifiedSocialCreditCodeBlind",
      "unifiedSocialCreditCodeLast4", "sourceType", "updatedAt"
    ) VALUES (
      ${id}, ${"企业联系集成测试"}, ${"企业联系集成测试"},
      ${"test-encrypted-uscc"},
      ${createHash("sha256").update(id).digest("hex")},
      ${"TEST"}, ${"MANUAL"}::"EnterpriseSourceType", CURRENT_TIMESTAMP
    )
  `;
  return id;
}

async function destroyEnterpriseFixture(id: string) {
  await prisma.$transaction(async (tx) => {
    await tx.enterprisePhone.deleteMany({ where: { enterpriseId: id } });
    await tx.enterpriseEmail.deleteMany({ where: { enterpriseId: id } });
    await tx.$executeRawUnsafe(
      'SET LOCAL session_replication_role = replica',
    );
    await tx.enterpriseArchive.delete({ where: { id } });
  });
}

async function withEnterpriseFixture(
  run: (enterpriseId: string) => Promise<void>,
) {
  const enterpriseId = await createEnterpriseFixture();
  try {
    await run(enterpriseId);
  } finally {
    await destroyEnterpriseFixture(enterpriseId);
  }
}

function wrapPhoneFindMany(
  tx: Prisma.TransactionClient,
  afterRead: () => Promise<void>,
): Prisma.TransactionClient {
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property !== "enterprisePhone") {
        return Reflect.get(target, property, receiver);
      }
      const delegate = target.enterprisePhone;
      return new Proxy(delegate, {
        get(delegateTarget, method, delegateReceiver) {
          const value = Reflect.get(
            delegateTarget,
            method,
            delegateReceiver,
          );
          if (method === "findMany") {
            return async (args: unknown) => {
              const rows = await value.call(delegateTarget, args);
              await afterRead();
              return rows;
            };
          }
          return typeof value === "function"
            ? value.bind(delegateTarget)
            : value;
        },
      });
    },
  });
}

if (postgresConfig.mode === "fail") {
  describe("企业联系方式 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "企业联系方式 PostgreSQL 并发契约",
  () => {
    it("人工主电话与 source 导入并发时人工主记录胜出", async () => {
      await withEnterpriseFixture(async (enterpriseId) => {
        const manualPhone = "13900000000";
        const sourcePhone = "13800000002";
        const manualLocked = deferred();
        const releaseManual = deferred();
        let manualPromise: Promise<unknown> | undefined;
        let sourcePromise:
          | Promise<EnterpriseContactUpsertResult>
          | undefined;

        try {
          manualPromise = prisma.$transaction(
            async (tx) => {
              await lockEnterprise(tx, enterpriseId);
              manualLocked.resolve();
              await releaseManual.promise;
              await tx.enterprisePhone.create({
                data: {
                  enterpriseId,
                  ...phoneRecord(manualPhone, "PRIMARY", false),
                },
              });
            },
            { timeout: 20_000 },
          );
          await waitFor(manualLocked.promise, "人工事务持锁");

          const sourceStarted = deferred();
          sourcePromise = prisma.$transaction(
            async (tx) => {
              sourceStarted.resolve();
              return upsertEnterprisePhones(
                tx,
                enterpriseId,
                [sourcePhone],
                { primary: sourcePhone },
              );
            },
            { timeout: 20_000 },
          );
          await waitFor(sourceStarted.promise, "source 事务启动");
          releaseManual.resolve();

          await manualPromise;
          const sourceResult = await sourcePromise;
          expect(sourceResult.primaryResult).toBe(
            "MANUAL_PRIMARY_PRESERVED",
          );
          expect(sourceResult.conflicts).toHaveLength(1);

          const rows = await prisma.enterprisePhone.findMany({
            where: { enterpriseId },
          });
          const primaryRows = rows.filter(
            (row) => row.kind === "PRIMARY",
          );
          expect(primaryRows).toHaveLength(1);
          expect(primaryRows[0]).toMatchObject({
            blindIndex: blindEnterpriseContact("PHONE", manualPhone),
            isSourceManaged: false,
          });
          expect(
            rows.find(
              (row) =>
                row.blindIndex ===
                blindEnterpriseContact("PHONE", sourcePhone),
            ),
          ).toMatchObject({ kind: "OTHER", isSourceManaged: true });
        } finally {
          releaseManual.resolve();
          await Promise.allSettled(
            [manualPromise, sourcePromise].filter(Boolean),
          );
        }
      });
    }, 30_000);

    it("两个 source 导入并发时由企业行锁串行化且最终仅一个主电话", async () => {
      await withEnterpriseFixture(async (enterpriseId) => {
        const firstPhone = "13800000001";
        const secondPhone = "13800000002";
        const firstLocked = deferred();
        const releaseFirst = deferred();
        let firstPromise:
          | Promise<EnterpriseContactUpsertResult>
          | undefined;
        let secondPromise:
          | Promise<EnterpriseContactUpsertResult>
          | undefined;

        try {
          firstPromise = prisma.$transaction(
            async (tx) => {
              await lockEnterprise(tx, enterpriseId);
              firstLocked.resolve();
              await releaseFirst.promise;
              return upsertEnterprisePhones(
                tx,
                enterpriseId,
                [firstPhone],
                { primary: firstPhone },
              );
            },
            { timeout: 20_000 },
          );
          await waitFor(firstLocked.promise, "首个导入持锁");

          const secondStarted = deferred();
          secondPromise = prisma.$transaction(
            async (tx) => {
              secondStarted.resolve();
              return upsertEnterprisePhones(
                tx,
                enterpriseId,
                [secondPhone],
                { primary: secondPhone },
              );
            },
            { timeout: 20_000 },
          );
          await waitFor(secondStarted.promise, "第二个导入启动");
          releaseFirst.resolve();

          await firstPromise;
          await secondPromise;

          const rows = await prisma.enterprisePhone.findMany({
            where: { enterpriseId },
          });
          const primaryRows = rows.filter(
            (row) => row.kind === "PRIMARY",
          );
          expect(primaryRows).toHaveLength(1);
          expect(primaryRows[0]).toMatchObject({
            blindIndex: blindEnterpriseContact(
              "PHONE",
              secondPhone,
            ),
            isSourceManaged: true,
          });
          expect(
            rows.find(
              (row) =>
                row.blindIndex ===
                blindEnterpriseContact("PHONE", firstPhone),
            ),
          ).toMatchObject({ kind: "OTHER" });
        } finally {
          releaseFirst.resolve();
          await Promise.allSettled(
            [firstPromise, secondPromise].filter(Boolean),
          );
        }
      });
    }, 30_000);

    it("人工把 source 行转保护时持锁且条件更新拒绝覆盖", async () => {
      await withEnterpriseFixture(async (enterpriseId) => {
        const phone = "13800000000";
        const sourceRow = await prisma.enterprisePhone.create({
          data: {
            enterpriseId,
            ...phoneRecord(phone, "OTHER", true),
          },
        });

        const runUpsert = () =>
          prisma.$transaction(
            async (tx) =>
              upsertEnterprisePhones(
                wrapPhoneFindMany(tx, async () => {
                  await expect(
                    roguePrisma.$transaction(
                      async (rogueTx) => {
                        await rogueTx.$queryRaw`
                          SELECT "id"
                          FROM "EnterpriseArchive"
                          WHERE "id" = ${enterpriseId}
                          FOR UPDATE NOWAIT
                        `;
                      },
                      { timeout: 5_000 },
                    ),
                  ).rejects.toBeInstanceOf(Error);

                  await roguePrisma.enterprisePhone.updateMany({
                    where: {
                      id: sourceRow.id,
                      enterpriseId,
                    },
                    data: { isSourceManaged: false },
                  });
                }),
                enterpriseId,
                [phone],
                {},
              ),
            { timeout: 20_000 },
          );

        await expect(runUpsert()).rejects.toThrow("已被修改");

        const protectedRow = await prisma.enterprisePhone.findUniqueOrThrow({
          where: { id: sourceRow.id },
        });
        expect(protectedRow.isSourceManaged).toBe(false);
      });
    }, 30_000);

    it("并发人工主记录触发 partial unique 时整笔导入回滚", async () => {
      await withEnterpriseFixture(async (enterpriseId) => {
        const otherPhone = "13800000003";
        const sourcePrimary = "13800000002";
        const manualPrimary = "13900000000";
        const promotedRow = await prisma.enterprisePhone.create({
          data: {
            enterpriseId,
            ...phoneRecord(manualPrimary, "OTHER", true),
          },
        });

        const runUpsert = () =>
          prisma.$transaction(
            async (tx) =>
              upsertEnterprisePhones(
                wrapPhoneFindMany(tx, async () => {
                  await roguePrisma.enterprisePhone.updateMany({
                    where: {
                      id: promotedRow.id,
                      enterpriseId,
                    },
                    data: {
                      kind: "PRIMARY",
                      isSourceManaged: false,
                    },
                  });
                }),
                enterpriseId,
                [otherPhone, sourcePrimary],
                { primary: sourcePrimary },
              ),
            { timeout: 20_000 },
          );

        const error = await runUpsert().catch((caught: unknown) => caught);
        expect(error).toMatchObject({ code: "P2002" });

        const rows = await prisma.enterprisePhone.findMany({
          where: { enterpriseId },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          blindIndex: blindEnterpriseContact("PHONE", manualPrimary),
          kind: "PRIMARY",
          isSourceManaged: false,
        });
      });
    }, 30_000);
  },
);
