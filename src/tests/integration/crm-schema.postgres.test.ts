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
  expected: { code: string | string[]; messageParts: string[] },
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
    const expectedCodes = Array.isArray(expected.code)
      ? expected.code
      : [expected.code];
    expect(
      expectedCodes.some(
        (code) => error.code === code || detail.includes(code),
      ),
    ).toBe(true);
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
      const migrations = await prisma.$queryRaw<
        Array<{ migration_name: string; finished_at: Date | null }>
      >`
        SELECT "migration_name", "finished_at"
        FROM "_prisma_migrations"
        WHERE "migration_name" IN (
          '20261203140000_client_crm_mobile_pool',
          '20261203150000_client_crm_invariants'
        )
      `;
      expect(migrations.map((item) => item.migration_name).sort()).toEqual([
        "20261203140000_client_crm_mobile_pool",
        "20261203150000_client_crm_invariants",
      ]);
      expect(
        migrations.every((item) => item.finished_at !== null),
      ).toBe(true);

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
              data: { warningDays: 0 },
            }),
          {
            code: "23514",
            messageParts: ["LeadPoolRule_warning_days_range"],
          },
        );
        for (const [field, value, constraint] of [
          ["warningDays", 366, "LeadPoolRule_warning_days_range"],
          ["graceDays", 0, "LeadPoolRule_grace_days_range"],
          ["graceDays", 91, "LeadPoolRule_grace_days_range"],
          [
            "firstFollowUpHours",
            721,
            "LeadPoolRule_first_follow_up_hours_range",
          ],
          [
            "maxActiveLeads",
            1001,
            "LeadPoolRule_max_active_leads_range",
          ],
          ["timezone", "   ", "LeadPoolRule_timezone_nonempty"],
        ] as const) {
          await expectSqlError(
            tx,
            () =>
              tx.leadPoolRule.update({
                where: { id: "default" },
                data: { [field]: value },
              }),
            {
              code: "23514",
              messageParts: [constraint],
            },
          );
        }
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
            clientId: client.id,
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
            code: ["23001", "23503"],
            messageParts: ["ClientActivity_salesLeadId_fkey"],
          },
        );

        const event = await tx.salesLeadOwnershipEvent.create({
          data: {
            salesLeadId: lead.id,
            action: "ASSIGN",
            actorId: user.id,
            toOwnerId: user.id,
          },
        });
        await expectSqlError(
          tx,
          () =>
            tx.salesLeadOwnershipEvent.update({
              where: { id: event.id },
              data: { reason: "试图修改审计历史" },
            }),
          {
            code: "55000",
            messageParts: ["append-only"],
          },
        );
      });
    });

    it("三条 CRM 历史外键均为 Restrict", async () => {
      const constraints = await prisma.$queryRaw<
        Array<{ conname: string; confdeltype: string }>
      >`
        SELECT "conname", "confdeltype"::text AS "confdeltype"
        FROM "pg_constraint"
        WHERE "contype" = 'f'
          AND "conname" IN (
            'ClientActivity_salesLeadId_fkey',
            'ClientFollowUp_salesLeadId_fkey',
            'SalesLeadOwnershipEvent_salesLeadId_fkey'
          )
      `;
      expect(constraints).toHaveLength(3);
      expect(
        constraints.every((item) => item.confdeltype === "r"),
      ).toBe(true);
    });

    it("客户活动必须与销售机会属于同一客户", async () => {
      await withRollback(async (tx) => {
        const { user, client } = await createFixture(tx);
        const otherClient = await tx.client.create({
          data: {
            name: `CRM另一客户${randomUUID()}`,
            type: "COMPANY",
            tags: [],
          },
        });
        const lead = await tx.salesLead.create({
          data: {
            clientId: client.id,
            title: "客户一致性测试",
            createdById: user.id,
            ownerId: user.id,
            poolStatus: "OWNED",
          },
        });

        await expectSqlError(
          tx,
          () =>
            tx.clientActivity.create({
              data: {
                salesLeadId: lead.id,
                clientId: otherClient.id,
                outcome: "CONNECTED",
                summary: "错误客户",
                createdById: user.id,
              },
            }),
          {
            code: "23514",
            messageParts: [
              "ClientActivity.clientId must equal SalesLead.clientId",
            ],
          },
        );

        const activity = await tx.clientActivity.create({
          data: {
            salesLeadId: lead.id,
            clientId: client.id,
            outcome: "CONNECTED",
            summary: "客户一致",
            createdById: user.id,
          },
        });
        await expectSqlError(
          tx,
          () =>
            tx.clientActivity.update({
              where: { id: activity.id },
              data: { clientId: otherClient.id },
            }),
          {
            code: "23514",
            messageParts: [
              "ClientActivity.clientId must equal SalesLead.clientId",
            ],
          },
        );
        await expectSqlError(
          tx,
          () =>
            tx.salesLead.update({
              where: { id: lead.id },
              data: { clientId: otherClient.id },
            }),
          {
            code: "23514",
            messageParts: [
              "SalesLead.clientId cannot change after activities exist",
            ],
          },
        );
      });
    });

    it("归属事件禁止删除、清空且用户外键阻止硬删除", async () => {
      await withRollback(async (tx) => {
        const { user, client } = await createFixture(tx);
        const historicalActor = await tx.user.create({
          data: {
            name: "CRM历史经办人",
            email: `crm-history-${randomUUID()}@example.test`,
            passwordHash: "integration-test",
          },
        });
        const lead = await tx.salesLead.create({
          data: {
            clientId: client.id,
            title: "只追加历史测试",
            createdById: user.id,
            ownerId: user.id,
            poolStatus: "OWNED",
          },
        });
        const event = await tx.salesLeadOwnershipEvent.create({
          data: {
            salesLeadId: lead.id,
            action: "TRANSFER",
            fromOwnerId: historicalActor.id,
            toOwnerId: historicalActor.id,
            actorId: historicalActor.id,
          },
        });

        await expectSqlError(
          tx,
          () =>
            tx.$executeRawUnsafe(
              'DELETE FROM "SalesLeadOwnershipEvent" WHERE "id" = $1',
              event.id,
            ),
          {
            code: "55000",
            messageParts: ["SalesLeadOwnershipEvent is append-only"],
          },
        );
        await expectSqlError(
          tx,
          () =>
            tx.$executeRawUnsafe(
              'TRUNCATE TABLE "SalesLeadOwnershipEvent"',
            ),
          {
            code: "55000",
            messageParts: ["SalesLeadOwnershipEvent is append-only"],
          },
        );
        await expectSqlError(
          tx,
          () =>
            tx.$executeRawUnsafe(
              'DELETE FROM "User" WHERE "id" = $1',
              historicalActor.id,
            ),
          {
            code: ["23001", "23503"],
            messageParts: ["SalesLeadOwnershipEvent_"],
          },
        );
      });
    });

    it("归属事件三个用户外键均为 Restrict", async () => {
      const constraints = await prisma.$queryRaw<
        Array<{ conname: string; confdeltype: string }>
      >`
        SELECT "conname", "confdeltype"::text AS "confdeltype"
        FROM "pg_constraint"
        WHERE "contype" = 'f'
          AND "conname" IN (
            'SalesLeadOwnershipEvent_fromOwnerId_fkey',
            'SalesLeadOwnershipEvent_toOwnerId_fkey',
            'SalesLeadOwnershipEvent_actorId_fkey'
          )
      `;
      expect(constraints).toHaveLength(3);
      expect(
        constraints.every((item) => item.confdeltype === "r"),
      ).toBe(true);
    });

    it("迁移、预警和企业搜索索引真实存在", async () => {
      const indexes = await prisma.$queryRaw<
        Array<{ indexname: string; indexdef: string }>
      >`
        SELECT "indexname", "indexdef"
        FROM "pg_indexes"
        WHERE "schemaname" = current_schema()
          AND "indexname" IN (
            'SalesLead_one_open_per_client',
            'SalesLead_poolStatus_nextFollowUpAt_idx',
            'ClientActivity_salesLeadId_occurredAt_idx',
            'ClientActivity_clientId_occurredAt_idx',
            'EnterpriseArchive_normalizedName_trgm',
            'EnterpriseArchive_legalRepresentative_trgm',
            'EnterpriseFormerName_normalizedName_trgm'
          )
      `;
      expect(indexes.map((item) => item.indexname).sort()).toEqual([
        "ClientActivity_clientId_occurredAt_idx",
        "ClientActivity_salesLeadId_occurredAt_idx",
        "EnterpriseArchive_legalRepresentative_trgm",
        "EnterpriseArchive_normalizedName_trgm",
        "EnterpriseFormerName_normalizedName_trgm",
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
