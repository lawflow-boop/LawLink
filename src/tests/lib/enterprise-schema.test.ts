// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";

const models = () =>
  Prisma.dmmf.datamodel.models.map((model) => model.name);

const model = (name: string) =>
  Prisma.dmmf.datamodel.models.find((item) => item.name === name);

const field = (modelName: string, fieldName: string) =>
  model(modelName)?.fields.find((item) => item.name === fieldName);

const migrationPaths = {
  core: path.join(
    process.cwd(),
    "prisma/migrations/20261202150000_enterprise_archive/migration.sql",
  ),
  client: path.join(
    process.cwd(),
    "prisma/migrations/20261202151000_client_enterprise_archive_link/migration.sql",
  ),
  recovery: path.join(
    process.cwd(),
    "prisma/migrations/20261203120000_enterprise_import_recovery/migration.sql",
  ),
  rowEnterpriseFk: path.join(
    process.cwd(),
    "prisma/migrations/20261203130000_enterprise_import_rowresult_enterprise_fk/migration.sql",
  ),
};

const readOptional = async (filePath: string) => {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
};

const migrations = async () => {
  const [core, client, recovery, rowEnterpriseFk] = await Promise.all([
    readOptional(migrationPaths.core),
    readOptional(migrationPaths.client),
    readOptional(migrationPaths.recovery),
    readOptional(migrationPaths.rowEnterpriseFk),
  ]);
  return {
    core,
    client,
    recovery,
    rowEnterpriseFk,
    sql: `${core}\n${client}\n${recovery}\n${rowEnterpriseFk}`,
  };
};

const tableDdl = (sql: string, tableName: string) => {
  const marker = `CREATE TABLE "${tableName}" (`;
  const start = sql.indexOf(marker);
  if (start < 0) {
    return "";
  }
  const end = sql.indexOf("\n);", start);
  return end < 0 ? "" : sql.slice(start, end + 3);
};

