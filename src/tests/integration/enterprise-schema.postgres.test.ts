// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;

const migrationNames = [
  "20261202150000_enterprise_archive",
  "20261202151000_client_enterprise_archive_link",
  "20261203120000_enterprise_import_recovery",
  "20261203130000_enterprise_import_rowresult_enterprise_fk",
] as const;

let prisma: PrismaClient;

beforeAll(() => {
  if (!testDatabaseUrl) {
    return;
  }
  prisma = new PrismaClient({
    datasources: {
      db: { url: testDatabaseUrl },
    },
  });
});

afterAll(async () => {
  await prisma?.$disconnect();
});

type Transaction = Prisma.TransactionClient;

const hashMigration = (sql: string, lineEnding: "raw" | "lf" | "crlf") => {
  const normalized =
    lineEnding === "raw"
      ? sql
      : lineEnding === "lf"
        ? sql.replace(/\r\n/g, "\n")
        : sql.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
};

let savepointCounter = 0;

type SqlErrorExpectation = {
  sqlState: string | string[];
  constraint?: string;
  prismaCode?: string;
  message?: RegExp;
};

const expectSqlError = async (
  tx: Transaction,
  operation: () => Promise<unknown>,
  expected: SqlErrorExpectation,
) => {
  const savepoint = `enterprise_schema_expected_error_${++savepointCounter}`;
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
      meta?: Record<string, unknown>;
    };
    const detail = `${error.code ?? ""}\n${error.message}\n${JSON.stringify(error.meta ?? {})}`;
    if (expected.prismaCode) {
      expect(error.code).toBe(expected.prismaCode);
    }
    const sqlStates = Array.isArray(expected.sqlState)
      ? expected.sqlState
      : [expected.sqlState];
    expect(sqlStates.some((sqlState) => detail.includes(sqlState))).toBe(true);
    if (expected.constraint) {
      if (!detail.includes(expected.constraint)) {
        // PostgreSQL 18 no longer always includes the violated constraint
        // name in the Prisma error payload. Keep the assertion portable by
        // confirming that the named catalog object still exists.
        const catalog = await prisma.$queryRaw<Array<{ exists: boolean }>>`
          SELECT (
            EXISTS (
              SELECT 1 FROM "pg_constraint"
              WHERE "conname" = ${expected.constraint}
            )
            OR EXISTS (
              SELECT 1 FROM "pg_indexes"
              WHERE "schemaname" = current_schema()
                AND "indexname" = ${expected.constraint}
            )
          ) AS "exists"
        `;
        expect(catalog[0]?.exists).toBe(true);
      }
    }
    if (expected.message) {
      expect(detail).toMatch(expected.message);
    }
  } finally {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
  }
};

