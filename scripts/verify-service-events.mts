/**
 * 第4步·真库验证（回滚事务，合成资料，禁用外发与定时作业）。
 *
 * 用法（在工作树根）：
 *   set -a; . /path/to/main/.env; set +a
 *   LAWLINK_VERIFY_DB=lawlink_e2e npx tsx scripts/verify-service-events.mts
 *
 * 默认库 lawlink_e2e；LAWLINK_VERIFY_DB=lawlink（主库）须同时设 LAWLINK_VERIFY_ALLOW_MAIN=1。
 * 全部写入在一个事务内，结束即 ROLLBACK；DDL（缺表时按迁移 SQL 临时建表）随回滚消失。
 *
 * 验证项：
 *   A. 事务内 create 撞唯一约束毒化事务（25P02）——savepoint 内复现，回滚 savepoint 后继续。
 *   B. 登记与落账用 createMany + skipDuplicates：重复来源键不重复生成，事务仍可用。
 *   C. 草稿一律 PENDING；责任记录与催核通知同事务落库；UNIQUE(origin, sourceRuleId) 生效。
 *   D. v50 种子只新增 12 条，v49 的 16 条逐字段不变；既有 Deadline（origin 为 NULL）不受影响。
 *   E. 住所、在押、月末与管辖继承：按真实规则行计算。
 *   F. 更正：待核草稿重算；已确认期限不改 dueAt，仅标记待复核。
 *   G. 忽略（执行 CANCEL）与作废：先处置未办结期限才能作废事件；记录保留。
 */
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ─── 环境隔离（须在 prisma 首次 import 前设定） ───
let mainUrl = process.env.DATABASE_URL;
if (!mainUrl) {
  try {
    mainUrl = /DATABASE_URL="([^"]+)"/.exec(readFileSync(join(import.meta.dirname, "../.env"), "utf8"))?.[1];
  } catch {
    mainUrl = undefined;
  }
}
assert.ok(mainUrl, "请设置 DATABASE_URL，或在仓库根提供 .env");
const dbName = process.env.LAWLINK_VERIFY_DB || "lawlink_e2e";
if (dbName === "lawlink") assert.equal(process.env.LAWLINK_VERIFY_ALLOW_MAIN, "1", "指向主库须显式设 LAWLINK_VERIFY_ALLOW_MAIN=1");
process.env.DATABASE_URL = mainUrl.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
process.env.APP_STORAGE_DIR = mkdtempSync(join(tmpdir(), "lawlink-verify-storage-"));
process.env.STORAGE_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.DISABLE_CRON = "1";

const { prisma } = await import("../src/lib/prisma");
const { serviceEventMetaSchema } = await import("../src/lib/service-events/vocab");
const { registerServiceEventTx, correctServiceEventTx, voidServiceEventTx, listServiceEventsData, previewCandidatesData } = await import("../src/server/events/core");
const { registerExpressServiceEventTx, flagExpressReturnedEventsTx, parseEventMetaOrNull } = await import("../src/server/express/service-event");
const { registerSmsServiceEventCore } = await import("../src/server/sms/confirm-core");
const { createCompanionTasksTx, closeCompanionTaskTx } = await import("../src/server/tasks/companion-core");
const { canReceiveScheduleReminder } = await import("../src/server/reminders/access");
const { retireScheduleReminders } = await import("../src/server/reminders/schedule");
const { responsibilityReady, changeWorkTx } = await import("../src/server/reminders/responsibility");
const { backfillV49TriggerMappings, deadlineRuleSeeds: v49RuleSeeds } = await import("../prisma/seeds/v49-deadline-rules");
const { deadlineRuleSeedsV50, seedV50DeadlineRules, V49_RULE_CODES } = await import("../prisma/seeds/v50-deadline-rules");

const parse = (v: unknown) => {
  const r = serviceEventMetaSchema.safeParse(v);
  return r.success ? r.data : null;
};

const rollback = new Error("ROLLBACK");
let assertions = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  assertions++;
  console.log(`  ✓ ${msg}`);
};
const rejects = async (fn: () => Promise<unknown>, needle: string, msg: string) => {
  try {
    await fn();
  } catch (e) {
    assert.ok(e instanceof Error && e.message.includes(needle), `${msg}（实际错误：${e instanceof Error ? e.message : String(e)}）`);
    assertions++;
    console.log(`  ✓ ${msg}`);
    return;
  }
  assert.fail(`${msg}：预期被拒绝，实际放行`);
};

const READ_GRANT_SQL = readFileSync(join(import.meta.dirname, "../prisma/migrations/20261225000001_matter_read_grant/migration.sql"), "utf8");
const readGrantStatements = READ_GRANT_SQL.split(";").map((x) => x.replace(/--[^\n]*/g, "").trim()).filter(Boolean);
const MIGRATION_SQL = readFileSync(join(import.meta.dirname, "../prisma/migrations/20261225000004_service_event_deadline_origin/migration.sql"), "utf8");
const statements = MIGRATION_SQL.split(";").map((x) => x.replace(/--[^\n]*/g, "").trim()).filter(Boolean);

const tag = randomUUID().slice(0, 8);
const subject = (overrides: Record<string, unknown> = {}) => ({
  name: "张某",
  side: "OUR" as const,
  standing: "DEFENDANT" as const,
  domicile: "UNKNOWN" as const,
  custody: "NO" as const,
  awardType: "UNKNOWN" as const,
  unrelatedToOriginalJudgment: "UNKNOWN" as const,
  ...overrides
});
const meta = (overrides: Record<string, unknown> = {}) => ({
  subject: subject(),
  method: "DIRECT" as const,
  docType: "JUDGMENT" as const,
  source: { type: "MANUAL" as const },
  verification: { status: "UNVERIFIED" as const },
  version: 1,
  versions: [],
  ...overrides
});

