// @vitest-environment node

import { randomBytes, randomUUID } from "node:crypto";
import { Prisma, PrismaClient, type UserRole } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ActionError } from "@/lib/action-error";
import { shParts } from "@/lib/ui/sh-time";
import { sealIdNumber } from "@/lib/clients/id-number-crypto";
import { sealEnterpriseUscc } from "@/lib/enterprise/contact-crypto";
import { normalizeIndividualInputPhone } from "@/lib/enterprise/contact-phone";
import { nextSystemCounterWithClient } from "@/lib/system-counter";
import {
  createEnterpriseInTransaction,
  createIndividualInTransaction,
  createSalesCustomerWithLead,
} from "@/server/crm/customer-entry/create";
import {
  INDIVIDUAL_DUPLICATE_STATEMENT_TIMEOUT_MS,
  searchSalesIndividualDuplicates,
  type SalesCustomerSearchDatabase,
  type SalesCustomerSearchDeps,
} from "@/server/crm/customer-entry/search";
import {
  normalizeIndividualName,
  salesCustomerCreateSchema,
} from "@/server/crm/customer-entry/schemas";
import { resolveCounterPostgresConfig } from "@/tests/integration/counter-schema-postgres-config";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));
const authContext = vi.hoisted(() => ({
  userId: "",
}));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: vi.fn(async () => ({
    session: {
      user: {
        id: authContext.userId,
        role: "CLIENT_ADVISOR",
      },
    },
    scope: "OWN",
  })),
}));
vi.mock("@/server/enterprise/access", () => ({
  requireEnterpriseSession: vi.fn(async () => ({})),
}));

const postgresConfig = resolveCounterPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;
const clientCounterPrefix = "client-code-counter-";
const usccAlphabet = "0123456789ABCDEFGHJKLMNPQRTUWXY";

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUser>>;
let otherActor: Awaited<ReturnType<typeof createUser>>;

type EnterpriseCreateData = Extract<
  ReturnType<typeof salesCustomerCreateSchema.parse>,
  { kind: "ENTERPRISE" }
>;

type IndividualCreateData = Extract<
  ReturnType<typeof salesCustomerCreateSchema.parse>,
  { kind: "INDIVIDUAL" }
>;

function newCounterKey() {
  return `client-code-counter-integration-${randomUUID()}`;
}

function currentClientCounterKey() {
  return `${clientCounterPrefix}${shParts(new Date()).y}`;
}

function readJsonCounterValue(value: Prisma.JsonValue | undefined) {
  const parsed = value as { value?: unknown } | undefined;
  if (
    typeof parsed?.value !== "number" ||
    !Number.isSafeInteger(parsed.value)
  ) {
    throw new Error("测试计数器值不是安全整数");
  }
  return parsed.value;
}

async function setCustomerCounter(value: number) {
  const key = currentClientCounterKey();
  await prisma.systemSetting.upsert({
    where: { key },
    update: { value: { value } },
    create: {
      key,
      value: { value },
      updatedAt: new Date(),
    },
  });
  return key;
}

async function readCustomerCounter() {
  const stored = await prisma.systemSetting.findUnique({
    where: { key: currentClientCounterKey() },
  });
  return stored ? readJsonCounterValue(stored.value) : 0;
}

function syntheticUscc() {
  const random = Array.from(randomBytes(16), (byte) =>
    usccAlphabet[byte % usccAlphabet.length],
  ).join("");
  return `91${random}`;
}

function syntheticPhone() {
  const tail =
    randomBytes(5).readUIntBE(0, 5) % 1_000_000_000;
  return `13${String(tail).padStart(9, "0")}`;
}

function syntheticSuffix() {
  return randomUUID().replace(/-/g, "").slice(0, 12);
}

function connectionLimitedDatabaseUrl(connectionLimit: number) {
  const url = new URL(testDatabaseUrl!);
  url.searchParams.set("connection_limit", String(connectionLimit));
  url.searchParams.set("pool_timeout", "30");
  return url.toString();
}

function createBarrier(participants: number, timeoutMs = 15_000) {
  let arrivals = 0;
  let resolveRelease!: () => void;
  let rejectRelease!: (error: Error) => void;
  const released = new Promise<void>((resolve, reject) => {
    resolveRelease = resolve;
    rejectRelease = reject;
  });
  const timeout = setTimeout(() => {
    rejectRelease(
      new Error(
        `事务并发栅栏超时：仅 ${arrivals}/${participants} 个事务到达`,
      ),
    );
  }, timeoutMs);
  return {
    get arrivals() {
      return arrivals;
    },
    async arriveAndWait() {
      arrivals += 1;
      if (arrivals > participants) {
        throw new Error("事务并发栅栏到达数超过参与者数");
      }
      if (arrivals === participants) {
        clearTimeout(timeout);
        resolveRelease();
      }
      await released;
      return arrivals;
    },
    dispose() {
      clearTimeout(timeout);
    },
  };
}

async function pauseTransactionAtBarrier(
  tx: Prisma.TransactionClient,
  barrier: ReturnType<typeof createBarrier>,
  backendPids: number[],
) {
  const rows = await tx.$queryRaw<Array<{ pid: number }>>(
    Prisma.sql`SELECT pg_backend_pid()::integer AS "pid"`,
  );
  const pid = rows[0]?.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error("无法读取测试事务 backend PID");
  }
  backendPids.push(pid);
  await barrier.arriveAndWait();
}

async function createUser(
  role: UserRole = "CLIENT_ADVISOR",
  label = "客户顾问",
) {
  const suffix = randomUUID();
  return prisma.user.create({
    data: {
      name: `合成${label}${suffix.slice(0, 6)}`,
      email: `crm-customer-entry-${suffix}@example.test`,
      passwordHash: "integration-test-only",
      role,
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
    },
  });
}

