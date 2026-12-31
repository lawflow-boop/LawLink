/**
 * 2026-12-24 审计修复·真库验证（lawlink_e2e，合成资料，事务回滚，禁用外发与定时作业，不触碰主库）。
 *
 * lawlink_e2e 没有 ConflictWaiver 表：本脚本在回滚事务内按迁移 SQL（0001 建表 + 0002 kind/hitId）临时建表
 * （Postgres DDL 事务化，回滚即消失），不改动任何库的持久结构。
 *
 * 验证项：
 *   A. 承接收案带入豁免——案件动态复核的检索记录无豁免时承接门禁锁死（修复前），带入后放行（修复后）。
 *   B. 豁免有效性实时复核——书面附件软删除、复核人停用即失效；readWaiverViews 与 waiverGate 同口径。
 *   C. 所内案源提示排除本收案自身。
 *   D. 事项建议逐条指定程序——两条事项分属不同程序；重复事项复用先于程序解析。
 *   E. 复核资格与取消自签——超级管理员默认具备、按人指定即时生效、承办人不能自签（超级管理员可自签并留痕）。
 *   F. 非同一主体认定——仅名称命中可认定覆盖；证件一致的命中不能被认定覆盖。
 *   G. 回溯窗口——结案或归档满一年的案件命中降为提示级，门禁不再拦。
 *   H. 认定带入——收案检索的「非同一主体」认定按命中身份映射到案件复核的新命中。
 */
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ─── 环境隔离（须在 prisma 首次 import 前设定） ───
const envText = readFileSync(join(import.meta.dirname, "../.env"), "utf8");
const mainUrl = /DATABASE_URL="([^"]+)"/.exec(envText)?.[1];
assert.ok(mainUrl, "无法读取 .env DATABASE_URL");
process.env.DATABASE_URL = mainUrl.replace(/\/lawlink\?/, "/lawlink_e2e?");
process.env.APP_STORAGE_DIR = mkdtempSync(join(tmpdir(), "lawlink-e2e-storage-"));
process.env.STORAGE_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.DISABLE_CRON = "1";

const { prisma } = await import("../src/lib/prisma");
const { runConflictCheck } = await import("../src/server/conflicts/algorithm");
const { recordMatterReviewTx, assertMatterReviewCurrent, readMatterReview } = await import("../src/server/conflicts/matter-review");
const { assertHighRiskWaiverTx, recordConflictWaiverTx, recordNotSameSubjectTx, readWaiverGate, readWaiverViews } = await import("../src/server/conflicts/waiver-core");
const { assertConflictReviewer, assertMaySignTarget, isConflictReviewer, readSignBlock } = await import("../src/server/conflicts/waiver-authority");
const { applySuggestionCore } = await import("../src/server/sms/confirm-core");

// 两份迁移都在回滚事务内执行：建表（0001）+ kind/hitId 列与索引（0002）
const WAIVER_DDL = ["20261224000001_conflict_waiver", "20261224000002_conflict_waiver_kind_hit"]
  .map((dir) => readFileSync(join(import.meta.dirname, `../prisma/migrations/${dir}/migration.sql`), "utf8"))
  .join(";\n");
const rollback = new Error("ROLLBACK");
let assertions = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions++; console.log(`  ✓ ${msg}`); };
const rejects = async (fn: () => Promise<unknown>, needle: string, msg: string) => {
  try { await fn(); } catch (e) { assert.ok(e instanceof Error && e.message.includes(needle), `${msg}（实际错误：${e instanceof Error ? e.message : String(e)}）`); assertions++; console.log(`  ✓ ${msg}`); return; }
  assert.fail(`${msg}：预期被拒绝，实际放行`);
};

