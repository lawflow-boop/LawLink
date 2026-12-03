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
    const dropIndexes = sql
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^DROP\s+INDEX\b/i.test(line));

    expect(dropIndexes).toEqual([]);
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

  it("客户活动同时关联销售机会与客户", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");

    expect(sql).toMatch(
      /CREATE TABLE "ClientActivity" \([\s\S]*"salesLeadId" TEXT NOT NULL,[\s\S]*"clientId" TEXT NOT NULL/,
    );
    expect(sql).toContain(
      'CREATE INDEX "ClientActivity_clientId_occurredAt_idx" ON "ClientActivity"("clientId", "occurredAt")',
    );
    expect(sql).toContain(
      'ALTER TABLE "ClientActivity" ADD CONSTRAINT "ClientActivity_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT',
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
    expect(sql).toContain(
      'CHECK ("warningDays" BETWEEN 1 AND 365)',
    );
    expect(sql).toContain('CHECK ("graceDays" BETWEEN 1 AND 90)');
    expect(sql).toContain(
      'CHECK ("maxActiveLeads" IS NULL OR "maxActiveLeads" BETWEEN 1 AND 1000)',
    );
    expect(sql).toMatch(
      /INSERT INTO "LeadPoolRule"[\s\S]*VALUES \([\s\S]*'default',[\s\S]*7,[\s\S]*3,[\s\S]*24,[\s\S]*'Asia\/Shanghai'/,
    );
  });

  it("归属事件只追加且迁移限制锁等待", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");

    expect(sql).toContain("SET lock_timeout = '5s'");
    expect(sql).toContain("RESET lock_timeout");
    expect(sql).toContain(
      'CREATE TRIGGER "SalesLeadOwnershipEvent_append_only"',
    );
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON "SalesLeadOwnershipEvent"/);
    expect(sql).toContain("lawlink_prevent_crm_ownership_event_mutation");
  });
});
