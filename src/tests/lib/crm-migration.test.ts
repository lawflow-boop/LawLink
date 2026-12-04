// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = path.join(process.cwd(), "prisma/migrations");
const baseMigrationPath = path.join(
  migrationsDir,
  "20261203140000_client_crm_mobile_pool/migration.sql",
);
const invariantsMigrationPath = path.join(
  migrationsDir,
  "20261203150000_client_crm_invariants/migration.sql",
);
const contactSnapshotMigrationPath = path.join(
  migrationsDir,
  "20261204190000_sales_lead_contact_snapshot/migration.sql",
);

const readMigration = (migrationPath: string) =>
  fs.readFile(migrationPath, "utf8");

describe("CRM 迁移 SQL", () => {
  it("不删除既有企业档案 trigram 索引", async () => {
    for (const migrationPath of [baseMigrationPath, invariantsMigrationPath]) {
      const sql = await readMigration(migrationPath);
      const dropIndexes = sql
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^DROP\s+INDEX\b/i.test(line));

      expect(dropIndexes).toEqual([]);
    }
  });

  it("不原地改写已发布的建表迁移", async () => {
    const sql = await readMigration(baseMigrationPath);

    expect(sql).toContain('CHECK ("warningDays" BETWEEN 0 AND 3650)');
    expect(sql).toContain('CHECK ("graceDays" BETWEEN 0 AND 3650)');
    expect(sql).not.toContain(
      '"SalesLeadOwnershipEvent_append_only_truncate"',
    );
    expect(sql).not.toContain(
      '"ClientActivity_salesLead_client_consistency"',
    );
  });

  it("保证每个客户最多一条未关闭销售机会", async () => {
    const sql = await readMigration(baseMigrationPath);
    const compact = sql.replace(/\s+/g, " ");

    expect(compact).toContain(
      'CREATE UNIQUE INDEX "SalesLead_one_open_per_client" ON "SalesLead" ("clientId") WHERE "closedAt" IS NULL',
    );
  });

  it("包含销售机会状态与公海归属一致性约束", async () => {
    const sql = await readMigration(baseMigrationPath);

    for (const constraint of [
      "SalesLead_closed_status_consistency",
      "SalesLead_pool_owner_consistency",
      "SalesLead_revision_nonnegative",
    ]) {
      expect(sql).toContain(`"${constraint}"`);
    }
    expect(sql).toMatch(
      /"poolStatus" = 'POOL'[\s\S]*"ownerId" IS NULL[\s\S]*"poolEnteredAt" IS NOT NULL/,
    );
    expect(sql).toMatch(
      /"poolStatus" IN \('OWNED', 'WARNING'\)[\s\S]*"ownerId" IS NOT NULL[\s\S]*"poolEnteredAt" IS NULL/,
    );
  });

  it("增量补齐客户活动双关联、回填和一致性触发器", async () => {
    const sql = await readMigration(invariantsMigrationPath);

    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "clientId" TEXT');
    expect(sql).toMatch(
      /UPDATE "ClientActivity" AS activity[\s\S]*SET "clientId" = lead\."clientId"[\s\S]*FROM "SalesLead" AS lead/,
    );
    expect(sql).toContain('ALTER COLUMN "clientId" SET NOT NULL');
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS "ClientActivity_clientId_occurredAt_idx"',
    );
    expect(sql).toContain('"ClientActivity_clientId_fkey"');
    expect(sql).toContain("ON DELETE RESTRICT ON UPDATE CASCADE");
    expect(sql).toContain(
      'CREATE TRIGGER "ClientActivity_salesLead_client_consistency"',
    );
    expect(sql).toContain(
      'CREATE TRIGGER "SalesLead_client_activity_consistency"',
    );
    expect(sql).toMatch(/FROM "SalesLead"[\s\S]*FOR SHARE/);
  });

  it("增量收紧规则范围", async () => {
    const sql = await readMigration(invariantsMigrationPath);

    for (const constraint of [
      "LeadPoolRule_warning_days_range",
      "LeadPoolRule_grace_days_range",
      "LeadPoolRule_max_active_leads_range",
    ]) {
      expect(sql).toContain(`DROP CONSTRAINT IF EXISTS "${constraint}"`);
      expect(sql).toContain(`ADD CONSTRAINT "${constraint}"`);
    }
    expect(sql).toContain('CHECK ("warningDays" BETWEEN 1 AND 365)');
    expect(sql).toContain('CHECK ("graceDays" BETWEEN 1 AND 90)');
    expect(sql).toContain(
      'CHECK ("maxActiveLeads" IS NULL OR "maxActiveLeads" BETWEEN 1 AND 1000)',
    );
  });

  it("归属事件只追加且同时阻止 UPDATE、DELETE 与 TRUNCATE", async () => {
    const sql = await readMigration(invariantsMigrationPath);

    expect(sql).toContain("SET lock_timeout = '5s'");
    expect(sql).toContain("RESET lock_timeout");
    expect(sql).toContain(
      'CREATE TRIGGER "SalesLeadOwnershipEvent_append_only"',
    );
    expect(sql).toMatch(
      /BEFORE UPDATE OR DELETE ON "SalesLeadOwnershipEvent"[\s\S]*FOR EACH ROW/,
    );
    expect(sql).toContain(
      'CREATE TRIGGER "SalesLeadOwnershipEvent_append_only_truncate"',
    );
    expect(sql).toMatch(
      /BEFORE TRUNCATE ON "SalesLeadOwnershipEvent"[\s\S]*FOR EACH STATEMENT/,
    );
    expect(sql).toContain(
      "lawlink_prevent_crm_ownership_event_mutation",
    );
  });

  it("归属事件用户外键改为 Restrict，避免删除用户触发历史改写", async () => {
    const sql = await readMigration(invariantsMigrationPath);

    for (const constraint of [
      "SalesLeadOwnershipEvent_fromOwnerId_fkey",
      "SalesLeadOwnershipEvent_toOwnerId_fkey",
      "SalesLeadOwnershipEvent_actorId_fkey",
    ]) {
      const start = sql.indexOf(`ADD CONSTRAINT "${constraint}"`);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(sql.slice(start, start + 220)).toContain(
        "ON DELETE RESTRICT ON UPDATE CASCADE",
      );
    }
  });

  it("SalesLead 联系人快照迁移向后兼容且释放锁超时", async () => {
    const sql = await readMigration(contactSnapshotMigrationPath);
    const compact = sql.replace(/\s+/g, " ");

    expect(sql).toContain("SET lock_timeout = '5s'");
    expect(sql).toContain("RESET lock_timeout");
    expect(sql).toMatch(/向后兼容|backward/i);
    expect(sql).toMatch(/回滚|rollback/i);
    expect(sql).toMatch(/丢失|loss/i);
    expect(compact.match(/ALTER TABLE "SalesLead"/g)).toHaveLength(1);
    expect(compact).toContain(
      'ADD COLUMN "contactName" TEXT, ADD COLUMN "contactPhone" TEXT',
    );
    expect(compact).not.toContain("NOT NULL");
    expect(compact).not.toContain("DEFAULT");
  });
});