async function createEnterpriseFixture(uscc = syntheticUscc()) {
  const suffix = syntheticSuffix();
  const sealedUscc = sealEnterpriseUscc(uscc);
  const enterprise = await prisma.enterpriseArchive.create({
    data: {
      name: `合成企业${suffix}有限公司`,
      normalizedName: `合成企业${suffix}有限公司`,
      unifiedSocialCreditCodeEncrypted: sealedUscc.encryptedValue,
      unifiedSocialCreditCodeBlind: sealedUscc.blindIndex,
      unifiedSocialCreditCodeLast4: sealedUscc.last4,
      legalRepresentative: "合成法人",
      registeredAddress: "合成测试地址",
      industry: "合成测试行业",
      sourceType: "MANUAL",
    },
    select: {
      id: true,
      name: true,
    },
  });
  return {
    enterprise,
    uscc,
  };
}

async function createCompanyClient(input: {
  enterpriseId: string;
  enterpriseName: string;
  uscc: string;
  withIdentity?: boolean;
  deletedAt?: Date | null;
}) {
  const identity =
    input.withIdentity === false
      ? {
          idType: null,
          idNumber: null,
          idNumberBlind: null,
        }
      : {
          idType: "USCC" as const,
          ...sealIdNumber(input.uscc),
        };
  return prisma.client.create({
    data: {
      name: input.enterpriseName,
      type: "COMPANY",
      ...identity,
      enterpriseArchiveId: input.enterpriseId,
      deletedAt: input.deletedAt ?? null,
      cooperationStatus: "POTENTIAL",
    },
    select: {
      id: true,
      name: true,
      deletedAt: true,
    },
  });
}

async function createLead(input: {
  clientId: string;
  ownerId: string;
  closed?: boolean;
  contactName?: string | null;
  contactPhone?: string | null;
}) {
  return prisma.salesLead.create({
    data: {
      clientId: input.clientId,
      title: `合成销售机会${syntheticSuffix()}`,
      ownerId: input.ownerId,
      createdById: input.ownerId,
      contactName: input.contactName ?? null,
      contactPhone: input.contactPhone ?? null,
      stage: "NEW",
      poolStatus: input.closed ? "CLOSED" : "OWNED",
      closedAt: input.closed ? new Date() : null,
    },
  });
}

function enterpriseInput(
  enterpriseArchiveId: string,
  options: {
    operationId?: string;
    contactName?: string;
    contactPhone?: string;
    title?: string;
    sourceName?: string;
  } = {},
): EnterpriseCreateData {
  return salesCustomerCreateSchema.parse({
    kind: "ENTERPRISE",
    enterpriseArchiveId,
    contactName:
      options.contactName ?? `合成联系人${syntheticSuffix()}`,
    contactPhone: options.contactPhone ?? syntheticPhone(),
    operationId: options.operationId ?? randomUUID(),
    lead: {
      title:
        options.title ?? `合成企业咨询${syntheticSuffix()}`,
      intentLevel: "A",
      ...(options.sourceName
        ? { sourceName: options.sourceName }
        : {}),
    },
  });
}

function individualInput(
  options: {
    name?: string;
    phone?: string;
    operationId?: string;
    existingClientId?: string;
    confirmPossibleDuplicate?: boolean;
  } = {},
): IndividualCreateData {
  return salesCustomerCreateSchema.parse({
    kind: "INDIVIDUAL",
    name: options.name ?? `合成个人客户${syntheticSuffix()}`,
    phone: options.phone ?? syntheticPhone(),
    operationId: options.operationId ?? randomUUID(),
    ...(options.existingClientId
      ? { existingClientId: options.existingClientId }
      : {}),
    confirmPossibleDuplicate:
      options.confirmPossibleDuplicate ?? false,
    lead: {
      title: `合成个人咨询${syntheticSuffix()}`,
      intentLevel: "B",
    },
  });
}

