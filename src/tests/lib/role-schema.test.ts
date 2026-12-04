// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  fs.readFile(path.join(process.cwd(), relativePath), "utf8").catch(() => "");

const section = (source: string, startMarker: string, endMarker: string) => {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  return start >= 0 && end >= 0 ? source.slice(start, end) : "";
};

describe("谈案助理 Prisma 契约", () => {
  it("UserRole 声明 CASE_CONSULTANT", async () => {
    const schema = await read("prisma/schema.prisma");
    const userRole = section(schema, "enum UserRole {", "\n}");

    expect(userRole).toMatch(/^\s*CASE_CONSULTANT\s*$/m);
  });

  it("Intake 以可空命名关系保存接案顾问和谈案助理", async () => {
    const schema = await read("prisma/schema.prisma");
    const intake = section(schema, "model Intake {", "\n}");
    const user = section(schema, "model User {", "\n}");
    const compactIntake = intake.replace(/\s+/g, " ");
    const compactUser = user.replace(/\s+/g, " ");

    expect(intake).toMatch(/^\s*intakeAdvisorId\s+String\?\s*$/m);
    expect(compactIntake).toContain(
      'intakeAdvisor User? @relation("IntakeAdvisor", fields: [intakeAdvisorId], references: [id], onDelete: SetNull)',
    );
    expect(intake).toMatch(/^\s*caseConsultantId\s+String\?\s*$/m);
    expect(compactIntake).toContain(
      'caseConsultant User? @relation("CaseConsultant", fields: [caseConsultantId], references: [id], onDelete: SetNull)',
    );
    expect(intake).toMatch(/^\s*@@index\(\[intakeAdvisorId\]\)\s*$/m);
    expect(intake).toMatch(/^\s*@@index\(\[caseConsultantId\]\)\s*$/m);

    expect(compactUser).toContain(
      'intakeAdvisorIntakes Intake[] @relation("IntakeAdvisor")',
    );
    expect(compactUser).toContain(
      'caseConsultantIntakes Intake[] @relation("CaseConsultant")',
    );
  });

  it("迁移 SQL 增量添加枚举、字段、索引和外键", async () => {
    const sql = await read(
      "prisma/migrations/20261204170000_case_consultant/migration.sql",
    );

    expect(sql).toMatch(
      /ALTER TYPE "UserRole" ADD VALUE 'CASE_CONSULTANT';/,
    );
    expect(sql).toMatch(/"intakeAdvisorId" TEXT/);
    expect(sql).toMatch(/"caseConsultantId" TEXT/);
    expect(sql).toMatch(
      /CREATE INDEX "Intake_intakeAdvisorId_idx" ON "Intake"\("intakeAdvisorId"\);/,
    );
    expect(sql).toMatch(
      /CREATE INDEX "Intake_caseConsultantId_idx" ON "Intake"\("caseConsultantId"\);/,
    );
    expect(sql).toMatch(
      /ADD CONSTRAINT "Intake_intakeAdvisorId_fkey"\s+FOREIGN KEY \("intakeAdvisorId"\) REFERENCES "User"\("id"\)\s+ON DELETE SET NULL ON UPDATE CASCADE;/,
    );
    expect(sql).toMatch(
      /ADD CONSTRAINT "Intake_caseConsultantId_fkey"\s+FOREIGN KEY \("caseConsultantId"\) REFERENCES "User"\("id"\)\s+ON DELETE SET NULL ON UPDATE CASCADE;/,
    );
  });
});
