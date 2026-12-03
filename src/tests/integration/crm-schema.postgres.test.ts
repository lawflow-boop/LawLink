// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;

let prisma: PrismaClient;
let savepointCounter = 0;

beforeAll(() => {
  if (!testDatabaseUrl) return;
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
});

afterAll(async () => {
  await prisma?.$disconnect();
});

const withRollback = async (
  run: (tx: Prisma.TransactionClient) => Promise<void>,
) => {
  const marker = "CRM_SCHEMA_INTEGRATION_ROLLBACK";
  try {
    await prisma.$transaction(
      async (tx) => {
        await run(tx);
        throw new Error(marker);
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(marker)) {
      throw error;
    }
  }
};

const expectSqlError = async (
  tx: Prisma.TransactionClient,
  operation: () => Promise<unknown>,
  expected: { code: string; messageParts: string[] },
) => {
  const savepoint = `crm_schema_expected_error_${++savepointCounter}`;
  await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
  try {
    let caught: unknown;
    try {
      await operation();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error & {
      code?: string;
      meta?: { constraint?: string };
    };
    const detail = `${error.code ?? ""}\n${error.message}`;
    expect(detail).toContain(expected.code);
    for (const part of expected.messageParts) {
      expect(detail).toContain(part);
    }
  } finally {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
  }
};

const createFixture = async (tx: Prisma.TransactionClient) => {
  const suffix = randomUUID();
  const user = await tx.user.create({
    data: {
      name: "CRM集成测试用户",
      email: `crm-schema-${suffix}@example.test`,
      passwordHash: "integration-test",
    },
    select: { id: true },
  });
  const client = await tx.client.create({
    data: {
      name: `CRM集成测试客户${suffix}`,
      type: "COMPANY",
      tags: [],
    },
    select: { id: true },
  });
  return { user, client };
};

if (postgresConfig.mode === "fail") {
  describe("CRM PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "CRM PostgreSQL 约束",
  () => {
    it("迁移已应用且默认公海规则存在", async () => {
      const migration = await prisma.$queryRaw<
        Array<{ migration_name: string; finished_at: Date | null }>
      >`
        SELECT "migration_name", "finished_at"
        FROM "_prisma_migrations"
        WHERE "migration_name" = '20261203140000_client_crm_mobile_pool'
      `;
      expect(migration).toHaveLength(1);
      expect(migration[0]?.finished_at).not.toBeNull();

      const rule = await prisma.leadPoolRule.findUnique({
        where: { id: "default" },
      });
      expect(rule).toMatchObject({
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 24,
        timezone: "Asia/Shanghai",
      });
    });

    it("部分唯一索引允许关闭后创建下一条销售机会", async () => {
      await withRollback(async (tx) => {
        const { user, client } = await createFixture(tx);
        const first = await tx.salesLead.create({
          data: {
            clientId: client.id,
            title: "第一次咨询",
            createdById: user.id,
            ownerId: user.id,
            poolStatus: "OWNED",
          },
        });

        await expectSqlError(
          tx,
          () =>
            tx.salesLead.create({
              data: {
                clientId: client.id,
                title: "重复开放机会",
                createdById: user.id,
                ownerId: user.id,
                poolStatus: "OWNED",
              },
            }),
          {
            code: "P2002",
            messageParts: ["Unique constraint failed", "clientId"],
          },
        );

        await tx.salesLead.update({
          where: { id: first.id },
          data: {
            poolStatus: "CLOSED",
            closedAt: new Date(),
          },
        });
        await expect(
          tx.salesLead.create({
            data: {
              clientId: client.id,
              title: "第二次咨询",
              createdById: user.id,
              ownerId: user.id,
              poolStatus: "OWNED",
            },
          }),
        ).resolves.toBeDefined();
      });
    });

    it("拒绝矛盾的公海归属与关闭状态", async () => {
      await withRollback(async (tx) => {
        const { user, client } = await createFixture(tx);
        await expectSqlError(
          tx,
          () =>
            tx.salesLead.create({
              data: {
                clientId: client.id,
                title: "错误公海归属",
                createdById: user.id,
                ownerId: user.id,
                poolStatus: "POOL",
                poolEnteredAt: new Date(),
              },
            }),
          {
            code: "23514",
            messageParts: ["SalesLead_pool_owner_consistency"],
          },
        );
        await expectSqlError(
          tx,
          () =>
            tx.salesLead.create({
              data: {
                clientId: client.id,
                title: "错误关闭状态",
                createdById: user.id,
                ownerId: user.id,
                poolStatus: "CLOSED",
              },
            }),
          {
            code: "23514",
            messageParts: ["SalesLead_closed_status_consistency"],
          },
        );
      });
    });

    it("规则单例和范围约束生效", async () => {
      await withRollback(async (tx) => {
        await expectSqlError(
          tx,
          () =>
            tx.leadPoolRule.create({
              data: { id: `rule-${randomUUID()}` },
            }),
          {
            code: "23514",
            messageParts: ["LeadPoolRule_singleton"],
          },
        );
        await expectSqlError(
          tx,
          () =>
            tx.leadPoolRule.update({
              where: { id: "default" },
              data: { warningDays: -1 },
            }),
          {
            code: "23514",
            messageParts: ["LeadPoolRule_warning_days_range"],
          },
        );
      });
    });

    it("销售机会历史外键阻止级联误删", async () => {
      await withRollback(async (tx) => {
        const { user, client } = await createFixture(tx);
        const lead = await tx.salesLead.create({
          data: {
            clientId: client.id,
            title: "历史保护测试",
            createdById: user.id,
            ownerId: user.id,
            poolStatus: "OWNED",
          },
        });
        await tx.clientActivity.create({
          data: {
            salesLeadId: lead.id,
            outcome: "CONNECTED",
            summary: "已沟通",
            createdById: user.id,
          },
        });

        await expectSqlError(
          tx,
          () =>
            tx.$executeRawUnsafe(
              'DELETE FROM "SalesLead" WHERE "id" = $1',
              lead.id,
            ),
          {
            code: "23001",
            messageParts: ["ClientActivity_salesLeadId_fkey"],
          },
        );
      });
    });

    it("迁移和预警查询索引真实存在", async () => {
      const indexes = await prisma.$queryRaw<
        Array<{ indexname: string; indexdef: string }>
      >`
        SELECT "indexname", "indexdef"
        FROM "pg_indexes"
        WHERE "schemaname" = current_schema()
          AND "indexname" IN (
            'SalesLead_one_open_per_client',
            'SalesLead_poolStatus_nextFollowUpAt_idx',
            'ClientActivity_salesLeadId_occurredAt_idx'
          )
      `;
      expect(indexes.map((item) => item.indexname).sort()).toEqual([
        "ClientActivity_salesLeadId_occurredAt_idx",
        "SalesLead_one_open_per_client",
        "SalesLead_poolStatus_nextFollowUpAt_idx",
      ]);
      const partial = indexes.find(
        (item) => item.indexname === "SalesLead_one_open_per_client",
      );
      expect(partial?.indexdef).toMatch(/WHERE.*closedAt.*IS NULL/i);
    });
  },
);