async function runEnterpriseCreate(
  data: EnterpriseCreateData,
  userId = actor.id,
  db: PrismaClient = prisma,
  beforeCore?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  return db.$transaction(
    async (tx) => {
      await beforeCore?.(tx);
      return createEnterpriseInTransaction(tx, data, userId);
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
}

async function runIndividualCreate(
  data: IndividualCreateData,
  userId = actor.id,
  db: PrismaClient = prisma,
  beforeCore?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  const normalizedName = normalizeIndividualName(data.name);
  const normalizedPhone = normalizeIndividualInputPhone(data.phone);
  if (!normalizedName || !normalizedPhone) {
    throw new Error("测试个人客户规范化失败");
  }
  return db.$transaction(
    async (tx) => {
      await beforeCore?.(tx);
      return createIndividualInTransaction(
        tx,
        data,
        userId,
        normalizedName,
        normalizedPhone,
      );
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
}

async function expectSafeActionError(
  operation: Promise<unknown>,
  expectedMessage: string,
  forbiddenValues: readonly string[] = [],
) {
  let caught: unknown;
  try {
    await operation;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ActionError);
  const error = caught as ActionError & { code?: string };
  expect(error.message).toBe(expectedMessage);
  for (const forbidden of forbiddenValues) {
    expect(error.message).not.toContain(forbidden);
  }
  return error;
}

async function installFailingInsertTrigger(
  table: "SalesLead" | "AuditLog",
  options: { auditTargetType?: string } = {},
) {
  const suffix = randomBytes(8).toString("hex");
  const marker = `CRM_TEST_${table.toUpperCase()}_INSERT_FAILURE_${suffix}`;
  const functionName = `crm_test_fail_${table.toLowerCase()}_${suffix}`;
  const triggerName = `crm_test_fail_${table.toLowerCase()}_trigger_${suffix}`;

  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION "${functionName}"()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $crm_test$
    BEGIN
      RAISE EXCEPTION '${marker}';
    END;
    $crm_test$
  `);
  try {
    const triggerCondition =
      table === "AuditLog" && options.auditTargetType
        ? `WHEN (NEW."targetType" = '${options.auditTargetType}')`
        : "";
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "${triggerName}"
      BEFORE INSERT ON "${table}"
      FOR EACH ROW
      ${triggerCondition}
      EXECUTE FUNCTION "${functionName}"()
    `);
  } catch (error) {
    await prisma.$executeRawUnsafe(
      `DROP FUNCTION IF EXISTS "${functionName}"()`,
    );
    throw error;
  }

  return {
    marker,
    async cleanup() {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS "${triggerName}" ON "${table}"`,
      );
      await prisma.$executeRawUnsafe(
        `DROP FUNCTION IF EXISTS "${functionName}"()`,
      );
    },
  };
}

async function countAuditLogsForEnterprise(enterpriseId: string) {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>(
    Prisma.sql`
      SELECT count(*)::integer AS "count"
      FROM "AuditLog"
      WHERE "detail"->>'enterpriseArchiveId' = ${enterpriseId}
    `,
  );
  return rows[0]?.count ?? -1;
}

async function expectEnterpriseWritesRolledBack(input: {
  enterpriseId: string;
  sourceName: string;
  leadTitle: string;
  operationId: string;
  expectedCounter: number;
}) {
  expect(
    await prisma.client.count({
      where: { enterpriseArchiveId: input.enterpriseId },
    }),
  ).toBe(0);
  expect(
    await prisma.clientSource.count({
      where: { name: input.sourceName },
    }),
  ).toBe(0);
  expect(
    await prisma.salesLead.count({
      where: {
        title: input.leadTitle,
        createdById: actor.id,
      },
    }),
  ).toBe(0);
  expect(
    await prisma.salesLeadOwnershipEvent.count({
      where: {
        salesLead: {
          title: input.leadTitle,
          createdById: actor.id,
        },
      },
    }),
  ).toBe(0);
  expect(await countAuditLogsForEnterprise(input.enterpriseId)).toBe(0);
  expect(
    await prisma.crmOperationReceipt.count({
      where: {
        actorId: actor.id,
        operationId: input.operationId,
      },
    }),
  ).toBe(0);
  expect(await readCustomerCounter()).toBe(input.expectedCounter);
}

function parseTimeoutMilliseconds(value: string) {
  const normalized = value.trim();
  if (normalized === "0") return 0;
  const match = normalized.match(/^(\d+)(ms|s)?$/);
  if (!match) {
    throw new Error(`无法解析 statement_timeout：${normalized}`);
  }
  const amount = Number(match[1]);
  return match[2] === "s" ? amount * 1_000 : amount;
}

function createSearchDatabaseProbe(
  probes: Array<{
    sql: string;
    timeoutBeforeQuery: string;
    rowCount: number;
  }>,
): SalesCustomerSearchDatabase {
  const database = {
    client: prisma.client,
    enterpriseArchive: prisma.enterpriseArchive,
    $queryRaw: prisma.$queryRaw.bind(prisma),
    $transaction: (async (
      callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
      options?: { maxWait?: number; timeout?: number },
    ) =>
      prisma.$transaction(async (tx) => {
        const tracedTransaction = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === "$queryRaw") {
              return async (query: unknown, ...args: unknown[]) => {
                const queryText =
                  query &&
                  typeof query === "object" &&
                  "sql" in query &&
                  typeof query.sql === "string"
                    ? query.sql
                    : String(query);
                if (/\bFROM\s+"Client"/i.test(queryText)) {
                  const timeoutRows =
                    await target.$queryRawUnsafe<
                      Array<{ timeout: string }>
                    >(
                      "SELECT current_setting('statement_timeout', true) AS \"timeout\"",
                    );
                  const rows = await Reflect.apply(
                    target.$queryRaw,
                    target,
                    [query, ...args],
                  );
                  probes.push({
                    sql: queryText,
                    timeoutBeforeQuery:
                      timeoutRows[0]?.timeout ?? "",
                    rowCount: Array.isArray(rows) ? rows.length : -1,
                  });
                  return rows;
                }
                return Reflect.apply(
                  target.$queryRaw,
                  target,
                  [query, ...args],
                );
              };
            }
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function"
              ? value.bind(target)
              : value;
          },
        });
        return callback(tracedTransaction);
      }, options)) as unknown as SalesCustomerSearchDatabase["$transaction"],
  };
  return database;
}

beforeAll(async () => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    randomBytes(32).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
  actor = await createUser("CLIENT_ADVISOR", "主顾问");
  otherActor = await createUser("CLIENT_ADVISOR", "其他顾问");
  authContext.userId = actor.id;
}, 120_000);

afterAll(async () => {
  if (!prisma) return;
  try {
    const currentSchemaRows = await prisma.$queryRawUnsafe<
      Array<{ schema: string }>
    >('SELECT current_schema() AS "schema"');
    const currentSchema = currentSchemaRows[0]?.schema ?? "";
    if (!/^crm_counter_test_[a-z0-9_]+$/.test(currentSchema)) {
      throw new Error("拒绝清理非专用 CRM 集成测试 schema");
    }
    await prisma.$executeRawUnsafe(
      `DROP SCHEMA "${currentSchema}" CASCADE`,
    );
  } finally {
    await prisma.$disconnect();
  }
}, 120_000);

if (postgresConfig.mode === "fail") {
  describe("CRM PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "CRM 客户建档 PostgreSQL 事务与并发全链路",
  () => {
    it("事务回滚不消耗编号，后续事务从同一持久化值继续", async () => {
      const key = newCounterKey();
      const rollbackMarker = randomUUID();
      await prisma.systemSetting.create({
        data: {
          key,
          value: { value: 10 },
          updatedAt: new Date("2000-01-01T00:00:00.000Z"),
        },
      });

      await expect(
        prisma.$transaction(
          async (tx) => {
            await expect(
              nextSystemCounterWithClient(tx, key),
            ).resolves.toBe(11);
            throw new Error(rollbackMarker);
          },
          { timeout: 5_000 },
        ),
      ).rejects.toThrow(rollbackMarker);

      const rolledBack = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(readJsonCounterValue(rolledBack.value)).toBe(10);

      await expect(
        prisma.$transaction(
          (tx) => nextSystemCounterWithClient(tx, key),
          { timeout: 5_000 },
        ),
      ).resolves.toBe(11);

      const committed = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(committed.value).toEqual({ value: 11 });
    }, 15_000);

    it("同一事务连续递增，JSONB 保持对象并刷新 updatedAt", async () => {
      const key = newCounterKey();
      const originalUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await prisma.systemSetting.create({
        data: {
          key,
          value: { value: 0 },
          updatedAt: originalUpdatedAt,
        },
      });

      const values = await prisma.$transaction(
        async (tx) => [
          await nextSystemCounterWithClient(tx, key),
          await nextSystemCounterWithClient(tx, key),
        ],
        { timeout: 5_000 },
      );

      expect(values).toEqual([1, 2]);
      const stored = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(stored.value).toEqual({ value: 2 });
      expect(stored.updatedAt.getTime()).toBeGreaterThan(
        originalUpdatedAt.getTime(),
      );
    }, 15_000);

    it("并发生成无重复且最终值等于成功事务数", async () => {
      const key = newCounterKey();
      const transactionCount = 12;
      const concurrentPrisma = new PrismaClient({
        datasources: {
          db: {
            url: connectionLimitedDatabaseUrl(transactionCount),
          },
        },
      });
      const barrier = createBarrier(transactionCount);
      const backendPids: number[] = [];
      let values: number[] = [];

      try {
        values = await Promise.all(
          Array.from({ length: transactionCount }, () =>
            concurrentPrisma.$transaction(
              async (tx) => {
                await pauseTransactionAtBarrier(
                  tx,
                  barrier,
                  backendPids,
                );
                return nextSystemCounterWithClient(tx, key);
              },
              { timeout: 20_000, maxWait: 30_000 },
            ),
          ),
        );
      } finally {
        barrier.dispose();
        await concurrentPrisma.$disconnect();
      }

      expect(barrier.arrivals).toBe(transactionCount);
      expect(new Set(backendPids).size).toBe(transactionCount);
      expect([...values].sort((left, right) => left - right)).toEqual(
        Array.from(
          { length: transactionCount },
          (_, index) => index + 1,
        ),
      );
      const stored = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(stored.value).toEqual({ value: transactionCount });
    }, 30_000);

    it("connection_limit=1 时事务内计数不申请第二个连接", async () => {
      const singleConnectionUrl = new URL(testDatabaseUrl!);
      singleConnectionUrl.searchParams.set("connection_limit", "1");
      const singleConnectionPrisma = new PrismaClient({
        datasources: { db: { url: singleConnectionUrl.toString() } },
      });
      const key = newCounterKey();

      try {
        const nextValue = await singleConnectionPrisma.$transaction(
          async (tx) => {
            const value = await nextSystemCounterWithClient(tx, key);
            const probe = await tx.$queryRaw<Array<{ probe: number }>>(
              Prisma.sql`SELECT 1::integer AS "probe"`,
            );
            expect(probe).toEqual([{ probe: 1 }]);
            return value;
          },
          { timeout: 5_000, maxWait: 5_000 },
        );

        expect(nextValue).toBe(1);
        const stored =
          await singleConnectionPrisma.systemSetting.findUniqueOrThrow({
            where: { key },
          });
        expect(stored.value).toEqual({ value: 1 });
      } finally {
        await singleConnectionPrisma.$disconnect();
      }
    }, 15_000);

    it("1. 同企业并发建档只产生一个有效客户和一个开放销售机会", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(10);
      const first = enterpriseInput(fixture.enterprise.id, {
        contactName: "合成联系人甲",
      });
      const second = enterpriseInput(fixture.enterprise.id, {
        contactName: "合成联系人乙",
      });
      const concurrentPrisma = new PrismaClient({
        datasources: {
          db: { url: connectionLimitedDatabaseUrl(2) },
        },
      });
      const barrier = createBarrier(2);
      const backendPids: number[] = [];
      let results: Awaited<ReturnType<typeof runEnterpriseCreate>>[] = [];

      try {
        results = await Promise.all(
          [first, second].map((data) =>
            runEnterpriseCreate(
              data,
              actor.id,
              concurrentPrisma,
              (tx) =>
                pauseTransactionAtBarrier(
                  tx,
                  barrier,
                  backendPids,
                ),
            ),
          ),
        );
      } finally {
        barrier.dispose();
        await concurrentPrisma.$disconnect();
      }

      expect(results).toHaveLength(2);
      expect(barrier.arrivals).toBe(2);
      expect(new Set(backendPids).size).toBe(2);
      expect(new Set(results.map((result) => result.clientId)).size).toBe(1);
      expect(new Set(results.map((result) => result.leadId)).size).toBe(1);
      const clients = await prisma.client.findMany({
        where: {
          enterpriseArchiveId: fixture.enterprise.id,
          deletedAt: null,
        },
        select: { id: true },
      });
      const leads = await prisma.salesLead.findMany({
        where: {
          clientId: results[0].clientId,
          closedAt: null,
        },
        select: { id: true },
      });
      expect(clients).toHaveLength(1);
      expect(leads).toHaveLength(1);
      expect(await readCustomerCounter()).toBe(11);
      expect(
        await prisma.crmOperationReceipt.count({
          where: {
            actorId: actor.id,
            operationId: {
              in: [first.operationId, second.operationId],
            },
            status: "SUCCESS",
          },
        }),
      ).toBe(2);
    }, 30_000);

    it("2. USCC 活跃客户部分唯一索引保持有效", async () => {
      const fixture = await createEnterpriseFixture();
      const first = await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: fixture.enterprise.name,
        uscc: fixture.uscc,
      });
      const sealed = sealIdNumber(fixture.uscc);

      await expect(
        prisma.client.create({
          data: {
            name: `${fixture.enterprise.name}重复`,
            type: "COMPANY",
            idType: "USCC",
            ...sealed,
            deletedAt: null,
          },
        }),
      ).rejects.toMatchObject({ code: "P2002" });

      expect(
        await prisma.client.count({
          where: {
            idType: "USCC",
            idNumberBlind: sealed.idNumberBlind,
            deletedAt: null,
          },
        }),
      ).toBe(1);
      expect(first.deletedAt).toBeNull();
    });

    it("3. 单一开放销售机会部分唯一索引保持有效", async () => {
      const fixture = await createEnterpriseFixture();
      const client = await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: fixture.enterprise.name,
        uscc: fixture.uscc,
      });
      const first = await createLead({
        clientId: client.id,
        ownerId: actor.id,
      });

      await expect(
        createLead({
          clientId: client.id,
          ownerId: otherActor.id,
        }),
      ).rejects.toMatchObject({ code: "P2002" });

      await prisma.salesLead.update({
        where: { id: first.id },
        data: {
          poolStatus: "CLOSED",
          closedAt: new Date(),
        },
      });
      await expect(
        createLead({
          clientId: client.id,
          ownerId: otherActor.id,
        }),
      ).resolves.toMatchObject({ clientId: client.id });
      expect(
        await prisma.salesLead.count({
          where: { clientId: client.id, closedAt: null },
        }),
      ).toBe(1);
    });

    it("4. SalesLead 插入失败时 Client、来源、审计、锁事件与 receipt 整体回滚", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(20);
      const sourceName = `合成来源${syntheticSuffix()}`;
      const data = enterpriseInput(fixture.enterprise.id, {
        sourceName,
      });
      const failure = await installFailingInsertTrigger("SalesLead");

      try {
        await expect(runEnterpriseCreate(data)).rejects.toThrow(
          failure.marker,
        );
      } finally {
        await failure.cleanup();
      }

      await expectEnterpriseWritesRolledBack({
        enterpriseId: fixture.enterprise.id,
        sourceName,
        leadTitle: data.lead.title,
        operationId: data.operationId,
        expectedCounter: 20,
      });
    });

    it("5. Lead 审计失败时 Client、来源、Lead、锁事件与 receipt 全部回滚", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(30);
      const sourceName = `合成来源${syntheticSuffix()}`;
      const data = enterpriseInput(fixture.enterprise.id, {
        sourceName,
      });
      const failure = await installFailingInsertTrigger("AuditLog", {
        auditTargetType: "SalesLead",
      });

      try {
        await expect(runEnterpriseCreate(data)).rejects.toThrow(
          failure.marker,
        );
      } finally {
        await failure.cleanup();
      }

      await expectEnterpriseWritesRolledBack({
        enterpriseId: fixture.enterprise.id,
        sourceName,
        leadTitle: data.lead.title,
        operationId: data.operationId,
        expectedCounter: 30,
      });
    });

    it("6. 相同 operationId 重放返回相同 ID 且不重复写入", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(40);
      const data = enterpriseInput(fixture.enterprise.id);

      const first = await runEnterpriseCreate(data);
      const replay = await runEnterpriseCreate(data);

      expect(replay).toEqual(first);
      expect(
        await prisma.client.count({
          where: { enterpriseArchiveId: fixture.enterprise.id },
        }),
      ).toBe(1);
      expect(
        await prisma.salesLead.count({
          where: { clientId: first.clientId, closedAt: null },
        }),
      ).toBe(1);
      expect(
        await prisma.crmOperationReceipt.count({
          where: {
            actorId: actor.id,
            operationId: data.operationId,
            status: "SUCCESS",
          },
        }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: {
            userId: actor.id,
            targetId: { in: [first.clientId, first.leadId] },
          },
        }),
      ).toBe(2);
      expect(await readCustomerCounter()).toBe(41);
    });

    it("7. 软删除匹配客户通过 INACTIVE 阻止新建且不消耗计数器", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(50);
      const deletedClient = await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: fixture.enterprise.name,
        uscc: fixture.uscc,
        deletedAt: new Date(),
      });
      const data = enterpriseInput(fixture.enterprise.id);

      const error = await expectSafeActionError(
        runEnterpriseCreate(data),
        "该企业客户档案当前不可用，请联系管理员处理",
        [deletedClient.id, actor.id],
      );
      expect(error.code).toBe("CRM_CUSTOMER_INACTIVE");

      expect(
        await prisma.client.count({
          where: { enterpriseArchiveId: fixture.enterprise.id },
        }),
      ).toBe(1);
      expect(
        await prisma.salesLead.count({
          where: { clientId: deletedClient.id },
        }),
      ).toBe(0);
      expect(
        await prisma.crmOperationReceipt.count({
          where: {
            actorId: actor.id,
            operationId: data.operationId,
          },
        }),
      ).toBe(0);
      expect(await readCustomerCounter()).toBe(50);
    });

    it("8. 两个历史有效客户返回 MULTIPLE_CLIENTS 且零写入", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(60);
      await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: fixture.enterprise.name,
        uscc: fixture.uscc,
      });
      await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: `${fixture.enterprise.name}历史`,
        uscc: fixture.uscc,
        withIdentity: false,
      });
      const data = enterpriseInput(fixture.enterprise.id);

      await expectSafeActionError(
        runEnterpriseCreate(data),
        "该企业存在多个有效客户档案，请联系管理员合并后重试",
      );
      expect(
        await prisma.client.count({
          where: {
            enterpriseArchiveId: fixture.enterprise.id,
            deletedAt: null,
          },
        }),
      ).toBe(2);
      expect(
        await prisma.salesLead.count({
          where: {
            client: {
              enterpriseArchiveId: fixture.enterprise.id,
            },
          },
        }),
      ).toBe(0);
      expect(await readCustomerCounter()).toBe(60);
    });

    it("9a. 新建客户时联系人快照与 Client、Lead 同事务保存", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(70);
      const contactName = `合成联系人${syntheticSuffix()}`;
      const contactPhone = syntheticPhone();
      const data = enterpriseInput(fixture.enterprise.id, {
        contactName,
        contactPhone,
      });

      const result = await runEnterpriseCreate(data);
      const client = await prisma.client.findUniqueOrThrow({
        where: { id: result.clientId },
      });
      const lead = await prisma.salesLead.findUniqueOrThrow({
        where: { id: result.leadId },
      });

      expect(client).toMatchObject({
        enterpriseArchiveId: fixture.enterprise.id,
        phone: contactPhone,
      });
      expect(lead).toMatchObject({
        clientId: result.clientId,
        contactName,
        contactPhone,
      });
      expect(await readCustomerCounter()).toBe(71);
    });

    it("9b. OWN_OPEN 只锁定并更新本人开放机会，重放不重复更新", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(80);
      const client = await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: fixture.enterprise.name,
        uscc: fixture.uscc,
      });
      const lead = await createLead({
        clientId: client.id,
        ownerId: actor.id,
        contactName: "旧联系人",
        contactPhone: syntheticPhone(),
      });
      const data = enterpriseInput(fixture.enterprise.id, {
        contactName: "合成新联系人",
        contactPhone: syntheticPhone(),
      });

      const first = await runEnterpriseCreate(data);
      expect(first).toMatchObject({
        createdClient: false,
        createdLead: false,
        clientId: client.id,
        leadId: lead.id,
      });
      const afterFirst = await prisma.salesLead.findUniqueOrThrow({
        where: { id: lead.id },
      });
      expect(afterFirst).toMatchObject({
        ownerId: actor.id,
        stage: "NEW",
        contactName: data.contactName,
        contactPhone: data.contactPhone,
      });
      expect(
        await prisma.salesLead.count({
          where: { clientId: client.id },
        }),
      ).toBe(1);
      const auditCountAfterFirst = await prisma.auditLog.count({
        where: {
          userId: actor.id,
          action: "CRM_CUSTOMER_REUSE",
          targetId: client.id,
        },
      });
      expect(auditCountAfterFirst).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 10));
      const replay = await runEnterpriseCreate(data);
      const afterReplay = await prisma.salesLead.findUniqueOrThrow({
        where: { id: lead.id },
      });
      expect(replay).toEqual(first);
      expect(afterReplay.updatedAt.getTime()).toBe(
        afterFirst.updatedAt.getTime(),
      );
      expect(
        await prisma.auditLog.count({
          where: {
            userId: actor.id,
            action: "CRM_CUSTOMER_REUSE",
            targetId: client.id,
          },
        }),
      ).toBe(auditCountAfterFirst);
      expect(await readCustomerCounter()).toBe(80);
    });

    it("9c. OWN_OPEN 的其他负责人分支被安全阻断且不泄漏负责人信息", async () => {
      const fixture = await createEnterpriseFixture();
      await setCustomerCounter(90);
      const client = await createCompanyClient({
        enterpriseId: fixture.enterprise.id,
        enterpriseName: fixture.enterprise.name,
        uscc: fixture.uscc,
      });
      const lead = await createLead({
        clientId: client.id,
        ownerId: otherActor.id,
      });
      const data = enterpriseInput(fixture.enterprise.id);

      await expectSafeActionError(
        runEnterpriseCreate(data),
        "该客户已有其他销售正在跟进，请刷新后重试",
        [otherActor.id, otherActor.name, otherActor.email],
      );
      expect(
        await prisma.salesLead.count({
          where: { clientId: client.id },
        }),
      ).toBe(1);
      expect(
        await prisma.salesLead.findUniqueOrThrow({
          where: { id: lead.id },
          select: { ownerId: true },
        }),
      ).toEqual({ ownerId: otherActor.id });
      expect(
        await prisma.crmOperationReceipt.count({
          where: {
            actorId: actor.id,
            operationId: data.operationId,
          },
        }),
      ).toBe(0);
      expect(await readCustomerCounter()).toBe(90);
    });

    it("10. 个人广查无 SQL LIMIT，先设事务级超时，晚到的真实强命中不被截断", async () => {
      const suffix = randomBytes(6).toString("hex");
      const name = `合成精审客户${suffix}`;
      const phone = syntheticPhone();
      const strongId = `cmz${suffix}`;
      const falsePositiveIds = Array.from(
        { length: 11 },
        (_, index) => `cma${suffix}${String(index).padStart(2, "0")}`,
      );

      await prisma.client.createMany({
        data: falsePositiveIds.map((id, index) => ({
          id,
          name,
          type: "INDIVIDUAL" as const,
          phone: `${phone}-${index + 1}a`,
          updatedAt: new Date(
            `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
          ),
        })),
      });
      await prisma.client.create({
        data: {
          id: strongId,
          name,
          type: "INDIVIDUAL",
          phone,
          updatedAt: new Date("2025-01-01T00:00:00.000Z"),
        },
      });

      const probes: Array<{
        sql: string;
        timeoutBeforeQuery: string;
        rowCount: number;
      }> = [];
      const defaultTimeoutRows = await prisma.$queryRawUnsafe<
        Array<{ timeout: string }>
      >(
        "SELECT current_setting('statement_timeout', true) AS \"timeout\"",
      );
      const deps: SalesCustomerSearchDeps = {
        requireCrmSession: (async () => ({
          session: {
            user: {
              id: actor.id,
              role: "CLIENT_ADVISOR",
            },
          },
          scope: "OWN",
        })) as unknown as SalesCustomerSearchDeps["requireCrmSession"],
        db: createSearchDatabaseProbe(probes),
        rateLimitStore: new Map(),
        auditStrict: async (params) => {
          await prisma.auditLog.create({
            data: {
              userId: params.userId,
              action: params.action,
              targetType: params.targetType,
              targetId: params.targetId,
              detail: params.detail as
                | Prisma.InputJsonValue
                | undefined,
            },
          });
        },
      };

      const result = await searchSalesIndividualDuplicates(
        { name, phone },
        deps,
      );

      expect(probes).toHaveLength(1);
      expect(probes[0]?.rowCount).toBe(12);
      expect(probes[0]?.sql).not.toMatch(/\bLIMIT\b/i);
      expect(
        parseTimeoutMilliseconds(
          probes[0]?.timeoutBeforeQuery ?? "",
        ),
      ).toBe(INDIVIDUAL_DUPLICATE_STATEMENT_TIMEOUT_MS);
      expect(result.items).toHaveLength(10);
      expect(result.items[0]).toMatchObject({
        id: strongId,
        matchStrength: "STRONG",
      });
      expect(
        result.items.slice(1).every(
          (item) => item.matchStrength === "WEAK",
        ),
      ).toBe(true);
      const timeoutAfterRows = await prisma.$queryRawUnsafe<
        Array<{ timeout: string }>
      >(
        "SELECT current_setting('statement_timeout', true) AS \"timeout\"",
      );
      expect(timeoutAfterRows[0]?.timeout).toBe(
        defaultTimeoutRows[0]?.timeout,
      );
    }, 30_000);

    it("11. connection_limit=1 时并发 NEW 事务无嵌套事务或死锁", async () => {
      const singleConnectionUrl = new URL(testDatabaseUrl!);
      singleConnectionUrl.searchParams.set("connection_limit", "1");
      const singleConnectionPrisma = new PrismaClient({
        datasources: { db: { url: singleConnectionUrl.toString() } },
      });
      const year = shParts(new Date()).y;
      await setCustomerCounter(200);
      const inputs = Array.from({ length: 4 }, () =>
        individualInput({
          name: `合成受限池客户${syntheticSuffix()}`,
          phone: syntheticPhone(),
        }),
      );

      try {
        const results = await Promise.all(
          inputs.map((input) =>
            runIndividualCreate(
              input,
              actor.id,
              singleConnectionPrisma,
            ),
          ),
        );
        expect(new Set(results.map((item) => item.clientId)).size).toBe(4);
        expect(new Set(results.map((item) => item.leadId)).size).toBe(4);
        expect(await readCustomerCounter()).toBe(204);

        const clients = await singleConnectionPrisma.client.findMany({
          where: { id: { in: results.map((item) => item.clientId) } },
          select: { internalCode: true },
          orderBy: { internalCode: "asc" },
        });
        expect(clients.map((item) => item.internalCode)).toEqual(
          Array.from(
            { length: 4 },
            (_, index) => `KH-${year}-${String(201 + index).padStart(4, "0")}`,
          ),
        );
      } finally {
        await singleConnectionPrisma.$disconnect();
      }
    }, 60_000);

    it("12. Client/Lead 事务失败时 SystemSetting 计数器一并回滚", async () => {
      const fixture = await createEnterpriseFixture();
      const key = await setCustomerCounter(300);
      const data = enterpriseInput(fixture.enterprise.id);
      const failure = await installFailingInsertTrigger("SalesLead");

      try {
        await expect(runEnterpriseCreate(data)).rejects.toThrow(
          failure.marker,
        );
      } finally {
        await failure.cleanup();
      }

      const stored = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(readJsonCounterValue(stored.value)).toBe(300);
    });

    it("13. 并发 NEW 事务获得唯一且连续的客户编号", async () => {
      const year = shParts(new Date()).y;
      await setCustomerCounter(400);
      const inputs = Array.from({ length: 8 }, () =>
        individualInput({
          name: `合成并发客户${syntheticSuffix()}`,
          phone: syntheticPhone(),
        }),
      );
      const concurrentPrisma = new PrismaClient({
        datasources: {
          db: { url: connectionLimitedDatabaseUrl(8) },
        },
      });
      const barrier = createBarrier(8);
      const backendPids: number[] = [];
      let results: Awaited<ReturnType<typeof runIndividualCreate>>[] = [];

      try {
        results = await Promise.all(
          inputs.map((input) =>
            runIndividualCreate(
              input,
              actor.id,
              concurrentPrisma,
              (tx) =>
                pauseTransactionAtBarrier(
                  tx,
                  barrier,
                  backendPids,
                ),
            ),
          ),
        );
      } finally {
        barrier.dispose();
        await concurrentPrisma.$disconnect();
      }
      expect(barrier.arrivals).toBe(8);
      expect(new Set(backendPids).size).toBe(8);
      expect(new Set(results.map((item) => item.clientId)).size).toBe(8);
      expect(new Set(results.map((item) => item.leadId)).size).toBe(8);
      expect(await readCustomerCounter()).toBe(408);

      const clients = await prisma.client.findMany({
        where: { id: { in: results.map((item) => item.clientId) } },
        select: { internalCode: true },
        orderBy: { internalCode: "asc" },
      });
      expect(clients.map((item) => item.internalCode)).toEqual(
        Array.from(
          { length: 8 },
          (_, index) => `KH-${year}-${String(401 + index).padStart(4, "0")}`,
        ),
      );
    }, 45_000);

    it("14. REUSE、OWN、OTHER、INACTIVE、MULTIPLE、weak-OTHER 与校验失败不计数", async () => {
      await setCustomerCounter(500);

      const reuseFixture = await createEnterpriseFixture();
      const reuseClient = await createCompanyClient({
        enterpriseId: reuseFixture.enterprise.id,
        enterpriseName: reuseFixture.enterprise.name,
        uscc: reuseFixture.uscc,
      });
      await createLead({
        clientId: reuseClient.id,
        ownerId: actor.id,
        closed: true,
      });
      const reuseResult = await runEnterpriseCreate(
        enterpriseInput(reuseFixture.enterprise.id),
      );
      expect(reuseResult).toMatchObject({
        createdClient: false,
        createdLead: true,
        clientId: reuseClient.id,
      });

      const ownFixture = await createEnterpriseFixture();
      const ownClient = await createCompanyClient({
        enterpriseId: ownFixture.enterprise.id,
        enterpriseName: ownFixture.enterprise.name,
        uscc: ownFixture.uscc,
      });
      await createLead({
        clientId: ownClient.id,
        ownerId: actor.id,
      });
      const ownResult = await runEnterpriseCreate(
        enterpriseInput(ownFixture.enterprise.id),
      );
      expect(ownResult).toMatchObject({
        createdClient: false,
        createdLead: false,
        clientId: ownClient.id,
      });

      const otherFixture = await createEnterpriseFixture();
      const otherClient = await createCompanyClient({
        enterpriseId: otherFixture.enterprise.id,
        enterpriseName: otherFixture.enterprise.name,
        uscc: otherFixture.uscc,
      });
      await createLead({
        clientId: otherClient.id,
        ownerId: otherActor.id,
      });
      await expectSafeActionError(
        runEnterpriseCreate(enterpriseInput(otherFixture.enterprise.id)),
        "该客户已有其他销售正在跟进，请刷新后重试",
      );

      const inactiveFixture = await createEnterpriseFixture();
      await createCompanyClient({
        enterpriseId: inactiveFixture.enterprise.id,
        enterpriseName: inactiveFixture.enterprise.name,
        uscc: inactiveFixture.uscc,
        deletedAt: new Date(),
      });
      await expectSafeActionError(
        runEnterpriseCreate(
          enterpriseInput(inactiveFixture.enterprise.id),
        ),
        "该企业客户档案当前不可用，请联系管理员处理",
      );

      const multipleFixture = await createEnterpriseFixture();
      await createCompanyClient({
        enterpriseId: multipleFixture.enterprise.id,
        enterpriseName: multipleFixture.enterprise.name,
        uscc: multipleFixture.uscc,
      });
      await createCompanyClient({
        enterpriseId: multipleFixture.enterprise.id,
        enterpriseName: `${multipleFixture.enterprise.name}历史`,
        uscc: multipleFixture.uscc,
        withIdentity: false,
      });
      await expectSafeActionError(
        runEnterpriseCreate(
          enterpriseInput(multipleFixture.enterprise.id),
        ),
        "该企业存在多个有效客户档案，请联系管理员合并后重试",
      );

      const individualName = `合成弱重复${syntheticSuffix()}`;
      const weakClient = await prisma.client.create({
        data: {
          name: individualName,
          type: "INDIVIDUAL",
          phone: syntheticPhone(),
        },
        select: { id: true },
      });
      await createLead({
        clientId: weakClient.id,
        ownerId: otherActor.id,
      });
      await expectSafeActionError(
        runIndividualCreate(
          individualInput({
            name: individualName,
            phone: syntheticPhone(),
          }),
        ),
        "发现可能重复的客户已有其他销售跟进，请联系销售负责人处理",
        [otherActor.id, otherActor.name, otherActor.email],
      );

      const existingName = `合成已有个人${syntheticSuffix()}`;
      const existingPhone = syntheticPhone();
      const existingClient = await prisma.client.create({
        data: {
          name: existingName,
          type: "INDIVIDUAL",
          phone: existingPhone,
        },
        select: { id: true },
      });
      const individualReuse = await runIndividualCreate(
        individualInput({
          existingClientId: existingClient.id,
          name: existingName,
          phone: existingPhone,
        }),
      );
      expect(individualReuse).toMatchObject({
        createdClient: false,
        createdLead: true,
        clientId: existingClient.id,
      });
      const individualOwn = await runIndividualCreate(
        individualInput({
          existingClientId: existingClient.id,
          name: existingName,
          phone: existingPhone,
        }),
      );
      expect(individualOwn).toMatchObject({
        createdClient: false,
        createdLead: false,
        clientId: existingClient.id,
        leadId: individualReuse.leadId,
      });

      const individualOtherName = `合成他人个人${syntheticSuffix()}`;
      const individualOtherPhone = syntheticPhone();
      const individualOtherClient = await prisma.client.create({
        data: {
          name: individualOtherName,
          type: "INDIVIDUAL",
          phone: individualOtherPhone,
        },
        select: { id: true },
      });
      await createLead({
        clientId: individualOtherClient.id,
        ownerId: otherActor.id,
      });
      await expectSafeActionError(
        runIndividualCreate(
          individualInput({
            existingClientId: individualOtherClient.id,
            name: individualOtherName,
            phone: individualOtherPhone,
          }),
        ),
        "该客户已有其他销售正在跟进，请刷新后重试",
        [otherActor.id, otherActor.name, otherActor.email],
      );
      await expectSafeActionError(
        runIndividualCreate(
          individualInput({
            existingClientId: individualOtherClient.id,
            name: `合成不匹配${syntheticSuffix()}`,
            phone: individualOtherPhone,
          }),
        ),
        "所选客户不可用，请重新选择",
      );

      const invalidOperationId = randomUUID();
      const writesBeforeInvalid = await Promise.all([
        prisma.client.count(),
        prisma.clientSource.count(),
        prisma.salesLead.count(),
        prisma.salesLeadOwnershipEvent.count(),
        prisma.auditLog.count(),
      ]);
      const receiptCountBefore = await prisma.crmOperationReceipt.count({
        where: {
          actorId: actor.id,
          operationId: invalidOperationId,
        },
      });
      await expect(
        createSalesCustomerWithLead({
          kind: "ENTERPRISE",
          enterpriseArchiveId: "not-a-cuid",
          operationId: invalidOperationId,
          lead: {
            title: `合成无效输入${syntheticSuffix()}`,
          },
        }),
      ).rejects.toThrow("企业档案标识格式不正确");
      expect(
        await prisma.crmOperationReceipt.count({
          where: {
            actorId: actor.id,
            operationId: invalidOperationId,
          },
        }),
      ).toBe(receiptCountBefore);
      expect(
        await Promise.all([
          prisma.client.count(),
          prisma.clientSource.count(),
          prisma.salesLead.count(),
          prisma.salesLeadOwnershipEvent.count(),
          prisma.auditLog.count(),
        ]),
      ).toEqual(writesBeforeInvalid);
      expect(await readCustomerCounter()).toBe(500);
    }, 45_000);
  },
);
