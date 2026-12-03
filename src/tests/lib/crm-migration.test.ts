// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = path.join(
  process.cwd(),
  "prisma/migrations/20261203140000_client_crm_mobile_pool/migration.sql",
);

describe("CRM 迁移 SQL", () => {
  it("不删除既有企业档案 trigram 索引", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");

    expect(sql).not.toContain(
      'DROP INDEX "EnterpriseArchive_normalizedName_trgm"',
    );
    expect(sql).not.toContain(
      'DROP INDEX "EnterpriseArchive_legalRepresentative_trgm"',
    );
    expect(sql).not.toContain(
      'DROP INDEX "EnterpriseFormerName_normalizedName_trgm"',
    );
  });

  it("保证每个客户最多一条未关闭销售机会", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");
    const compact = sql.replace(/\s+/g, " ");

    expect(compact).toContain(
      'CREATE UNIQUE INDEX "SalesLead_one_open_per_client" ON "SalesLead" ("clientId") WHERE "closedAt" IS NULL',
    );
  });

  it("包含销售机会状态与公海归属一致性约束", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");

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

  it("约束规则单例、版本与天数范围并种入默认规则", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");

    for (const constraint of [
      "LeadPoolRule_singleton",
      "LeadPoolRule_version_positive",
      "LeadPoolRule_warning_days_range",
      "LeadPoolRule_grace_days_range",
      "LeadPoolRule_first_follow_up_hours_range",
      "LeadPoolRule_max_active_leads_range",
      "LeadPoolRule_timezone_nonempty",
    ]) {
      expect(sql).toContain(`"${constraint}"`);
    }
    expect(sql).toContain("CHECK (\"id\" = 'default')");
    expect(sql).toMatch(
      /INSERT INTO "LeadPoolRule"[\s\S]*VALUES \([\s\S]*'default',[\s\S]*7,[\s\S]*3,[\s\S]*24,[\s\S]*'Asia\/Shanghai'/,
    );
  });
});