try {
  await prisma.$transaction(async (tx) => {
    console.log(`库：${dbName}`);

    // ─── 0. 结构：缺表 / 缺列时在事务内按迁移 SQL 临时补齐（回滚即消失） ───
    const [hasGrant] = await tx.$queryRaw<{ ready: boolean }[]>`SELECT to_regclass('public."MatterReadGrant"') IS NOT NULL AS ready`;
    if (!hasGrant?.ready) {
      for (const statement of readGrantStatements) await tx.$executeRawUnsafe(statement);
      console.log("  · 本库无 MatterReadGrant：已在事务内按迁移 SQL 临时建表（回滚后消失）");
    }
    const [hasEvent] = await tx.$queryRaw<{ ready: boolean }[]>`SELECT to_regclass('public."ServiceEvent"') IS NOT NULL AS ready`;
    if (!hasEvent?.ready) {
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      console.log("  · 本库无 ServiceEvent：已在事务内按迁移 SQL 临时建表（回滚后消失）");
    }
    const indexes = await tx.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE tablename IN ('ServiceEvent','Deadline')`;
    ok(indexes.some((i) => i.indexname === "ServiceEvent_src_key"), "ServiceEvent.src 唯一索引存在");
    ok(indexes.some((i) => i.indexname === "Deadline_origin_sourceRuleId_key"), "Deadline UNIQUE(origin, sourceRuleId) 存在");

    // ─── D. v49 定向补标 + v50 种子：v49 全部原有业务字段、verifiedAt、enabled 零改动，9 条自动触发、7 条非送达起算保持 triggerKey=null ───
    const snapshotBusiness = async () =>
      tx.deadlineRule.findMany({
        where: { code: { in: [...V49_RULE_CODES] } },
        select: {
          code: true,
          name: true,
          description: true,
          triggerLabel: true,
          periodValue: true,
          periodUnit: true,
          category: true,
          legalBasis: true,
          legalBasisUrl: true,
          verifiedAt: true,
          applicableProcedures: true,
          applicableCategories: true,
          remindDays: true,
          enabled: true,
          isBuiltIn: true,
          sortOrder: true
        },
        orderBy: { code: "asc" }
      });
    const beforeBusiness = await snapshotBusiness();
    await backfillV49TriggerMappings(tx as never);
    await seedV50DeadlineRules(tx as never);
    const afterBusiness = await snapshotBusiness();
    ok(beforeBusiness.length === 16, `v49 规则 ${beforeBusiness.length} 条`);
    ok(
      JSON.stringify(beforeBusiness) === JSON.stringify(afterBusiness),
      "v49 定向补标与 v50 落库后，v49 的 16 条原有业务字段、verifiedAt、enabled 零改动"
    );
    const v49Rows = await tx.deadlineRule.findMany({
      where: { code: { in: [...V49_RULE_CODES] } },
      select: { id: true, code: true, triggerKey: true, roll: true },
      orderBy: { code: "asc" }
    });
    const expectedMapped = new Map(v49RuleSeeds.map((r) => [r.code, { triggerKey: r.triggerKey, roll: r.roll }]));
    ok(
      v49Rows.every((r) => {
        const exp = expectedMapped.get(r.code);
        return exp && r.triggerKey === exp.triggerKey && r.roll === exp.roll;
      }) &&
        v49Rows.filter((r) => r.triggerKey !== null).length === 9 &&
        v49Rows.filter((r) => r.triggerKey === null).length === 7,
      "v49 规则 9 条补齐自动触发起算键与 roll=YES，7 条非送达起算/个案指定规则保持 triggerKey=null"
    );
    const v50 = await tx.deadlineRule.findMany({ where: { code: { in: deadlineRuleSeedsV50.map((r) => r.code) } }, select: { id: true, code: true, triggerKey: true, roll: true, verifiedAt: true, enabled: true } });
    ok(v50.length === 12, "v50 规则 12 条");
    ok(v50.every((r) => r.triggerKey && r.roll && r.enabled && r.verifiedAt), "v50 规则均有起算键、顺延策略、已启用、已核验");
    const ruleId = (code: string) => {
      const r = v50.find((x) => x.code === code) ?? v49Rows.find((x) => x.code === code);
      assert.ok(r, `缺规则 ${code}`);
      return r.id;
    };

    // ─── 合成资料：律师、案件、程序 ───
    const lawyer = await tx.user.create({ data: { name: "第4步验证律师", email: `step4-lawyer-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER" } });
    const matter = await tx.matter.create({ data: { title: "第4步验证案件", internalCode: `S4-${tag}`, ownerId: lawyer.id, category: "CRIMINAL" } });
    const procedure = await tx.matterProcedure.create({ data: { matterId: matter.id, type: "FIRST_INSTANCE", leadLawyerId: lawyer.id, status: "IN_PROGRESS", order: 1 } });
    const civil = await tx.matter.create({ data: { title: "第4步验证民事案件", internalCode: `S4C-${tag}`, ownerId: lawyer.id, category: "CIVIL_COMMERCIAL" } });
    const civilProcedure = await tx.matterProcedure.create({ data: { matterId: civil.id, type: "FIRST_INSTANCE", leadLawyerId: lawyer.id, status: "IN_PROGRESS", order: 1 } });
    const arbProcedure = await tx.matterProcedure.create({ data: { matterId: civil.id, type: "COMMERCIAL_ARBITRATION", leadLawyerId: lawyer.id, status: "IN_PROGRESS", order: 2 } });
    const legacyDeadlines = await tx.deadline.count({ where: { originId: null } });
    const actor = { id: lawyer.id };

    // ─── A. 25P02：事务内 create 撞唯一约束后整笔事务被毒化 ───
    await tx.$executeRawUnsafe("SAVEPOINT poison");
    await tx.serviceEvent.create({ data: { procedureId: procedure.id, kind: "INSTITUTION_SERVICE", sourceKey: `poison-${tag}`, meta: meta() as never, actorId: lawyer.id } });
    let duplicate: unknown;
    try {
      await tx.serviceEvent.create({ data: { procedureId: procedure.id, kind: "INSTITUTION_SERVICE", sourceKey: `poison-${tag}`, meta: meta() as never, actorId: lawyer.id } });
    } catch (e) {
      duplicate = e;
    }
    ok(duplicate && (duplicate as { code?: string }).code === "P2002", "重复 src 的 create 抛 P2002");
    let poisoned: unknown;
    try {
      await tx.$queryRaw`SELECT 1`;
    } catch (e) {
      poisoned = e;
    }
    ok(poisoned && String((poisoned as Error).message).includes("25P02"), "撞约束后同一事务的后续语句全部失败（25P02）——create 不可用于防重登记");
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT poison");
    ok((await tx.serviceEvent.count({ where: { sourceKey: `poison-${tag}` } })) === 0, "savepoint 回滚后事务恢复可用");

    // ─── B/C. 登记与落账：createMany + skipDuplicates；草稿一律 PENDING ───
    const input = {
      procedureId: procedure.id,
      kind: "INSTITUTION_SERVICE" as const,
      servedDate: "2026-03-02",
      meta: meta(),
      ruleIds: [ruleId("CRIMINAL_APPEAL_JUDGMENT")]
    };
    const first = await registerServiceEventTx(tx, actor, input, parse);
    ok(!first.duplicated && first.drafts.length === 1, "首次登记生成 1 条草稿");
    ok(first.drafts[0].dueKey === "2026-03-12" && first.drafts[0].rawDueKey === "2026-03-12", "接到判决书之日 2026-03-02 + 10 日 = 2026-03-12（不重复加一天）");
    const draft = await tx.deadline.findUniqueOrThrow({ where: { id: first.drafts[0].id } });
    ok(draft.confirmStatus === "PENDING" && draft.originId === first.eventId && draft.sourceRuleId === ruleId("CRIMINAL_APPEAL_JUDGMENT"), "草稿落库为 PENDING，并关联事件与规则");
    ok((draft.calc as { ruleVersion: { code: string } }).ruleVersion.code === "CRIMINAL_APPEAL_JUDGMENT", "calc 记录规则版本");

    const second = await registerServiceEventTx(tx, actor, input, parse);
    ok(second.duplicated && second.eventId === first.eventId, "同一来源键重复登记：返回既有事件，不重复生成");
    ok((await tx.deadline.count({ where: { originId: first.eventId } })) === 1, "UNIQUE(origin, sourceRuleId)：同一事件同一规则只有一行");
    ok((await tx.serviceEvent.count({ where: { sourceKey: { startsWith: `manual|${procedure.id}|` } } })) === 1, "重复登记后事务仍可用（未被毒化）");

    if (await responsibilityReady(tx)) {
      const work = await tx.$queryRaw<{ id: string; state: string; assigneeId: string }[]>`SELECT id, state::text, "assigneeId" FROM "WorkResponsibility" WHERE "deadlineId" = ${draft.id}`;
      ok(work.length === 1 && work[0].state === "OPEN" && work[0].assigneeId === lawyer.id, "责任记录由触发器建立并落到程序主办");
    }
    const reviewNotice = await tx.notification.count({ where: { refType: "DeadlineDraft", refId: draft.id, title: "待核期限草稿" } });
    ok(reviewNotice === 1, "立即催核通知 1 条（按期限 + 建议届满日幂等）");

    // ─── E. 在押 / 住所 / 月末 / 管辖继承 ───
    const custody = await registerServiceEventTx(tx, actor, {
      procedureId: procedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2026-03-05",
      meta: meta({ subject: subject({ name: "李某", custody: "YES", custodyNote: "2026-02-01 批捕" }) }),
      ruleIds: [ruleId("CRIMINAL_APPEAL_JUDGMENT")]
    }, parse);
    ok(custody.drafts[0].dueKey === "2026-03-15" && custody.drafts[0].rawDueKey === "2026-03-15", "在押：届满日 2026-03-15 为周日，不顺延");

    const foreign = await registerServiceEventTx(tx, actor, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2026-01-31",
      meta: meta({ docType: "COMPLAINT_COPY", subject: subject({ name: "境外公司", standing: "DEFENDANT", domicile: "FOREIGN" }) }),
      ruleIds: [ruleId("FOREIGN_DEFENSE_FIRST")]
    }, parse);
    ok(foreign.drafts[0].dueKey === "2026-03-02", "涉外一审答辩：2026-01-31 + 30 日 = 2026-03-02");

    const unknownDomicile = await registerServiceEventTx(tx, actor, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2026-04-01",
      meta: meta({ docType: "JUDGMENT", subject: subject({ name: "住所待核主体", standing: "DEFENDANT", domicile: "UNKNOWN" }) }),
      ruleIds: [ruleId("FOREIGN_APPEAL")]
    }, parse);
    const unknownRow = await tx.deadline.findUniqueOrThrow({ where: { id: unknownDomicile.drafts[0].id } });
    const unknownCalc = unknownRow.calc as { parallelDueAt?: string; earlyWarnDueAt?: string };
    ok(unknownCalc.parallelDueAt === "2026-04-16" && unknownCalc.earlyWarnDueAt === "2026-04-16", "住所未知：calc 记录境内并列日 2026-04-16 与较早预警日 2026-04-16");

    // 按月 / 按年期末无对应日取该月最后一日（真实 MONTHS / YEARS 规则）
    const v49SetAside = await tx.deadlineRule.findUniqueOrThrow({ where: { code: "ARBITRATION_SET_ASIDE_APPLY" } });
    const v49Enforce = await tx.deadlineRule.findUniqueOrThrow({ where: { code: "CIVIL_ENFORCEMENT_APPLY" } });
    const monthEnd = await registerServiceEventTx(tx, actor, {
      procedureId: arbProcedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2025-11-30",
      meta: meta({ docType: "AWARD", subject: subject({ name: "仲裁被申请人" }) }),
      ruleIds: [v49SetAside.id]
    }, parse);
    ok(
      monthEnd.drafts[0].rawDueKey === "2026-02-28" && monthEnd.drafts[0].dueKey === "2026-03-02",
      "按月期末取末日：2025-11-30 + 3 个月原算 2026-02-28（周六）顺延至 2026-03-02"
    );
    const leapYear = await registerServiceEventTx(tx, actor, {
      procedureId: civilProcedure.id,
      kind: "BACKFILL",
      factDate: "2024-02-29",
      meta: meta({ docType: "OTHER", subject: subject({ name: "申请执行人", standing: "PLAINTIFF" }) }),
      ruleIds: [v49Enforce.id]
    }, parse);
    ok(
      leapYear.drafts[0].rawDueKey === "2026-02-28" && leapYear.drafts[0].dueKey === "2026-03-02",
      "闰年按年期末取末日：2024-02-29 + 2 年原算 2026-02-28（周六）顺延至 2026-03-02"
    );

    const v49Defense = await tx.deadlineRule.findUniqueOrThrow({ where: { code: "CIVIL_DEFENSE_FIRST" } });
    const v49Jurisdiction = await tx.deadlineRule.findUniqueOrThrow({ where: { code: "CIVIL_JURISDICTION_OBJECTION" } });
    ok(
      v49Defense.triggerKey === "COMPLAINT_COPY_RECEIVED" && v49Jurisdiction.triggerKey === "COMPLAINT_COPY_RECEIVED",
      "一审答辩与管辖权异议均已挂接 COMPLAINT_COPY_RECEIVED 起算键"
    );
    const preview = await previewCandidatesData(tx, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      docType: "COMPLAINT_COPY",
      subject: subject({ name: "境内公司", standing: "DEFENDANT", domicile: "DOMESTIC" }),
      servedDate: "2026-04-01"
    });
    ok(
      JSON.stringify(preview.candidates.filter((c) => c.status === "AUTO").map((c) => c.code)) ===
        JSON.stringify(["CIVIL_DEFENSE_FIRST", "CIVIL_JURISDICTION_OBJECTION"]),
      "境内有住所收到起诉状副本：自动预勾选一审答辩 + 管辖权异议"
    );
    const civilJudgmentPreview = await previewCandidatesData(tx, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      docType: "JUDGMENT",
      subject: subject({ name: "住所未知当事人", domicile: "UNKNOWN" }),
      servedDate: "2026-04-01"
    });
    ok(
      JSON.stringify(civilJudgmentPreview.candidates.filter((c) => c.status === "AUTO").map((c) => c.code)) ===
        JSON.stringify(["CIVIL_APPEAL_JUDGMENT"]) &&
        civilJudgmentPreview.candidates.find((c) => c.code === "FOREIGN_APPEAL")?.status === "NEEDS_INFO" &&
        ["CIVIL_RETRIAL_APPLY", "CIVIL_ENFORCEMENT_APPLY", "PRE_LITIGATION_PRESERVATION_SUE", "CIVIL_LIMITATION_GENERAL", "CIVIL_LIMITATION_MAX"].every(
          (code) => civilJudgmentPreview.candidates.find((c) => c.code === code)?.status === "MANUAL"
        ),
      "民事判决送达（住所未知）：默认预勾选民事上诉 15 日、涉外上诉列为待核，再审/执行/诉前保全/时效绝不误触发"
    );
    const unknownOnDomestic = await registerServiceEventTx(tx, actor, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2026-04-01",
      meta: meta({ docType: "JUDGMENT", subject: subject({ name: "普通规则住所待核主体", domicile: "UNKNOWN" }) }),
      ruleIds: [ruleId("CIVIL_APPEAL_JUDGMENT")]
    }, parse);
    const unknownDomesticRow = await tx.deadline.findUniqueOrThrow({ where: { id: unknownOnDomestic.drafts[0].id } });
    const unknownDomesticCalc = unknownDomesticRow.calc as { parallelDueAt?: string; earlyWarnDueAt?: string };
    ok(
      unknownOnDomestic.drafts[0].dueKey === "2026-04-16" &&
        unknownDomesticCalc.parallelDueAt === "2026-05-01" &&
        unknownDomesticCalc.earlyWarnDueAt === "2026-04-16",
      "普通民事上诉（住所未知）：建议日取较早 15 日 2026-04-16，calc 并列涉外 30 日 2026-05-01 并按较早日预警"
    );
    const evidencePreview = await previewCandidatesData(tx, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      docType: "EVIDENCE_NOTICE",
      subject: subject({ name: "境内公司", domicile: "DOMESTIC" }),
      servedDate: "2026-04-01"
    });
    ok(
      evidencePreview.candidates.filter((c) => c.status === "AUTO").length === 0 &&
        evidencePreview.candidates.find((c) => c.code === "EVIDENCE_DEADLINE_FIRST")?.status === "MANUAL",
      "举证通知书送达：天数由法院个案指定，保持人工选用不自动预勾选"
    );
    const adminMatter = await tx.matter.create({ data: { title: "第4步验证行政案件", internalCode: `S4A-${tag}`, ownerId: lawyer.id, category: "ADMINISTRATIVE" } });
    const adminProc = await tx.matterProcedure.create({ data: { matterId: adminMatter.id, type: "FIRST_INSTANCE", leadLawyerId: lawyer.id, status: "IN_PROGRESS", order: 1 } });
    const adminPreview = await previewCandidatesData(tx, {
      procedureId: adminProc.id,
      kind: "INSTITUTION_SERVICE",
      docType: "JUDGMENT",
      subject: subject({ name: "行政原告", domicile: "DOMESTIC" }),
      servedDate: "2026-04-01"
    });
    ok(
      JSON.stringify(adminPreview.candidates.filter((c) => c.status === "AUTO").map((c) => c.code)) ===
        JSON.stringify(["ADMIN_APPEAL_JUDGMENT"]),
      "行政一审判决送达：自动预勾选行政上诉 15 日"
    );
    const arbPreview = await previewCandidatesData(tx, {
      procedureId: arbProcedure.id,
      kind: "INSTITUTION_SERVICE",
      docType: "AWARD",
      subject: subject({ name: "商事仲裁当事人" }),
      servedDate: "2026-04-01"
    });
    ok(
      JSON.stringify(arbPreview.candidates.filter((c) => c.status === "AUTO").map((c) => c.code)) ===
        JSON.stringify(["ARBITRATION_SET_ASIDE_APPLY"]),
      "商事仲裁裁决送达：自动预勾选申请撤销仲裁裁决 3 个月"
    );
    const laborMatter = await tx.matter.create({ data: { title: "第4步验证劳动仲裁案件", internalCode: `S4L-${tag}`, ownerId: lawyer.id, category: "LABOR_ARBITRATION" } });
    const laborProc = await tx.matterProcedure.create({ data: { matterId: laborMatter.id, type: "LABOR_ARBITRATION", leadLawyerId: lawyer.id, status: "IN_PROGRESS", order: 1 } });
    const laborNonFinalPreview = await previewCandidatesData(tx, {
      procedureId: laborProc.id,
      kind: "INSTITUTION_SERVICE",
      docType: "AWARD",
      subject: subject({ name: "用人单位", role: "EMPLOYER", awardType: "OTHER" }),
      servedDate: "2026-04-01"
    });
    ok(
      JSON.stringify(laborNonFinalPreview.candidates.filter((c) => c.status === "AUTO").map((c) => c.code)) ===
        JSON.stringify(["LABOR_ARBITRATION_SUE"]) &&
        laborNonFinalPreview.candidates.find((c) => c.code === "LABOR_ARBITRATION_SET_ASIDE_EMPLOYER")?.selectable === false,
      "劳动仲裁非终局裁决送达：按第 50 条预勾选 15 日起诉并与一裁终局规则互斥"
    );
    const inherited = await registerServiceEventTx(tx, actor, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2026-04-01",
      meta: meta({ docType: "COMPLAINT_COPY", subject: subject({ name: "境内公司", standing: "DEFENDANT", domicile: "DOMESTIC" }) }),
      ruleIds: [v49Defense.id, v49Jurisdiction.id]
    }, parse);
    const defense = inherited.drafts.find((d) => d.ruleId === v49Defense.id);
    const jurisdiction = inherited.drafts.find((d) => d.ruleId === v49Jurisdiction.id);
    ok(defense?.dueKey === "2026-04-16" && jurisdiction?.dueKey === defense.dueKey && jurisdiction.rawDueKey === "2026-04-16", "管辖异议沿用一审答辩到期日，不独算 15 日");
    await rejects(
      () => registerServiceEventTx(tx, actor, {
        procedureId: civilProcedure.id,
        kind: "INSTITUTION_SERVICE",
        servedDate: "2026-04-01",
        meta: meta({ docType: "COMPLAINT_COPY", subject: subject({ name: "另一公司", standing: "DEFENDANT", domicile: "DOMESTIC" }) }),
        ruleIds: [v49Jurisdiction.id]
      }, parse),
      "须与一审答辩同步生成",
      "管辖异议不能单独生成"
    );

    // ─── F. 更正：重复来源键预检不毒化事务；待核草稿重算；已确认期限仅提示复核 ───
    await rejects(
      () => correctServiceEventTx(tx, actor, {
        id: first.eventId,
        reason: "测试撞既有同人同日事件",
        servedDate: "2026-03-05",
        meta: meta({ subject: subject({ name: "李某", custody: "YES" }) })
      }, parse),
      "更正后与既有送达事件重复",
      "更正撞既有事件时预检拒绝且不毒化事务"
    );
    const corrected = await correctServiceEventTx(tx, actor, { id: first.eventId, reason: "回执载明送达日为 3 月 5 日", servedDate: "2026-03-05" }, parse);
    ok(corrected.version === 2 && corrected.updatedDraftIds.includes(draft.id), "更正后版本 +1，待核草稿重算");
    const recomputed = await tx.deadline.findUniqueOrThrow({ where: { id: draft.id } });
    ok(recomputed.dueAt.toISOString().startsWith("2026-03-15T16:00") || recomputed.dueAt.toISOString().startsWith("2026-03-16T16:00"), `待核草稿到期日已按新事实更新（${recomputed.dueAt.toISOString()}）`);
    ok((recomputed.calc as { originalDueAt: string }).originalDueAt === "2026-03-15", "calc 保留原算日 2026-03-15");

    await tx.deadline.update({ where: { id: draft.id }, data: { confirmStatus: "CONFIRMED" } });
    const beforeConfirm = await tx.deadline.findUniqueOrThrow({ where: { id: draft.id } });
    const recheck = await correctServiceEventTx(tx, actor, { id: first.eventId, reason: "再次核对：送达日为 3 月 9 日", servedDate: "2026-03-09" }, parse);
    const afterConfirm = await tx.deadline.findUniqueOrThrow({ where: { id: draft.id } });
    ok(recheck.recheckIds.includes(draft.id) && recheck.updatedDraftIds.length === 0, "已确认期限：仅标记待复核");
    ok(afterConfirm.dueAt.getTime() === beforeConfirm.dueAt.getTime(), "已确认期限的 dueAt 未被静默覆盖");
    ok((afterConfirm.calc as { recheck: { suggestedDueAt: string } }).recheck.suggestedDueAt === "2026-03-19", "待复核记录建议届满日 2026-03-19");

    // ─── G. 忽略（执行 CANCEL）与作废 ───
    await rejects(() => voidServiceEventTx(tx, actor, { id: first.eventId, reason: "登记错误" }, parse), "未处置的期限", "尚有未办结期限时不能作废事件");
    if (await responsibilityReady(tx)) {
      const [work] = await tx.$queryRaw<{ id: string; revision: number }[]>`SELECT id, revision FROM "WorkResponsibility" WHERE "deadlineId" = ${draft.id}`;
      await changeWorkTx(tx, lawyer.id, { id: work.id, revision: work.revision, action: "CANCEL", reason: "忽略期限草稿：验证脚本" });
      const [cancelled] = await tx.$queryRaw<{ state: string }[]>`SELECT state::text FROM "WorkResponsibility" WHERE id = ${work.id}`;
      ok(cancelled.state === "CANCELLED", "忽略执行 CANCEL：责任记录作废");
    } else {
      await tx.deadline.update({ where: { id: draft.id }, data: { completed: true, completedAt: new Date() } });
    }
    const disposed = await tx.deadline.findUniqueOrThrow({ where: { id: draft.id } });
    ok(disposed.completed, "被忽略的草稿标记为已处置（记录保留）");
    const voided = await voidServiceEventTx(tx, actor, { id: first.eventId, reason: "登记错误" }, parse);
    const eventRow = await tx.serviceEvent.findUniqueOrThrow({ where: { id: voided.eventId } });
    ok(parse(eventRow.meta)?.voided?.reason === "登记错误", "作废后记录保留并标注理由");

    // ─── 读取与既有数据 ───
    const list = await listServiceEventsData(tx, procedure.id, parse);
    ok(list.length === 2 && list.every((e) => e.deadlines.length >= 1), "程序下事件及其期限可读");
    ok((await tx.deadline.count({ where: { originId: null } })) === legacyDeadlines, "既有 Deadline（origin 为 NULL）行数不变");

    // ─── H. 阶段二：快递（取轨迹不取刷新时间、退签、同件多期限）+ 短信与跨源重复提示 ───
    const expReturned = await tx.expressTracking.create({
      data: {
        matterId: civil.id,
        trackingNo: `RET-${tag}`,
        direction: "INBOUND",
        purpose: "法院寄送判决书",
        recipient: "境外公司",
        lastState: "退签",
        tracesJson: [{ time: "2026-05-02 10:00:00", desc: "收件人拒收退回" }],
        createdById: lawyer.id
      }
    });
    await rejects(
      () => registerExpressServiceEventTx(tx, actor, {
        expressId: expReturned.id,
        procedureId: civilProcedure.id,
        docType: "JUDGMENT",
        subject: subject({ name: "境外公司", domicile: "FOREIGN" }),
        ruleIds: [ruleId("FOREIGN_APPEAL")]
      }),
      "退签/退回",
      "退签快递拒绝按签收生成期限"
    );

    const expInbound = await tx.expressTracking.create({
      data: {
        matterId: civil.id,
        trackingNo: `EMS-${tag}`,
        direction: "INBOUND",
        purpose: "法院专递：起诉状副本及判决书",
        recipient: "双期限公司",
        lastState: "已签收",
        lastUpdateAt: new Date("2026-05-29T10:00:00+08:00"),
        tracesJson: [{ time: "2026-05-06 14:20:00", desc: "已签收，签收人：收发章" }],
        createdById: lawyer.id
      }
    });
    const expMulti = await registerExpressServiceEventTx(tx, actor, {
      expressId: expInbound.id,
      procedureId: civilProcedure.id,
      docType: "COMPLAINT_COPY",
      subject: subject({ name: "双期限公司", standing: "DEFENDANT", domicile: "FOREIGN" }),
      ruleIds: [ruleId("FOREIGN_DEFENSE_FIRST"), v49Jurisdiction.id]
    });
    ok(
      expMulti.triggerDateKey === "2026-05-06" && expMulti.drafts.length === 2 && expMulti.drafts.every((d) => d.confirmStatus === "PENDING"),
      "快递同件多期限：取轨迹时间 2026-05-06（非刷新日 05-29）并同事务生成 2 条 PENDING 草稿"
    );

    const smsRow = await tx.smsMessage.create({
      data: {
        rawText: `【法院】送达起诉状副本 ${tag}`,
        rawTextHash: `hash-${tag}`,
        receivedById: lawyer.id,
        smsType: "SERVICE_NOTICE",
        matchedMatterId: civil.id,
        matchedBy: "MANUAL",
        parsedJson: { caseNumbers: [], summary: "电子送达起诉状副本" }
      }
    });
    const smsCross = await registerSmsServiceEventCore(tx, {
      smsId: smsRow.id,
      actor: { id: lawyer.id, role: "LAWYER" },
      procedureId: civilProcedure.id,
      docType: "COMPLAINT_COPY",
      subject: subject({ name: "双期限公司", standing: "DEFENDANT", domicile: "FOREIGN" }),
      servedDate: "2026-05-06",
      ruleIds: []
    });
    ok(
      smsCross.mergeCandidates.some((m) => m.id === expMulti.eventId && m.sourceType === "EXPRESS"),
      "跨源同文同人：短信登记命中既有快递事件并提示合并，不自动合并"
    );

    const exSource={actor:{...actor,role:"LAWYER"},procedureId:civilProcedure.id,docType:"COMPLAINT_COPY" as const,
      subject:subject({name:"双期限公司",standing:"DEFENDANT",domicile:"FOREIGN"}),servedDate:"2026-05-06",ruleIds:[ruleId("FOREIGN_DEFENSE_FIRST")]};
    const msgExtra=await tx.smsMessage.create({data:{rawText:"同次送达多来源",rawTextHash:randomUUID(),receivedById:lawyer.id,smsType:"SERVICE_NOTICE",matchedMatterId:civil.id,matchedBy:"MANUAL",parsedJson:{}}});
    const crossInput={...exSource,smsId:msgExtra.id};
    const countBefore=await tx.serviceEvent.count();
    const conflict=await registerSmsServiceEventCore(tx,crossInput);
    ok(conflict.needsResolution && !conflict.drafts.length && await tx.serviceEvent.count()===countBefore,"跨来源决策前无事件和草稿写入");
    const attached=await registerSmsServiceEventCore(tx,{...crossInput,resolution:expMulti.eventId});
    ok(!attached.drafts.length && !!attached.eventId,"追加凭证不重复生成期限");
    const extraFact={...exSource,smsId:smsRow.id,subject:subject({name:"补规则测试",domicile:"FOREIGN"})};
    const clue=await registerSmsServiceEventCore(tx,{...extraFact,ruleIds:[]});
    const originalEvent=await tx.serviceEvent.findUniqueOrThrow({where:{id:clue.eventId}});
    const supplement={procedureId:civilProcedure.id,meta:parse(originalEvent.meta)!,kind:"INSTITUTION_SERVICE" as const,
      servedDate:extraFact.servedDate,sourceKey:originalEvent.sourceKey,ruleIds:extraFact.ruleIds,supplement:{id:clue.eventId,version:1}};
    const added=await registerServiceEventTx(tx,actor,supplement,parse);
    const repeated=await registerServiceEventTx(tx,actor,supplement,parse);
    ok(added.drafts.length===1&&repeated.duplicated&&await tx.deadline.count({where:{originId:clue.eventId}})===1,"线索登记后补选规则且防重复");
    const inheritedExtra=await registerServiceEventTx(tx,actor,{...supplement,ruleIds:[v49Jurisdiction.id]},parse);
    ok(inheritedExtra.drafts.length===1 && inheritedExtra.drafts[0].dueKey===added.drafts[0].dueKey,"补选依赖原有规则时沿用同一事件的有效期限");
    const flipped = await flagExpressReturnedEventsTx(tx, actor, {
      matterId: civil.id,
      expressId: expInbound.id,
      trackingNo: expInbound.trackingNo,
      state: "退签",
      tracesSnapshot: [{ time: "2026-05-08 09:00:00", desc: "派件异常更正为退签" }]
    }, parseEventMetaOrNull);
    ok(
      flipped.flaggedEventIds.includes(expMulti.eventId) && flipped.flaggedDeadlineIds.length === 2,
      "快递刷新变退签：关联事件与 2 条未办结期限同步标记待复核"
    );

    // ─── I. 阶段三：取消重开停发、两层可见性与撤权、勾选配套待办与分岗关闭 ───
    const targetDraftId = expMulti.drafts[0].id;
    if (await responsibilityReady(tx)) {
      const [w0] = await tx.$queryRaw<{ id: string; revision: number }[]>`SELECT id, revision FROM "WorkResponsibility" WHERE "deadlineId" = ${targetDraftId}`;
      await changeWorkTx(tx, lawyer.id, { id: w0.id, revision: w0.revision, action: "CANCEL", reason: "测试取消停发" });
      const afterCancel = await tx.deadline.findUniqueOrThrow({ where: { id: targetDraftId } });
      ok(afterCancel.completed, "阶段三取消（CANCEL）：期限标记完成并停发提醒");
      const [w1] = await tx.$queryRaw<{ id: string; revision: number }[]>`SELECT id, revision FROM "WorkResponsibility" WHERE id = ${w0.id}`;
      await changeWorkTx(tx, lawyer.id, { id: w1.id, revision: w1.revision, action: "REOPEN", reason: "测试重开恢复" });
      const afterReopen = await tx.deadline.findUniqueOrThrow({ where: { id: targetDraftId } });
      ok(!afterReopen.completed, "阶段三重开（REOPEN）：期限恢复未完成并可重新登记提醒");
    } else {
      await retireScheduleReminders(tx, "Deadline", targetDraftId, new Date(), "CANCELLED");
      ok(true, "阶段三停发台账作废完成");
    }

    // 单案只读授权 → 可读；撤权或受限后即时失去资格
    const outsider = await tx.user.create({
      data: { name: "跨组律师", email: `step4-outsider-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER" }
    });
    ok(!(await canReceiveScheduleReminder(tx, civil.id, outsider)), "非经办跨组律师默认无详情及日程接收权");
    const grant = await tx.matterReadGrant.create({
      data: { matterId: civil.id, userId: outsider.id, grantedBy: lawyer.id, reason: "阶段三联调查阅" }
    });
    ok(await canReceiveScheduleReminder(tx, civil.id, outsider), "授予单案只读权限后具备详情与提醒接收资格");
    await tx.matter.update({ where: { id: civil.id }, data: { teamAccessRestricted: true } });
    ok(!(await canReceiveScheduleReminder(tx, civil.id, outsider)), "受限案件仅本人经办可见，单案授权不能突破");
    await tx.matter.update({ where: { id: civil.id }, data: { teamAccessRestricted: false } });
    await tx.matterReadGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });
    ok(!(await canReceiveScheduleReminder(tx, civil.id, outsider)), "撤销单案只读权限后即时失效");

    // 勾选配套待办（不自动审批记账）与分岗核验关闭
    const financeUser = await tx.user.create({
      data: { name: "阶段三财务", email: `step4-fin-${tag}@example.invalid`, passwordHash: "INVALID", role: "FINANCE" }
    });
    const appealEvent = await registerServiceEventTx(tx, actor, {
      procedureId: civilProcedure.id,
      kind: "INSTITUTION_SERVICE",
      servedDate: "2026-06-01",
      meta: meta({ docType: "JUDGMENT", subject: subject({ name: "上诉境外方", domicile: "FOREIGN" }) }),
      ruleIds: [ruleId("FOREIGN_APPEAL")]
    }, parse);
    const feeCountBefore = await tx.feeEntry.count({ where: { matterId: civil.id } });
    const sealCountBefore = await tx.sealRequest.count({ where: { matterId: civil.id } });
    const companion = await createCompanionTasksTx(tx, { id: lawyer.id, role: "LAWYER" }, {
      sourceType: "DEADLINE",
      sourceId: appealEvent.drafts[0].id,
      itemCodes: ["APPEAL_FEE", "APPEAL_RECEIPT"]
    });
    ok(companion.createdIds.length === 2, "勾选生成 2 项上诉配套待办");
    ok(
      (await tx.feeEntry.count({ where: { matterId: civil.id } })) === feeCountBefore &&
        (await tx.sealRequest.count({ where: { matterId: civil.id } })) === sealCountBefore,
      "生成配套待办不自动创建用章审批单、不自动记账"
    );
    await rejects(
      () => closeCompanionTaskTx(tx, { id: lawyer.id, role: "LAWYER" }, { taskId: companion.createdIds[0], paymentRef: "PAY-01" }),
      "财务人员",
      "经办律师不能越岗关闭财务核付款配套待办"
    );
    await closeCompanionTaskTx(tx, { id: financeUser.id, role: "FINANCE" }, {
      taskId: companion.createdIds[0],
      paymentRef: "COURT-PAY-20260602",
      note: "已核对客户向法院直缴回单"
    });
    await closeCompanionTaskTx(tx, { id: lawyer.id, role: "LAWYER" }, {
      taskId: companion.createdIds[1],
      receiptRef: "COURT-RECPT-20260603"
    });
    const closedCount = await tx.task.count({ where: { id: { in: companion.createdIds }, completed: true } });
    ok(closedCount === 2, "财务核付款、经办核回执后各自关闭配套待办");
    // 节点与凭证必须在同一程序。以下反例曾通过仅核对案件号的校验。
    {
      const {registerExpenseTx}=await import("../src/server/finance/ledger-registration");
      const {submitCorrectionTx,decideCorrectionTx}=await import("../src/server/finance/ledger-corrections");
      const {syncCompanionDates}=await import("../src/server/tasks/companion-dates");
      const handler={id:lawyer.id,role:"LAWYER"};
      const cashier={id:financeUser.id,role:"FINANCE"};
      const at=new Date("2026-06-04T08:00:00Z");
      const make=async(title:string)=>{
        const deadline=await tx.deadline.create({data:{procedureId:civilProcedure.id,category:"APPEAL",title,dueAt:at,confirmStatus:"CONFIRMED"}});
        const result=await createCompanionTasksTx(tx,handler,{sourceType:"DEADLINE",sourceId:deadline.id,itemCodes:["APPEAL_SEAL","APPEAL_FEE","APPEAL_RECEIPT"]});
        return {deadline,seal:result.createdIds[0],fee:result.createdIds[1],receipt:result.createdIds[2]};
      };
      const a=await make("上诉甲"),b=await make("上诉乙");
      const file=async(name:string)=>tx.document.create({data:{name,category:"CONTRACT",matterId:civil.id,procedureId:arbProcedure.id,path:"sample-"+randomUUID(),uploadedById:lawyer.id,tags:[]}});
      const draft=await file("另一程序委托合同草稿");
      const stamped=await tx.sealRequest.create({data:{matterId:civil.id,code:"TEST-"+tag,sealType:"CONTRACT_SEAL",purpose:"合同签章",documentTitle:"代理合同",draftDocId:draft.id,stampedDocId:(await file("合同盖章件")).id,status:"STAMPED",stampedById:lawyer.id,stampedAt:at,requestedById:lawyer.id}});
      await rejects(()=>closeCompanionTaskTx(tx,handler,{taskId:a.seal,sealRequestId:stamped.id}),"用章用途","其他程序合同用章不能核销上诉用章");
      await rejects(()=>closeCompanionTaskTx(tx,handler,{taskId:a.receipt,documentId:draft.id}),"回执所属程序","合同草稿不能核销回执");
      const submit=(procedureId:string)=>registerServiceEventTx(tx,actor,{procedureId,kind:"OUR_SUBMISSION",submittedAt:at,
        meta:meta({docType:"OTHER",source:{type:"MANUAL",receiptRef:randomUUID()}}),ruleIds:[]},parse);
      const wrong=await submit(arbProcedure.id);
      await rejects(()=>closeCompanionTaskTx(tx,handler,{taskId:a.receipt,serviceEventId:wrong.eventId}),"本程序","另一程序提交事件不能核销回执");
      const right=await submit(civilProcedure.id);
      await closeCompanionTaskTx(tx,handler,{taskId:a.receipt,serviceEventId:right.eventId});
      await voidServiceEventTx(tx,actor,{id:right.eventId,reason:"核验后作废"},parse);
      ok(!((await tx.task.findUniqueOrThrow({where:{id:a.receipt}})).completed)&&await tx.companionEvidenceLink.count({where:{taskId:a.receipt,state:"REVIEW"}})>0,"作废后回执恢复待办，原核验可追溯");
      const expense=(note:string)=>registerExpenseTx(tx,lawyer.id,{matterId:civil.id,amount:"800",moneyKind:"OTHER",occurredAt:at,note});
      const unrelated=await expense("交通费");
      await rejects(()=>closeCompanionTaskTx(tx,cashier,{taskId:a.fee,feeEntryId:unrelated.id}),"用途","交通费不作上诉缴费凭证");
      const cost=await expense("上诉缴费");
      await closeCompanionTaskTx(tx,cashier,{taskId:a.fee,feeEntryId:cost.id});
      const work=await tx.workResponsibility.findUniqueOrThrow({where:{taskId:a.fee}});
      ok(work.state==="DONE"&&!await tx.notification.count({where:{refId:work.id,read:false,title:"新事项待承接"}}),"跨岗位核验消除待承接提示");
      await rejects(()=>closeCompanionTaskTx(tx,cashier,{taskId:b.fee,feeEntryId:cost.id}),"共用","重复使用凭证需确认");
      await closeCompanionTaskTx(tx,cashier,{taskId:b.fee,feeEntryId:cost.id,reuseConfirmed:true,note:"同一凭证分项对应两次缴费"});
      const undo=await submitCorrectionTx(tx,lawyer.id,{targetId:cost.id,targetKind:"EXPENSE",revision:0,type:"REVERSAL",amount:"800",occurredAt:at,reason:"重复登记",voucherReference:"冲销核对单"});
      await decideCorrectionTx(tx,financeUser.id,{id:undo.id,revision:0,decision:"CONFIRMED"});
      ok(await tx.task.count({where:{id:{in:[a.fee,b.fee]},completed:false}})===2,"付款冲销后两个关联手续都须复核");
      await rejects(()=>closeCompanionTaskTx(tx,cashier,{taskId:b.fee,feeEntryId:cost.id}),"已冲销","已冲销支出不可复用");
      const pc=await tx.preservationCase.create({data:{matterId:civil.id,type:"LITIGATION",ownerId:lawyer.id,targets:{create:{name:"测试对象",properties:{create:{propertyType:"BANK_DEPOSIT",startDate:new Date("2025-06-04"),duration:12,expiryDate:at}}}}},include:{targets:{include:{properties:true}}}});
      const prop=pc.targets[0].properties[0];
      const renew=()=>createCompanionTasksTx(tx,handler,{sourceType:"PRESERVATION_PROPERTY",sourceId:prop.id,itemCodes:["RENEWAL_RECEIPT"]});
      const first=(await renew()).createdIds[0],next=new Date("2027-06-04T08:00:00Z");
      await tx.preservationProperty.update({where:{id:prop.id},data:{expiryDate:next,status:"RENEWED"}});
      await syncCompanionDates(tx,lawyer.id,civil.id,"PRESERVATION_PROPERTY",prop.id,at,next);
      const second=await renew();
      ok((await tx.task.findUniqueOrThrow({where:{id:first}})).dueAt?.getTime()===+at&&second.createdIds.length===1&&+second.dueAt===+next,"续封换轮后旧事项不跨期，新一轮可独立安排");
    }


    // 来件 A 批：只使用本事务合成数据，检查实际数据库缺省值、跨程序和同日义务。
    const { applySuggestionCore,parseDateTime } = await import("../src/server/sms/confirm-core");
    const incoming=await tx.smsMessage.create({data:{rawText:"合成开庭与期限",rawTextHash:randomUUID(),receivedById:lawyer.id,
      smsType:"HEARING_NOTICE",matchedMatterId:civil.id,matchedBy:"MANUAL",parsedJson:{}}});
    const adopt=async(kind:"HEARING"|"DEADLINE",payload:Record<string,string>,procedureId=civilProcedure.id)=>{
      const suggestion=await tx.smsSuggestion.create({data:{smsId:incoming.id,kind,payload,createdById:lawyer.id}});
      const effect=await applySuggestionCore(tx,{...suggestion,sms:incoming},{actor:{...actor,role:"LAWYER"},procedureId});
      const targetId=effect?.deadlineId??effect?.hearingId;
      assert.ok(targetId);
      await tx.smsSuggestion.update({where:{id:suggestion.id},data:{targetType:kind==="HEARING"?"Hearing":"Deadline",targetId,status:"ACCEPTED"}});
      return targetId;
    };
    const hearing={title:"合成开庭",dateText:"2027-01-11"};
    await rejects(()=>adopt("HEARING",hearing),"时刻待核","未载明开庭时刻不生成默认九点");
    assert.throws(()=>parseDateTime("2027-02-29","13:22"));
    const h1=await adopt("HEARING",{...hearing,timeText:"09:00"});
    const h2=await adopt("HEARING",{...hearing,timeText:"09:00"},arbProcedure.id);
    ok(h1!==h2,"两程序同名同刻仍是两场开庭");
    ok(await adopt("HEARING",{...hearing,timeText:"09:00"})===h1,"同一程序同一建议重复提交复用原场次");
    const d1=await adopt("DEADLINE",{title:"提交原件",dateText:"2027-01-12",timeText:"11:30"});
    const d2=await adopt("DEADLINE",{title:"缴费",dateText:"2027-01-12",timeText:"11:30"});
    const dl=await tx.deadline.findUniqueOrThrow({where:{id:d1}});
    ok(d1!==d2&&dl.confirmStatus==="PENDING"&&+dl.dueAt===+new Date("2027-01-12T11:30:00+08:00"),"不同义务分别生成、保留明确时刻且待核");
    ok(!!await tx.notification.count({where:{refType:"DeadlineDraft",refId:d1}}),"建议期限有独立催核");
    const oldH=await tx.hearing.findUniqueOrThrow({where:{id:h1},include:{responsibility:true}});
    const {updateExistingHearing}=await import("../src/server/sms/hearing-review");
    const move={review:{hearingId:h1,mode:"MOVE" as const,revision:oldH.responsibility!.revision,
       expectedAt:oldH.updatedAt.toISOString(),dateText:"2027-01-18",timeText:"14:00",title:"改期",room:"新地点",reason:"核对新通知"},
       procedureId:civilProcedure.id,userId:lawyer.id,matterId:civil.id,smsId:incoming.id};
    await updateExistingHearing(tx,move);
    const moved=await tx.hearing.findUniqueOrThrow({where:{id:h1},include:{responsibility:true}});
    ok(+moved.startsAt===+new Date("2027-01-18T14:00:00+08:00")&&moved.room==="新地点","同一场次改期并更新地点");
    await rejects(()=>updateExistingHearing(tx,move),"原场次","旧版改期确认不覆盖新安排");
    await updateExistingHearing(tx,{...move,review:{...move.review,mode:"CANCEL",revision:moved.responsibility!.revision,expectedAt:moved.updatedAt.toISOString()}});
    ok((await tx.workResponsibility.findFirstOrThrow({where:{hearingId:h1}})).state==="CANCELLED","取消开庭保留原场次，责任已关闭");
    throw rollback;
  }, { timeout: 120_000 });
} catch (e) {
  if (e !== rollback) throw e;
}

console.log(`\nPASS：${assertions} 项断言通过（事务已回滚，${dbName} 无残留）`);
await prisma.$disconnect();