describe("企业档案 Prisma 契约", () => {
  it("包含企业主档和子表", () => {
    expect(models()).toEqual(
      expect.arrayContaining([
        "EnterpriseArchive",
        "EnterprisePhone",
        "EnterpriseEmail",
        "EnterpriseFormerName",
        "EnterpriseIdentifier",
        "EnterpriseImportBatch",
        "EnterpriseImportRowResult",
      ]),
    );
  });

  it("导入批次支持租约恢复和逐行结果", async () => {
    const { recovery } = await migrations();
    expect(field("EnterpriseImportBatch", "processingToken")).toMatchObject({
      isRequired: false,
      type: "String",
    });
    expect(field("EnterpriseImportBatch", "leaseUntil")).toMatchObject({
      isRequired: false,
      type: "DateTime",
    });
    expect(field("EnterpriseImportBatch", "attempt")).toMatchObject({
      isRequired: true,
      hasDefaultValue: true,
    });
    expect(field("EnterpriseImportRowResult", "batch")).toMatchObject({
      relationFromFields: ["batchId"],
      relationOnDelete: "Cascade",
    });
    expect(field("EnterpriseImportRowResult", "enterprise")).toMatchObject({
      relationFromFields: ["enterpriseId"],
      relationOnDelete: "SetNull",
    });
    const { rowEnterpriseFk } = await migrations();
    expect(rowEnterpriseFk).toContain(
      'CREATE INDEX "EnterpriseImportRowResult_enterpriseId_idx"',
    );
    expect(rowEnterpriseFk).toContain(
      'CONSTRAINT "EnterpriseImportRowResult_enterpriseId_fkey"',
    );
    expect(rowEnterpriseFk).toContain("ON DELETE SET NULL");
    expect(recovery).toContain(
      'CREATE UNIQUE INDEX "EnterpriseImportRowResult_batchId_rowNumber_key"',
    );
    expect(recovery).toContain(
      'CONSTRAINT "EnterpriseImportRowResult_rowHash_format"',
    );
    expect(recovery).toContain(
      'CONSTRAINT "EnterpriseImportRowResult_rowNumber_positive"',
    );
  });

  it("企业主档不保存明文 USCC，盲索引唯一", () => {
    const archiveFields = model("EnterpriseArchive")?.fields.map(
      (item) => item.name,
    );
    expect(archiveFields).not.toContain("unifiedSocialCreditCode");
    expect(field("EnterpriseArchive", "unifiedSocialCreditCodeEncrypted")).toMatchObject({
      isRequired: true,
    });
    expect(field("EnterpriseArchive", "unifiedSocialCreditCodeBlind")).toMatchObject({
      isRequired: true,
      isUnique: true,
    });
    expect(field("EnterpriseArchive", "unifiedSocialCreditCodeLast4")).toMatchObject({
      isRequired: true,
    });
    expect(field("EnterpriseArchive", "notes")).toMatchObject({
      isRequired: false,
    });
  });

  it("主邮箱保存独立的 last4", () => {
    expect(field("EnterpriseEmail", "last4")).toMatchObject({
      isRequired: true,
      type: "String",
    });
  });

  it("EnterpriseIdentifier 仅保存密文和域分离盲索引", () => {
    const identifierFields = model("EnterpriseIdentifier")?.fields.map(
      (item) => item.name,
    );
    const identifierTypes = Prisma.dmmf.datamodel.enums
      .find((item) => item.name === "EnterpriseIdentifierType")
      ?.values.map((item) => item.name);

    expect(identifierTypes).not.toContain("USCC");
    expect(identifierFields).not.toContain("rawValue");
    expect(identifierFields).not.toContain("normalizedValue");
    expect(field("EnterpriseIdentifier", "encryptedValue")).toMatchObject({
      isRequired: true,
    });
    expect(field("EnterpriseIdentifier", "blindIndex")).toMatchObject({
      isRequired: true,
      isUnique: true,
    });
    expect(field("EnterpriseIdentifier", "last4")).toMatchObject({
      isRequired: true,
    });
    expect(field("EnterpriseIdentifier", "label")).toMatchObject({
      isRequired: false,
    });
  });

  it("工商日期使用 DATE，sourceType 无默认值", async () => {
    const { sql } = await migrations();
    expect(sql).toMatch(/"establishedAt"\s+DATE/);
    expect(sql).toMatch(/"approvedAt"\s+DATE/);
    expect(field("EnterpriseArchive", "sourceType")).toMatchObject({
      isRequired: true,
      hasDefaultValue: false,
    });
    expect(sql).toMatch(
      /"sourceType"\s+"EnterpriseSourceType"\s+NOT NULL,/,
    );
    expect(sql).not.toMatch(
      /"sourceType"\s+"EnterpriseSourceType"\s+NOT NULL\s+DEFAULT/,
    );
  });

  it("来源批次关系命名明确并使用 RESTRICT", async () => {
    const { sql } = await migrations();
    const relations = [
      ["EnterpriseArchive", "sourceBatch", "EnterpriseArchive_sourceBatchId_idx"],
      ["EnterpriseFormerName", "sourceBatch", "EnterpriseFormerName_sourceBatchId_idx"],
      ["EnterpriseIdentifier", "sourceBatch", "EnterpriseIdentifier_sourceBatchId_idx"],
    ] as const;

    for (const [modelName, relationName, indexName] of relations) {
      expect(field(modelName, relationName)).toMatchObject({
        relationFromFields: ["sourceBatchId"],
        relationOnDelete: "Restrict",
      });
      expect(sql).toContain(`CREATE INDEX "${indexName}"`);
    }
    expect(sql.match(/FOREIGN KEY \("sourceBatchId"\) REFERENCES "EnterpriseImportBatch"\("id"\) ON DELETE RESTRICT ON UPDATE CASCADE;/g)).toHaveLength(3);
  });

  it("企业编号以盲索引唯一，OTHER 必须有子类型标签", async () => {
    const { sql } = await migrations();
    expect(tableDdl(sql, "EnterpriseIdentifier")).toContain('"label"');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "EnterpriseIdentifier_blindIndex_key"',
    );
    expect(sql).toMatch(
      /CONSTRAINT "EnterpriseIdentifier_other_label_required"\s+CHECK/,
    );
    expect(sql).toContain(
      '"type" <> \'OTHER\' OR ("label" IS NOT NULL AND btrim("label") <> \'\')',
    );
    expect(sql).toContain(
      'COMMENT ON COLUMN "EnterpriseIdentifier"."blindIndex"',
    );
    expect(sql).toContain("ENTERPRISE_IDENTIFIER:");
  });

  it("USCC 盲索引记录独立 HMAC 域", async () => {
    const { sql } = await migrations();
    expect(sql).toContain(
      'COMMENT ON COLUMN "EnterpriseArchive"."unifiedSocialCreditCodeBlind"',
    );
    expect(sql).toContain("ENTERPRISE_USCC");
  });

  it("每家企业最多一个主电话和一个主邮箱", async () => {
    const { sql } = await migrations();
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "EnterprisePhone_enterpriseId_primary_key"\s+ON "EnterprisePhone"\("enterpriseId"\)\s+WHERE "kind" = 'PRIMARY';/,
    );
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "EnterpriseEmail_enterpriseId_primary_key"\s+ON "EnterpriseEmail"\("enterpriseId"\)\s+WHERE "kind" = 'PRIMARY';/,
    );
  });

  it("资本金额和参保人数有非负 CHECK", async () => {
    const { sql } = await migrations();
    const archiveDdl = tableDdl(sql, "EnterpriseArchive");
    for (const column of [
      "registeredCapitalAmount",
      "paidCapitalAmount",
      "insuredCount",
    ]) {
      expect(archiveDdl).toContain(`"${column}"`);
    }
    expect(sql).toContain(
      'CONSTRAINT "EnterpriseArchive_registeredCapitalAmount_nonnegative" CHECK ("registeredCapitalAmount" >= 0)',
    );
    expect(sql).toContain(
      'CONSTRAINT "EnterpriseArchive_paidCapitalAmount_nonnegative" CHECK ("paidCapitalAmount" >= 0)',
    );
    expect(sql).toContain(
      'CONSTRAINT "EnterpriseArchive_insuredCount_nonnegative" CHECK ("insuredCount" >= 0)',
    );
  });

  it("企业名称和法人检索使用 pg_trgm GIN", async () => {
    const { sql } = await migrations();
    expect(sql).toContain("CREATE EXTENSION IF NOT EXISTS pg_trgm;");
    expect(sql).toMatch(
      /CREATE INDEX "EnterpriseArchive_normalizedName_trgm"\s+ON "EnterpriseArchive" USING GIN \("normalizedName" gin_trgm_ops\);/,
    );
    expect(sql).toMatch(
      /CREATE INDEX "EnterpriseArchive_legalRepresentative_trgm"\s+ON "EnterpriseArchive" USING GIN \("normalizedLegalRepresentative" gin_trgm_ops\);/,
    );
    expect(sql).toMatch(
      /CREATE INDEX "EnterpriseFormerName_normalizedName_trgm"\s+ON "EnterpriseFormerName" USING GIN \("normalizedName" gin_trgm_ops\);/,
    );
  });

  it("迁移使用 session 级 lock_timeout，不依赖隐式事务", async () => {
    const { core, client, recovery, rowEnterpriseFk } = await migrations();
    for (const migration of [core, client, recovery, rowEnterpriseFk]) {
      expect(migration).toContain("SET lock_timeout = '5s';");
      expect(migration).not.toContain("SET LOCAL lock_timeout");
      expect(migration).not.toMatch(/^\s*BEGIN;/m);
      expect(migration).not.toMatch(/^\s*COMMIT;/m);
    }
    expect(core).toContain("不得假定整文件原子回滚");
  });

  it("四份迁移末尾 RESET lock_timeout", async () => {
    const { core, client, recovery, rowEnterpriseFk } = await migrations();
    expect(core.trimEnd()).toMatch(/RESET lock_timeout;$/);
    expect(client.trimEnd()).toMatch(/RESET lock_timeout;$/);
    expect(recovery.trimEnd()).toMatch(/RESET lock_timeout;$/);
    expect(rowEnterpriseFk.trimEnd()).toMatch(/RESET lock_timeout;$/);
    expect(core).toContain("成功路径绝不泄漏");
    expect(client).toContain("成功路径绝不泄漏");
    expect(recovery).toContain("成功路径恢复");
    expect(rowEnterpriseFk).toContain("成功路径恢复");
  });

  it("pg_trgm 扩展位于核心迁移所有对象之前", async () => {
    const { core } = await migrations();
    const extensionIndex = core.indexOf(
      "CREATE EXTENSION IF NOT EXISTS pg_trgm;",
    );
    const firstObjectIndex = Math.min(
      ...["CREATE TYPE", "CREATE TABLE", "CREATE FUNCTION", "CREATE TRIGGER"]
        .map((marker) => core.indexOf(marker))
        .filter((index) => index >= 0),
    );
    expect(extensionIndex).toBeGreaterThanOrEqual(0);
    expect(extensionIndex).toBeLessThan(firstObjectIndex);
  });

  it("blindIndex 和 last4 有数据库格式 CHECK", async () => {
    const { core } = await migrations();
    const blindChecks = [
      ["EnterpriseArchive", "unifiedSocialCreditCodeBlind"],
      ["EnterpriseIdentifier", "blindIndex"],
      ["EnterprisePhone", "blindIndex"],
      ["EnterpriseEmail", "blindIndex"],
    ] as const;
    const last4Checks = [
      ["EnterpriseArchive", "unifiedSocialCreditCodeLast4"],
      ["EnterpriseIdentifier", "last4"],
      ["EnterprisePhone", "last4"],
      ["EnterpriseEmail", "last4"],
    ] as const;

    for (const [table, column] of blindChecks) {
      expect(tableDdl(core, table)).toContain(`"${column}"`);
      expect(core).toContain(
        `CONSTRAINT "${table}_${column}_format" CHECK ("${column}" ~ '^[0-9a-f]{64}$')`,
      );
    }
    for (const [table, column] of last4Checks) {
      expect(tableDdl(core, table)).toContain(`"${column}"`);
      expect(core).toContain(
        `CONSTRAINT "${table}_${column}_format" CHECK ("${column}" ~ '^[A-Za-z0-9]{4}$')`,
      );
    }
  });

  it("迁移明确未确认已应用时禁止原地改 checksum", async () => {
    const { core, client } = await migrations();
    for (const migration of [core, client]) {
      expect(migration).toContain("_prisma_migrations");
      expect(migration).toContain("不得在已应用后原地修改");
      expect(migration).toContain("新增后续迁移");
    }
  });

  it("企业主档禁止硬删，子表外键同步使用 RESTRICT", async () => {
    const { sql } = await migrations();
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION lawlink_prevent_enterprise_archive_delete()",
    );
    expect(sql).toContain(
      "RAISE EXCEPTION 'EnterpriseArchive 禁止硬删除，请设置 deletedAt 软删除';",
    );
    expect(sql).toContain(
      'CREATE TRIGGER "EnterpriseArchive_no_delete"\nBEFORE DELETE ON "EnterpriseArchive"\nFOR EACH ROW\nEXECUTE FUNCTION lawlink_prevent_enterprise_archive_delete();',
    );

    for (const tableName of [
      "EnterprisePhone",
      "EnterpriseEmail",
      "EnterpriseFormerName",
      "EnterpriseIdentifier",
    ]) {
      expect(tableDdl(sql, tableName)).not.toBe("");
      expect(sql).toContain(
        `ALTER TABLE "${tableName}" ADD CONSTRAINT "${tableName}_enterpriseId_fkey" FOREIGN KEY ("enterpriseId") REFERENCES "EnterpriseArchive"("id") ON DELETE RESTRICT ON UPDATE CASCADE;`,
      );
    }
  });

  it("Client 关联使用独立迁移并带锁超时与维护窗口说明", async () => {
    const { core, client } = await migrations();
    expect(core).not.toContain(
      'ALTER TABLE "Client" ADD COLUMN "enterpriseArchiveId" TEXT;',
    );
    expect(client).toContain(
      'ALTER TABLE "Client" ADD COLUMN "enterpriseArchiveId" TEXT;',
    );
    expect(client).toContain(
      'CREATE INDEX "Client_enterpriseArchiveId_idx"',
    );
    expect(client).toContain("SET lock_timeout = '5s';");
    expect(client).not.toContain("SET LOCAL lock_timeout");
    expect(client).toContain(
      "-- 部署要求：先完成一致性备份，并在维护窗口执行。",
    );
  });

  it("迁移不使用明文 identifier 字段或 USCC identifier 枚举", async () => {
    const { sql } = await migrations();
    const archiveDdl = tableDdl(sql, "EnterpriseArchive");
    const identifierDdl = tableDdl(sql, "EnterpriseIdentifier");

    expect(archiveDdl).toContain(
      '"unifiedSocialCreditCodeEncrypted" TEXT NOT NULL',
    );
    expect(archiveDdl).not.toContain('"unifiedSocialCreditCode" TEXT NOT NULL');
    expect(identifierDdl).toContain('"encryptedValue" TEXT NOT NULL');
    expect(identifierDdl).not.toContain('"rawValue"');
    expect(identifierDdl).not.toContain('"normalizedValue"');
    expect(sql).toContain(
      'CREATE TYPE "EnterpriseIdentifierType" AS ENUM (\'TAXPAYER_ID\', \'REGISTRATION_NUMBER\', \'ORGANIZATION_CODE\', \'OTHER\');',
    );
  });
});