const tag = randomUUID().slice(0, 8);
try {
  await prisma.$transaction(async (tx) => {
    // 迁移 SQL 含多条语句，prepared statement 一次只能执行一条：逐条执行
    for (const statement of WAIVER_DDL.split(";").map((x) => x.replace(/--[^\n]*/g, "").trim()).filter(Boolean)) {
      await tx.$executeRawUnsafe(statement);
    }

    // 复核人＝系统超级管理员（非承办人）；承办律师＝本案收案主办、案件主办
    const partner = await tx.user.create({ data: { name: "回归测试管理员", email: `waiver-partner-${tag}@example.invalid`, passwordHash: "INVALID", role: "PRINCIPAL_LAWYER", systemRole: "SUPER_ADMIN" } });
    const lawyer = await tx.user.create({ data: { name: "回归测试律师", email: `waiver-lawyer-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER" } });
    const reviewer = await tx.user.create({ data: { name: "回归测试指定复核人", email: `waiver-reviewer-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER" } });

    // 历史案件：乙公司曾为本所委托方 → 本案对方乙公司构成 BLOCKING
    const history = await tx.matter.create({ data: { title: "历史案件", internalCode: `WH-${tag}`, ownerId: lawyer.id } });
    await tx.party.create({ data: { name: "乙公司", role: "CLIENT_PARTY", matterId: history.id } });

    const client = await tx.client.create({ data: { name: "甲公司", type: "COMPANY" } });
    const intake = await tx.intake.create({ data: { title: "甲公司与乙公司合同纠纷", createdById: lawyer.id, ownerUserId: lawyer.id, clientId: client.id, status: "INTAKE" } });
    await tx.party.create({ data: { name: "甲公司", role: "CLIENT_PARTY", intakeId: intake.id } });
    await tx.party.create({ data: { name: "乙公司", role: "OPPOSING_PARTY", intakeId: intake.id } });

    // 收案正式检索（排除自身）→ 落库 BLOCKING 命中，合伙人签核书面豁免
    const queries = [{ role: "CLIENT_PARTY" as const, name: "甲公司" }, { role: "OPPOSING_PARTY" as const, name: "乙公司" }];
    const intakeResult = await runConflictCheck(queries, { excludeIntakeId: intake.id, db: tx });
    ok(intakeResult.hits.some((h) => h.severity === "BLOCKING" && h.matchedName === "乙公司"), "收案检索：对方乙公司命中历史委托方（BLOCKING）");
    const intakeCheck = await tx.conflictCheck.create({
      data: {
        intakeId: intake.id, queryPayload: { queries }, conclusion: "DIFFERENT", note: "已披露冲突并取得书面知情同意", decidedById: lawyer.id, decidedAt: new Date(),
        hits: { create: intakeResult.hits.map((h) => ({ hitType: h.hitType, targetType: h.targetType, targetId: h.targetId, matchedName: h.matchedName, matchedField: h.matchedField, matchedValue: h.matchedValue, matchedRatio: h.matchedRatio, severity: h.severity, reason: h.reason })) }
      }
    });
    const consent = await tx.document.create({ data: { name: "当事人知情同意书.pdf", path: `e2e/${tag}/consent.pdf`, mimeType: "application/pdf", size: 1024, sha256: "0".repeat(64), intakeId: intake.id, uploadedById: lawyer.id } });
    await recordConflictWaiverTx(tx, { checkId: intakeCheck.id, approverId: partner.id, documentId: consent.id, reason: "已向双方披露并取得书面知情同意", intakeId: intake.id });
    await assertHighRiskWaiverTx(tx, intakeCheck.id);
    ok(true, "收案检索有有效豁免 → 转案门禁放行");

    // 转案后的案件（与 convertIntakeToMatter 相同的落点：材料回填 matterId）
    const matter = await tx.matter.create({ data: { title: "甲公司与乙公司合同纠纷", internalCode: `WM-${tag}`, ownerId: lawyer.id, primaryClientId: client.id, intakeId: intake.id } });
    await tx.party.create({ data: { name: "甲公司", role: "CLIENT_PARTY", matterId: matter.id } });
    await tx.party.create({ data: { name: "乙公司", role: "OPPOSING_PARTY", matterId: matter.id } });
    await tx.matterProcedure.create({ data: { matterId: matter.id, order: 1, type: "FIRST_INSTANCE", leadLawyerId: lawyer.id, engagement: "ENGAGED" } });
    await tx.document.update({ where: { id: consent.id }, data: { matterId: matter.id } });
    await tx.intake.update({ where: { id: intake.id }, data: { status: "CONVERTED" } });

    // ── A. 承接收案带入豁免 ──
    console.log("\n── A. 承接收案带入豁免 ──");
    const withoutInherit = await recordMatterReviewTx(tx, lawyer.id, matter.id, "承接收案审批已复核的主体与范围。");
    const rowWithout = await tx.conflictCheck.findUniqueOrThrow({ where: { id: withoutInherit.id }, include: { hits: true } });
    ok(rowWithout.hits.some((h) => h.severity === "HIGH" || h.severity === "BLOCKING"), "案件复核记录同样命中高风险（收案与案件同主体同范围）");
    ok((await tx.conflictWaiver.count({ where: { checkId: withoutInherit.id } })) === 0, "不带入时该记录没有任何豁免");
    await rejects(() => assertMatterReviewCurrent(tx, matter.id), "签核书面豁免", "修复前：承接门禁锁死（新增程序/委托合同/补充协议无法办理）");

    const inherited = await recordMatterReviewTx(tx, lawyer.id, matter.id, "承接收案审批已复核的主体与范围。", intakeCheck.id);
    const carried = await tx.conflictWaiver.findMany({ where: { checkId: inherited.id } });
    ok(carried.length === 1 && carried[0].approverId === partner.id && carried[0].documentId === consent.id, "带入收案检索已签核的豁免（同复核人、同附件）");
    await assertMatterReviewCurrent(tx, matter.id);
    ok(true, "修复后：承接门禁放行");
    const review = await readMatterReview(tx, matter.id);
    ok(review?.needsReview === false && review.waiverGate === false, "readMatterReview：复核通过且豁免有效，不渲染复核卡");
    ok(review?.checks[0].waivers[0].valid === true, "readWaiverViews：豁免标注有效");

    // ── B. 豁免有效性实时复核 ──
    console.log("\n── B. 豁免有效性实时复核 ──");
    await tx.document.update({ where: { id: consent.id }, data: { deletedAt: new Date() } });
    await rejects(() => assertHighRiskWaiverTx(tx, inherited.id), "签核书面豁免", "书面附件软删除 → 门禁拒绝放行");
    const deletedView = await readWaiverViews(tx, inherited.id);
    ok(deletedView[0].valid === false && deletedView[0].invalidReason === "书面豁免附件已删除", "附件删除：逐份标失效并给出原因");
    ok((await readMatterReview(tx, matter.id))?.waiverGate === true, "附件删除：waiverGate=true（复核卡可见，可重新签核）");
    await tx.document.update({ where: { id: consent.id }, data: { deletedAt: null } });
    await assertHighRiskWaiverTx(tx, inherited.id);
    ok(true, "附件恢复 → 门禁恢复放行");

    await tx.user.update({ where: { id: partner.id }, data: { active: false } });
    await rejects(() => assertMatterReviewCurrent(tx, matter.id), "签核书面豁免", "复核人停用 → 承接门禁拒绝");
    ok((await readWaiverViews(tx, inherited.id))[0].invalidReason === "复核人已停用", "复核人停用：标失效");
    await tx.user.update({ where: { id: partner.id }, data: { active: true } });
    await assertMatterReviewCurrent(tx, matter.id);
    ok(true, "复核人恢复在职 → 承接门禁恢复放行");

    await tx.user.update({ where: { id: partner.id }, data: { systemRole: "NONE" } });
    await rejects(() => assertMatterReviewCurrent(tx, matter.id), "签核书面豁免", "复核人不再具备资格（撤权）→ 承接门禁拒绝");
    ok((await readWaiverViews(tx, inherited.id))[0].invalidReason === "复核人已无放行复核资格", "撤权：标失效并给出原因");
    await tx.user.update({ where: { id: partner.id }, data: { systemRole: "SUPER_ADMIN" } });
    await assertMatterReviewCurrent(tx, matter.id);
    ok(true, "恢复超级管理员身份 → 承接门禁恢复放行");

    // ── C. 所内案源提示排除本收案自身 ──
    console.log("\n── C. 所内案源提示 ──");
    const soloClient = await tx.client.create({ data: { name: "测试客户甲", type: "COMPANY" } });
    const soloIntake = await tx.intake.create({ data: { title: "测试客户甲收案", createdById: lawyer.id, ownerUserId: lawyer.id, clientId: soloClient.id, status: "INTAKE" } });
    const formal = await runConflictCheck([{ role: "CLIENT_PARTY", name: "测试客户甲" }], { excludeIntakeId: soloIntake.id, db: tx });
    ok(formal.clientOwnershipNotes.length === 0, "正式检索：不把本收案承办律师提示成所内案源归属");
    const precheck = await runConflictCheck([{ role: "CLIENT_PARTY", name: "测试客户甲" }], { db: tx });
    ok(precheck.clientOwnershipNotes.length === 1 && precheck.clientOwnershipNotes[0].ownerNames.includes("回归测试律师"), "预检（不排除任何收案）：仍合并在办收案承办律师");

    // ── D. 事项建议逐条指定程序 ──
    console.log("\n── D. 事项建议逐条指定程序 ──");
    const m2 = await tx.matter.create({ data: { title: "多程序案件", internalCode: `WS-${tag}`, ownerId: lawyer.id } });
    const p1 = await tx.matterProcedure.create({ data: { matterId: m2.id, order: 1, type: "FIRST_INSTANCE", caseNumber: "（2026）粤01民初100号", leadLawyerId: lawyer.id, engagement: "ENGAGED" } });
    const p2 = await tx.matterProcedure.create({ data: { matterId: m2.id, order: 2, type: "SECOND_INSTANCE", caseNumber: "（2026）粤01民终200号", leadLawyerId: lawyer.id, engagement: "ENGAGED" } });
    const sms = await tx.smsMessage.create({ data: { rawText: "测试短信", receivedById: lawyer.id, matchedMatterId: m2.id, smsType: "HEARING_NOTICE", processingState: "READY_FOR_REVIEW", parsedJson: {} } });
    const smsRow = { id: sms.id, receivedById: lawyer.id, matchedMatterId: m2.id, generatedHearingId: null, generatedDeadlineId: null };
    const actor = { id: lawyer.id, role: "LAWYER" };
    const hearingSugg = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "HEARING", payload: { title: "开庭", dateText: "2026-12-28", timeText: "09:30", caseNumbers: ["（2026）粤01民初999号"] }, status: "PENDING", createdById: lawyer.id } });
    const deadlineSugg = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "DEADLINE", payload: { title: "举证期限", dateText: "2027-01-10", caseNumbers: ["（2026）粤01民初999号"] }, status: "PENDING", createdById: lawyer.id } });
    await rejects(() => applySuggestionCore(tx, { ...hearingSugg, sms: smsRow } as never, { actor }), "指定程序", "案号无法唯一确定程序且未指定 → 拒绝（交律师指定）");
    const h = await applySuggestionCore(tx, { ...hearingSugg, sms: smsRow } as never, { actor, procedureId: p1.id });
    const d = await applySuggestionCore(tx, { ...deadlineSugg, sms: { ...smsRow, generatedHearingId: h!.hearingId } } as never, { actor, procedureId: p2.id });
    ok((await tx.hearing.findUniqueOrThrow({ where: { id: h!.hearingId } })).procedureId === p1.id, "开庭按指定归属第一程序");
    ok((await tx.deadline.findUniqueOrThrow({ where: { id: d!.deadlineId } })).procedureId === p2.id, "期限按指定归属第二程序（逐条指定互不覆盖）");
    ok((await tx.workResponsibility.count({ where: { OR: [{ hearingId: h!.hearingId }, { deadlineId: d!.deadlineId }] } })) === 2, "两条事项的责任记录均由触发器建立");

    // 重复事项也须先选定程序，同一程序才可复用已采纳事项
    await tx.smsSuggestion.update({ where: { id: hearingSugg.id }, data: { status: "ACCEPTED", targetType: "Hearing", targetId: h!.hearingId, decidedById: lawyer.id, decidedAt: new Date() } });
    const dup = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "HEARING", payload: { title: "开庭", dateText: "2026-12-28", timeText: "09:30", caseNumbers: ["（2026）粤01民初999号"] }, status: "PENDING", createdById: lawyer.id } });
    await rejects(()=>applySuggestionCore(tx,{...dup,sms:smsRow} as never,{actor}),"指定程序","有同名同刻开庭仍须先消除程序歧义");
    const dupResult = await applySuggestionCore(tx, { ...dup, sms: { ...smsRow, generatedHearingId: h!.hearingId } } as never, { actor, procedureId:p1.id });
    ok(dupResult?.reused === true && dupResult.hearingId === h!.hearingId, "明确同程序后才复用已生成记录");

    // ── E. 复核资格与取消自签 ──
    console.log("\n── E. 复核资格与取消自签 ──");
    await assertConflictReviewer(tx, partner.id);
    ok(true, "系统超级管理员默认具备复核资格");
    await rejects(() => assertConflictReviewer(tx, lawyer.id), "无权签核", "未指定的律师无复核资格");
    const partnerSignIntake = await assertMaySignTarget(tx, partner.id, { intakeId: intake.id });
    const partnerSignMatter = await assertMaySignTarget(tx, partner.id, { matterId: matter.id });
    ok(partnerSignIntake.selfSign === false && partnerSignMatter.selfSign === false, "非承办人的复核人可签核本收案 / 本案件（不记自签）");
    await rejects(() => assertMaySignTarget(tx, lawyer.id, { intakeId: intake.id }), "承办人", "承办人不能自签（收案）");
    await rejects(() => assertMaySignTarget(tx, lawyer.id, { matterId: matter.id }), "承办人", "承办人不能自签（案件）");

    // 被指定的复核人承办的收案 / 案件：仍不能自签
    const revIntake = await tx.intake.create({ data: { title: "复核人自办收案", createdById: reviewer.id, ownerUserId: reviewer.id, status: "INTAKE" } });
    const revMatter = await tx.matter.create({ data: { title: "复核人自办案件", internalCode: `WV-${tag}`, ownerId: reviewer.id } });
    await rejects(() => assertMaySignTarget(tx, reviewer.id, { intakeId: revIntake.id }), "承办人", "被指定的复核人承办的收案不能自签");
    await rejects(() => assertMaySignTarget(tx, reviewer.id, { matterId: revMatter.id }), "承办人", "被指定的复核人承办的案件不能自签");

    // 超级管理员承办的收案 / 案件：可自签，返回自签标记；审计留痕
    const adminIntake = await tx.intake.create({ data: { title: "管理员自办收案", createdById: partner.id, ownerUserId: partner.id, status: "INTAKE" } });
    const adminMatter = await tx.matter.create({ data: { title: "管理员自办案件", internalCode: `WA-${tag}`, ownerId: partner.id } });
    const adminSignIntake = await assertMaySignTarget(tx, partner.id, { intakeId: adminIntake.id });
    const adminSignMatter = await assertMaySignTarget(tx, partner.id, { matterId: adminMatter.id });
    ok(adminSignIntake.selfSign === true && adminSignMatter.selfSign === true, "超级管理员承办的收案 / 案件可自签（返回自签标记）");
    const adminBlock = await readSignBlock(tx, partner.id, { intakeId: adminIntake.id });
    const revBlock = await readSignBlock(tx, reviewer.id, { intakeId: revIntake.id });
    ok(adminBlock.blocked === false && adminBlock.selfSign === true && revBlock.blocked === true && revBlock.selfSign === true, "页面同口径：超级管理员承办人不拦并标自签，指定复核人承办人拦截");
    const adminCheck = await tx.conflictCheck.create({ data: { intakeId: adminIntake.id, queryPayload: { queries: [{ role: "OPPOSING_PARTY", name: "乙公司" }] }, conclusion: "DIFFERENT" } });
    const adminConsent = await tx.document.create({ data: { name: "自签知情同意书.pdf", path: `e2e/${tag}/self-sign.pdf`, mimeType: "application/pdf", size: 1024, sha256: "1".repeat(64), intakeId: adminIntake.id, uploadedById: partner.id } });
    await recordConflictWaiverTx(tx, { checkId: adminCheck.id, approverId: partner.id, documentId: adminConsent.id, reason: "自签留痕验证", intakeId: adminIntake.id, selfSigned: true });
    const selfAudit = await tx.auditLog.findFirst({ where: { action: "CONFLICT_WAIVER_APPROVE", targetId: adminCheck.id }, orderBy: { createdAt: "desc" } });
    ok((selfAudit?.detail as { selfSigned?: boolean } | null)?.selfSigned === true, "自签在审计日志记 selfSigned: true");
    ok((await isConflictReviewer(tx, reviewer.id)) === false, "未指定时普通律师不具备资格");
    await tx.systemSetting.upsert({
      where: { key: "conflictReviewerUserIds" },
      create: { key: "conflictReviewerUserIds", value: [reviewer.id] },
      update: { value: [reviewer.id] }
    });
    await assertConflictReviewer(tx, reviewer.id);
    ok(true, "系统管理员按人指定后具备资格（与岗位无关）");
    await tx.systemSetting.update({ where: { key: "conflictReviewerUserIds" }, data: { value: [] } });
    await rejects(() => assertConflictReviewer(tx, reviewer.id), "无权签核", "取消指定后资格即时失效");

    // ── F. 非同一主体认定 ──
    console.log("\n── F. 非同一主体认定 ──");
    const nameSearch = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "乙公司" }], { db: tx });
    const fCheck = await tx.conflictCheck.create({
      data: {
        queryPayload: { queries: [{ role: "OPPOSING_PARTY", name: "乙公司" }] },
        hits: {
          create: [
            ...nameSearch.hits.map((h) => ({ hitType: h.hitType, targetType: h.targetType, targetId: h.targetId, matchedName: h.matchedName, matchedField: h.matchedField, matchedValue: h.matchedValue, matchedRatio: h.matchedRatio, severity: h.severity, reason: h.reason })),
            // 证件号一致的命中（身份已确认）：合成一行，模拟盲索引证件命中落库
            { hitType: "HISTORICAL_PARTY", targetType: "Matter", targetId: history.id, matchedName: "乙公司", matchedField: "idNumber", matchedValue: "91440101MA00000000", matchedRatio: null, severity: "BLOCKING", reason: "证件号一致" }
          ]
        }
      }
    });
    const fHits = await tx.conflictHit.findMany({ where: { checkId: fCheck.id } });
    const fNameHit = fHits.find((h) => h.matchedField === "name" && h.targetId === history.id);
    const fIdHit = fHits.find((h) => h.matchedField === "idNumber");
    if (!fNameHit || !fIdHit) throw new Error("F：未生成预期的两条命中");
    const gateBefore = await readWaiverGate(tx, fCheck.id);
    ok(gateBefore.pending.length === 2 && !gateBefore.satisfied, "两条高风险命中均待处理");
    ok(gateBefore.pending.find((h) => h.id === fIdHit.id)?.identityConfirmed === true, "证件一致的命中标记为身份已确认");
    ok((await recordNotSameSubjectTx(tx, { checkId: fCheck.id, approverId: partner.id, hitIds: [fNameHit.id], reason: "经核对营业执照，两个乙公司并非同一主体" })) === 1, "登记「非同一主体」认定（仅名称命中）");
    const gateAfter = await readWaiverGate(tx, fCheck.id);
    ok(gateAfter.pending.length === 1 && gateAfter.pending[0].id === fIdHit.id, "名称命中已被认定覆盖，证件命中仍待处理");
    await tx.conflictWaiver.create({ data: { checkId: fCheck.id, kind: "NOT_SAME_SUBJECT", hitId: fIdHit.id, approverId: partner.id, reason: "试图对证件命中作认定" } });
    const gateForced = await readWaiverGate(tx, fCheck.id);
    ok(!gateForced.satisfied && gateForced.pending.some((h) => h.id === fIdHit.id), "证件一致的命中不能被「非同一主体」认定覆盖");
    await rejects(() => assertHighRiskWaiverTx(tx, fCheck.id), "证件一致", "门禁提示：证件一致须签核书面豁免");
    const fViews = await readWaiverViews(tx, fCheck.id);
    ok(fViews.filter((v) => v.kind === "NOT_SAME_SUBJECT").length === 2 && fViews.some((v) => v.valid && v.matchedName === "乙公司"), "名称命中的认定有效并标注对象");
    ok(fViews.some((v) => v.invalidReason === "该命中证件一致，不能认定为非同一主体"), "证件命中的认定标失效并给出原因");

    // ── G. 回溯窗口 ──
    console.log("\n── G. 结案或归档满一年 ──");
    const day = 24 * 60 * 60 * 1000;
    const oldMatter = await tx.matter.create({ data: { title: "结案满一年旧案", internalCode: `WO-${tag}`, ownerId: lawyer.id, status: "CLOSED", closedAt: new Date(Date.now() - 400 * day) } });
    await tx.party.create({ data: { name: "丁公司", role: "CLIENT_PARTY", matterId: oldMatter.id } });
    const recentMatter = await tx.matter.create({ data: { title: "近期结案", internalCode: `WR-${tag}`, ownerId: lawyer.id, status: "CLOSED", closedAt: new Date(Date.now() - 100 * day) } });
    await tx.party.create({ data: { name: "戊公司", role: "CLIENT_PARTY", matterId: recentMatter.id } });
    const gSearch = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "丁公司" }, { role: "OPPOSING_PARTY", name: "戊公司" }], { db: tx });
    const ding = gSearch.hits.find((h) => h.matchedName === "丁公司");
    const wu = gSearch.hits.find((h) => h.matchedName === "戊公司");
    ok(ding?.severity === "MEDIUM" && ding.reason.includes("不受原案件限制"), "结案满一年的案件命中降为提示级（MEDIUM）并注明原因");
    ok(wu?.severity === "BLOCKING", "结案未满一年的案件命中仍为 BLOCKING");
    const gCheck = await tx.conflictCheck.create({
      data: {
        queryPayload: { queries: [] },
        hits: {
          create: [
            { hitType: "HISTORICAL_PARTY", targetType: "Matter", targetId: oldMatter.id, matchedName: "丁公司", matchedField: "name", matchedValue: "丁公司", matchedRatio: 1, severity: "BLOCKING", reason: "旧检索记录" },
            { hitType: "HISTORICAL_PARTY", targetType: "Matter", targetId: recentMatter.id, matchedName: "戊公司", matchedField: "name", matchedValue: "戊公司", matchedRatio: 1, severity: "BLOCKING", reason: "旧检索记录" }
          ]
        }
      }
    });
    const gGate = await readWaiverGate(tx, gCheck.id);
    ok(gGate.hits.length === 1 && gGate.hits[0].targetId === recentMatter.id, "门禁排除结案满一年案件的命中，保留未满一年的");
    await tx.matter.update({ where: { id: recentMatter.id }, data: { status: "ARCHIVED", closedAt: null, archivedAt: new Date(Date.now() - 370 * day) } });
    ok((await readWaiverGate(tx, gCheck.id)).satisfied, "归档满一年同样不受限制");

    // ── H. 认定带入案件复核 ──
    console.log("\n── H. 认定带入案件复核 ──");
    const matter2 = await tx.matter.create({ data: { title: "甲公司与乙公司合同纠纷（二）", internalCode: `WN-${tag}`, ownerId: lawyer.id, primaryClientId: client.id } });
    await tx.party.create({ data: { name: "甲公司", role: "CLIENT_PARTY", matterId: matter2.id } });
    await tx.party.create({ data: { name: "乙公司", role: "OPPOSING_PARTY", matterId: matter2.id } });
    const hReview = await recordMatterReviewTx(tx, lawyer.id, matter2.id, "承接收案审批已复核的主体与范围。", fCheck.id);
    const hRows = await tx.conflictWaiver.findMany({ where: { checkId: hReview.id } });
    const hHit = await tx.conflictHit.findFirst({ where: { checkId: hReview.id, targetId: history.id, matchedField: "name" } });
    ok(hRows.length === 1 && hRows[0].kind === "NOT_SAME_SUBJECT" && hRows[0].hitId === hHit?.id && hRows[0].approverId === partner.id, "「非同一主体」认定按命中身份带入案件复核记录（证件命中不带入）");
    await assertHighRiskWaiverTx(tx, hReview.id);
    ok(true, "带入后案件承接门禁放行（无需重复认定）");

    throw rollback;
  }, { timeout: 60_000 });
} catch (e) {
  if (e !== rollback) throw e;
}

rmSync(process.env.APP_STORAGE_DIR!, { recursive: true, force: true });
await prisma.$disconnect();
const leftover = await (async () => {
  const { PrismaClient } = await import("@prisma/client");
  const c = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const rows = await c.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*)::bigint AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='ConflictWaiver'`);
  const types = await c.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*)::bigint AS n FROM pg_type WHERE typname='ConflictWaiverKind'`);
  await c.$disconnect();
  return Number(rows[0].n) + Number(types[0].n);
})();
assert.equal(leftover, 0, "回滚后 e2e 库不应残留 ConflictWaiver 表与 ConflictWaiverKind 类型");
console.log(`\nPASS：${assertions} 项断言全部通过（事务已回滚，e2e 库结构未改变）`);