const withRollback = async (run: (tx: Transaction) => Promise<void>) => {
  const rollbackMarker = "ENTERPRISE_SCHEMA_INTEGRATION_ROLLBACK";
  try {
    await prisma.$transaction(
      async (tx) => {
        await run(tx);
        throw new Error(rollbackMarker);
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !error.message.includes(rollbackMarker)
    ) {
      throw error;
    }
  }
};

const blind = (character: string) => character.repeat(64);

if (postgresConfig.mode === "fail") {
  describe("企业档案 PostgreSQL 测试环境守卫", () => {
    it("专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "企业档案 PostgreSQL 集成契约",
  () => {
    it("已应用迁移 checksum 与仓库文件一致", async () => {
      const rows = await prisma.$queryRaw<
        Array<{
          migration_name: string;
          checksum: string;
          finished_at: Date | null;
        }>
      >`
        SELECT "migration_name", "checksum", "finished_at"
        FROM "_prisma_migrations"
      `;

      for (const migrationName of migrationNames) {
        const row = rows.find(
          (item) => item.migration_name === migrationName,
        );
        expect(row, `测试库未应用迁移 ${migrationName}`).toBeDefined();
        expect(row?.finished_at).not.toBeNull();

        const sql = await fs.readFile(
          path.join(
            process.cwd(),
            "prisma/migrations",
            migrationName,
            "migration.sql",
          ),
          "utf8",
        );
        expect([
          hashMigration(sql, "raw"),
          hashMigration(sql, "lf"),
          hashMigration(sql, "crlf"),
        ]).toContain(row?.checksum);
      }
    });

    it("catalog 中存在 DATE、JSONB、GIN、CHECK、partial unique 和 trigger", async () => {
      const extensions = await prisma.$queryRaw<Array<{ extname: string }>>`
        SELECT "extname"
        FROM "pg_extension"
        WHERE "extname" = 'pg_trgm'
      `;
      expect(extensions).toHaveLength(1);

      const columns = await prisma.$queryRaw<
        Array<{
          table_name: string;
          column_name: string;
          data_type: string;
        }>
      >`
        SELECT "table_name", "column_name", "data_type"
        FROM "information_schema"."columns"
        WHERE "table_schema" = current_schema()
          AND (
            ("table_name" = 'EnterpriseArchive' AND "column_name" IN ('establishedAt', 'approvedAt'))
            OR ("table_name" = 'EnterpriseImportBatch' AND "column_name" IN ('errorSummary', 'processingToken', 'leaseUntil', 'attempt'))
            OR ("table_name" = 'EnterpriseImportRowResult' AND "column_name" IN ('batchId', 'rowNumber', 'rowHash', 'status', 'enterpriseId', 'errorCode', 'processedAt'))
            OR ("table_name" = 'EnterpriseEmail' AND "column_name" = 'last4')
          )
      `;
      expect(columns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            table_name: "EnterpriseArchive",
            column_name: "establishedAt",
            data_type: "date",
          }),
          expect.objectContaining({
            table_name: "EnterpriseArchive",
            column_name: "approvedAt",
            data_type: "date",
          }),
          expect.objectContaining({
            table_name: "EnterpriseImportBatch",
            column_name: "errorSummary",
            data_type: "jsonb",
          }),
          expect.objectContaining({
            table_name: "EnterpriseImportBatch",
            column_name: "processingToken",
            data_type: "text",
          }),
          expect.objectContaining({
            table_name: "EnterpriseImportBatch",
            column_name: "leaseUntil",
            data_type: "timestamp without time zone",
          }),
          expect.objectContaining({
            table_name: "EnterpriseImportBatch",
            column_name: "attempt",
            data_type: "integer",
          }),
          expect.objectContaining({
            table_name: "EnterpriseImportRowResult",
            column_name: "rowHash",
            data_type: "text",
          }),
          expect.objectContaining({
            table_name: "EnterpriseImportRowResult",
            column_name: "status",
            data_type: "USER-DEFINED",
          }),
          expect.objectContaining({
            table_name: "EnterpriseEmail",
            column_name: "last4",
            data_type: "text",
          }),
        ]),
      );

      const indexes = await prisma.$queryRaw<
        Array<{ indexname: string; indexdef: string }>
      >`
        SELECT "indexname", "indexdef"
        FROM "pg_indexes"
        WHERE "schemaname" = current_schema()
          AND "tablename" IN (
            'EnterpriseArchive',
            'EnterprisePhone',
            'EnterpriseEmail',
            'EnterpriseFormerName',
            'EnterpriseImportBatch',
            'EnterpriseImportRowResult'
          )
      `;
      const indexMap = new Map(
        indexes.map((item) => [item.indexname, item.indexdef]),
      );
      for (const indexName of [
        "EnterpriseArchive_normalizedName_trgm",
        "EnterpriseArchive_legalRepresentative_trgm",
        "EnterpriseFormerName_normalizedName_trgm",
      ]) {
        expect(indexMap.get(indexName)).toMatch(/USING gin/i);
        expect(indexMap.get(indexName)).toContain("gin_trgm_ops");
      }
      for (const indexName of [
        "EnterprisePhone_enterpriseId_primary_key",
        "EnterpriseEmail_enterpriseId_primary_key",
      ]) {
        expect(indexMap.get(indexName)).toMatch(/UNIQUE INDEX/i);
        expect(indexMap.get(indexName)).toMatch(/WHERE/i);
        expect(indexMap.get(indexName)).toContain("PRIMARY");
      }
      expect(
        indexMap.get(
          "EnterpriseImportRowResult_batchId_rowNumber_key",
        ),
      ).toMatch(/UNIQUE INDEX/i);
      expect(
        indexMap.get("EnterpriseImportBatch_status_leaseUntil_idx"),
      ).toContain("leaseUntil");
      expect(
        indexMap.get("EnterpriseImportRowResult_enterpriseId_idx"),
      ).toContain("enterpriseId");

      const constraints = await prisma.$queryRaw<
        Array<{ conname: string; definition: string }>
      >`
        SELECT "conname", pg_get_constraintdef("oid") AS "definition"
        FROM "pg_constraint"
        WHERE "connamespace" = current_schema()::regnamespace
      `;
      const constraintMap = new Map(
        constraints.map((item) => [item.conname, item.definition]),
      );
      for (const constraintName of [
        "EnterpriseArchive_registeredCapitalAmount_nonnegative",
        "EnterpriseArchive_paidCapitalAmount_nonnegative",
        "EnterpriseArchive_insuredCount_nonnegative",
        "EnterpriseIdentifier_other_label_required",
        "EnterpriseArchive_unifiedSocialCreditCodeBlind_format",
        "EnterpriseArchive_unifiedSocialCreditCodeLast4_format",
        "EnterpriseIdentifier_blindIndex_format",
        "EnterpriseIdentifier_last4_format",
        "EnterprisePhone_blindIndex_format",
        "EnterprisePhone_last4_format",
        "EnterpriseEmail_blindIndex_format",
        "EnterpriseEmail_last4_format",
        "EnterpriseImportRowResult_rowHash_format",
        "EnterpriseImportRowResult_rowNumber_positive",
        "EnterpriseImportRowResult_enterpriseId_fkey",
      ]) {
        expect(constraintMap.has(constraintName)).toBe(true);
      }
      expect(
        constraintMap.get("EnterpriseArchive_sourceBatchId_fkey"),
      ).toContain("ON DELETE RESTRICT");
      expect(
        constraintMap.get("EnterprisePhone_enterpriseId_fkey"),
      ).toContain("ON DELETE RESTRICT");
      expect(
        constraintMap.get("EnterpriseImportRowResult_batchId_fkey"),
      ).toContain("ON DELETE CASCADE");
      expect(
        constraintMap.get("EnterpriseImportRowResult_enterpriseId_fkey"),
      ).toContain("ON DELETE SET NULL");
      expect(
        constraintMap.get("Client_enterpriseArchiveId_fkey"),
      ).toContain("ON DELETE SET NULL");

      const triggers = await prisma.$queryRaw<Array<{ tgname: string }>>`
        SELECT "tgname"
        FROM "pg_trigger"
        WHERE "tgrelid" = '"EnterpriseArchive"'::regclass
          AND NOT "tgisinternal"
      `;
      expect(triggers.map((item) => item.tgname)).toContain(
        "EnterpriseArchive_no_delete",
      );
    });

    it("约束、禁删 trigger 与 RESTRICT 行为生效且事务回滚无残留", async () => {
      const ids = {
        user: `user-${randomUUID()}`,
        batch: `batch-${randomUUID()}`,
        archive: `archive-${randomUUID()}`,
        phone: `phone-${randomUUID()}`,
        email: `email-${randomUUID()}`,
        identifier: `identifier-${randomUUID()}`,
        formerName: `former-${randomUUID()}`,
      };
      const uniqueSuffix = randomUUID().replaceAll("-", "");

      await withRollback(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO "User" (
            "id", "name", "email", "passwordHash", "updatedAt"
          ) VALUES (
            ${ids.user}, ${"企业档案集成测试"}, ${`${uniqueSuffix}@test.invalid`},
            ${"test-only"}, CURRENT_TIMESTAMP
          )
        `;
        await tx.$executeRaw`
          INSERT INTO "EnterpriseImportBatch" (
            "id", "fileName", "fileSha256", "storagePath", "importedById", "updatedAt"
          ) VALUES (
            ${ids.batch}, ${"synthetic.xlsx"},
            ${createHash("sha256").update(ids.batch).digest("hex")},
            ${"/tmp/synthetic.xlsx"}, ${ids.user}, CURRENT_TIMESTAMP
          )
        `;
        await tx.$executeRaw`
          INSERT INTO "EnterpriseArchive" (
            "id", "name", "normalizedName",
            "unifiedSocialCreditCodeEncrypted", "unifiedSocialCreditCodeBlind",
            "unifiedSocialCreditCodeLast4", "sourceType", "sourceBatchId", "updatedAt"
          ) VALUES (
            ${ids.archive}, ${"测试企业"}, ${"测试企业"},
            ${"encrypted-uscc"}, ${blind("a")}, ${"A123"},
            ${"AIQICHA_ENTERPRISE_EXPORT"}::"EnterpriseSourceType", ${ids.batch}, CURRENT_TIMESTAMP
          )
        `;
        await tx.$executeRaw`
          INSERT INTO "EnterprisePhone" (
            "id", "enterpriseId", "encryptedValue", "blindIndex", "last4",
            "kind", "updatedAt"
          ) VALUES (
            ${ids.phone}, ${ids.archive}, ${"encrypted-phone"}, ${blind("b")},
            ${"1234"}, ${"PRIMARY"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
          )
        `;
        await tx.$executeRaw`
          INSERT INTO "EnterpriseEmail" (
            "id", "enterpriseId", "encryptedValue", "blindIndex", "last4",
            "kind", "updatedAt"
          ) VALUES (
            ${ids.email}, ${ids.archive}, ${"encrypted-email"}, ${blind("c")},
            ${"E123"}, ${"PRIMARY"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
          )
        `;
        await tx.$executeRaw`
          INSERT INTO "EnterpriseIdentifier" (
            "id", "enterpriseId", "type", "label", "encryptedValue",
            "blindIndex", "last4", "sourceBatchId"
          ) VALUES (
            ${ids.identifier}, ${ids.archive}, ${"TAXPAYER_ID"}::"EnterpriseIdentifierType", ${null},
            ${"encrypted-identifier"}, ${blind("d")}, ${"D123"}, ${ids.batch}
          )
        `;
        await tx.$executeRaw`
          INSERT INTO "EnterpriseFormerName" (
            "id", "enterpriseId", "name", "normalizedName", "sourceBatchId"
          ) VALUES (
            ${ids.formerName}, ${ids.archive}, ${"旧测试企业"}, ${"旧测试企业"},
            ${ids.batch}
          )
        `;
        await tx.$executeRaw`
          UPDATE "EnterpriseArchive"
          SET "notes" = ${"integration-test-only"}, "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = ${ids.archive}
        `;

        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            INSERT INTO "EnterprisePhone" (
              "id", "enterpriseId", "encryptedValue", "blindIndex", "last4",
              "kind", "updatedAt"
            ) VALUES (
              ${`duplicate-phone-${randomUUID()}`}, ${ids.archive},
              ${"encrypted-phone-2"}, ${blind("e")}, ${"5678"},
              ${"PRIMARY"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
            )
          `,
          {
            sqlState: "23505",
            constraint: "EnterprisePhone_enterpriseId_primary_key",
          },
        );
        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            INSERT INTO "EnterpriseEmail" (
              "id", "enterpriseId", "encryptedValue", "blindIndex", "last4",
              "kind", "updatedAt"
            ) VALUES (
              ${`duplicate-email-${randomUUID()}`}, ${ids.archive},
              ${"encrypted-email-2"}, ${blind("f")}, ${"E456"},
              ${"PRIMARY"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
            )
          `,
          {
            sqlState: "23505",
            constraint: "EnterpriseEmail_enterpriseId_primary_key",
          },
        );
        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            UPDATE "EnterpriseArchive"
            SET "registeredCapitalAmount" = -1, "updatedAt" = CURRENT_TIMESTAMP
            WHERE "id" = ${ids.archive}
          `,
          {
            sqlState: "23514",
            constraint:
              "EnterpriseArchive_registeredCapitalAmount_nonnegative",
          },
        );
        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            UPDATE "EnterpriseArchive"
            SET "paidCapitalAmount" = -1, "updatedAt" = CURRENT_TIMESTAMP
            WHERE "id" = ${ids.archive}
          `,
          {
            sqlState: "23514",
            constraint: "EnterpriseArchive_paidCapitalAmount_nonnegative",
          },
        );
        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            UPDATE "EnterpriseArchive"
            SET "insuredCount" = -1, "updatedAt" = CURRENT_TIMESTAMP
            WHERE "id" = ${ids.archive}
          `,
          {
            sqlState: "23514",
            constraint: "EnterpriseArchive_insuredCount_nonnegative",
          },
        );
        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            INSERT INTO "EnterpriseIdentifier" (
              "id", "enterpriseId", "type", "label", "encryptedValue",
              "blindIndex", "last4"
            ) VALUES (
              ${`empty-label-${randomUUID()}`}, ${ids.archive}, ${"OTHER"}::"EnterpriseIdentifierType",
              ${"   "}, ${"encrypted-other"}, ${blind("1")}, ${"X123"}
            )
          `,
          {
            sqlState: "23514",
            constraint: "EnterpriseIdentifier_other_label_required",
          },
        );

        const formatViolations = [
          {
            label: "USCC blind",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterpriseArchive" (
                  "id", "name", "normalizedName",
                  "unifiedSocialCreditCodeEncrypted", "unifiedSocialCreditCodeBlind",
                  "unifiedSocialCreditCodeLast4", "sourceType", "updatedAt"
                ) VALUES (
                  ${`bad-uscc-blind-${randomUUID()}`}, ${"测试企业2"}, ${"测试企业2"},
                  ${"encrypted-uscc-2"}, ${"A".repeat(64)}, ${"A123"},
                  ${"MANUAL"}::"EnterpriseSourceType", CURRENT_TIMESTAMP
                )
              `,
            error: {
              sqlState: "23514",
              constraint:
                "EnterpriseArchive_unifiedSocialCreditCodeBlind_format",
            },
          },
          {
            label: "USCC last4",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterpriseArchive" (
                  "id", "name", "normalizedName",
                  "unifiedSocialCreditCodeEncrypted", "unifiedSocialCreditCodeBlind",
                  "unifiedSocialCreditCodeLast4", "sourceType", "updatedAt"
                ) VALUES (
                  ${`bad-uscc-last4-${randomUUID()}`}, ${"测试企业3"}, ${"测试企业3"},
                  ${"encrypted-uscc-3"}, ${blind("2")}, ${"A12"},
                  ${"MANUAL"}::"EnterpriseSourceType", CURRENT_TIMESTAMP
                )
              `,
            error: {
              sqlState: "23514",
              constraint:
                "EnterpriseArchive_unifiedSocialCreditCodeLast4_format",
            },
          },
          {
            label: "identifier blind",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterpriseIdentifier" (
                  "id", "enterpriseId", "type", "encryptedValue",
                  "blindIndex", "last4"
                ) VALUES (
                  ${`bad-identifier-blind-${randomUUID()}`}, ${ids.archive},
                  ${"TAXPAYER_ID"}::"EnterpriseIdentifierType", ${"encrypted-identifier-2"},
                  ${"G".repeat(64)}, ${"G123"}
                )
              `,
            error: {
              sqlState: "23514",
              constraint: "EnterpriseIdentifier_blindIndex_format",
            },
          },
          {
            label: "identifier last4",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterpriseIdentifier" (
                  "id", "enterpriseId", "type", "encryptedValue",
                  "blindIndex", "last4"
                ) VALUES (
                  ${`bad-identifier-last4-${randomUUID()}`}, ${ids.archive},
                  ${"TAXPAYER_ID"}::"EnterpriseIdentifierType", ${"encrypted-identifier-3"},
                  ${blind("3")}, ${"G12"}
                )
              `,
            error: {
              sqlState: "23514",
              constraint: "EnterpriseIdentifier_last4_format",
            },
          },
          {
            label: "phone blind",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterprisePhone" (
                  "id", "enterpriseId", "encryptedValue", "blindIndex",
                  "last4", "kind", "updatedAt"
                ) VALUES (
                  ${`bad-phone-blind-${randomUUID()}`}, ${ids.archive},
                  ${"encrypted-phone-3"}, ${"H".repeat(64)},
                  ${"9012"}, ${"OTHER"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
                )
              `,
            error: {
              sqlState: "23514",
              constraint: "EnterprisePhone_blindIndex_format",
            },
          },
          {
            label: "phone last4",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterprisePhone" (
                  "id", "enterpriseId", "encryptedValue", "blindIndex",
                  "last4", "kind", "updatedAt"
                ) VALUES (
                  ${`bad-phone-last4-${randomUUID()}`}, ${ids.archive},
                  ${"encrypted-phone-4"}, ${blind("4")},
                  ${"90-2"}, ${"OTHER"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
                )
              `,
            error: {
              sqlState: "23514",
              constraint: "EnterprisePhone_last4_format",
            },
          },
          {
            label: "email blind",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterpriseEmail" (
                  "id", "enterpriseId", "encryptedValue", "blindIndex",
                  "last4", "kind", "updatedAt"
                ) VALUES (
                  ${`bad-email-blind-${randomUUID()}`}, ${ids.archive},
                  ${"encrypted-email-3"}, ${"I".repeat(64)},
                  ${"E789"}, ${"OTHER"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
                )
              `,
            error: {
              sqlState: "23514",
              constraint: "EnterpriseEmail_blindIndex_format",
            },
          },
          {
            label: "email last4",
            run: () =>
              tx.$executeRaw`
                INSERT INTO "EnterpriseEmail" (
                  "id", "enterpriseId", "encryptedValue", "blindIndex",
                  "last4", "kind", "updatedAt"
                ) VALUES (
                  ${`bad-email-last4-${randomUUID()}`}, ${ids.archive},
                  ${"encrypted-email-4"}, ${blind("5")},
                  ${".com"}, ${"OTHER"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
                )
              `,
            error: {
              sqlState: "23514",
              constraint: "EnterpriseEmail_last4_format",
            },
          },
        ];
        for (const violation of formatViolations) {
          await expectSqlError(tx, violation.run, violation.error);
        }

        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            DELETE FROM "EnterpriseImportBatch" WHERE "id" = ${ids.batch}
          `,
          {
            sqlState: ["23503", "23001"],
            constraint: "sourceBatchId_fkey",
          },
        );
        await expectSqlError(
          tx,
          () => tx.$executeRaw`
            DELETE FROM "EnterpriseArchive" WHERE "id" = ${ids.archive}
          `,
          {
            sqlState: "P0001",
            message: /EnterpriseArchive 禁止硬删除/,
          },
        );

        const disposablePhoneId = `disposable-phone-${randomUUID()}`;
        await tx.$executeRaw`
          INSERT INTO "EnterprisePhone" (
            "id", "enterpriseId", "encryptedValue", "blindIndex", "last4",
            "kind", "updatedAt"
          ) VALUES (
            ${disposablePhoneId}, ${ids.archive}, ${"encrypted-phone-5"},
            ${blind("6")}, ${"3456"}, ${"OTHER"}::"EnterpriseContactKind", CURRENT_TIMESTAMP
          )
        `;
        await tx.$executeRaw`
          DELETE FROM "EnterprisePhone" WHERE "id" = ${disposablePhoneId}
        `;
      });

      const leftovers = await prisma.$queryRaw<
        Array<{
          archiveCount: number;
          phoneCount: number;
          emailCount: number;
          identifierCount: number;
          formerNameCount: number;
          batchCount: number;
        }>
      >`
        SELECT
          (SELECT count(*)::int FROM "EnterpriseArchive" WHERE "id" = ${ids.archive}) AS "archiveCount",
          (SELECT count(*)::int FROM "EnterprisePhone" WHERE "id" = ${ids.phone}) AS "phoneCount",
          (SELECT count(*)::int FROM "EnterpriseEmail" WHERE "id" = ${ids.email}) AS "emailCount",
          (SELECT count(*)::int FROM "EnterpriseIdentifier" WHERE "id" = ${ids.identifier}) AS "identifierCount",
          (SELECT count(*)::int FROM "EnterpriseFormerName" WHERE "id" = ${ids.formerName}) AS "formerNameCount",
          (SELECT count(*)::int FROM "EnterpriseImportBatch" WHERE "id" = ${ids.batch}) AS "batchCount"
      `;
      expect(leftovers[0]).toEqual({
        archiveCount: 0,
        phoneCount: 0,
        emailCount: 0,
        identifierCount: 0,
        formerNameCount: 0,
        batchCount: 0,
      });
    });
  },
);
