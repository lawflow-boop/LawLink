/**
 * 2026-12-23 九项回归修复·真库验证（lawlink_e2e，合成资料，隔离附件目录）。
 * Phase A：事务回滚——确认核心（触发器责任）、事项去重与程序归属、冲突归一候选、提醒改期。
 * Phase B：提交后清理——财务 grants 透传、已入卷加密文件分析。
 * 禁用外发与定时作业；不触碰主库。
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
const { applySuggestionCore } = await import("../src/server/sms/confirm-core");
const { runConflictCheck } = await import("../src/server/conflicts/algorithm");
const { refreshScheduleReminder, retireScheduleReminders } = await import("../src/server/reminders/schedule");
const { assertCanAccessMatterFinance } = await import("../src/lib/permissions/index");
const { MANAGER_GRANTS } = await import("../src/lib/roles/catalog");
const { analyzeInboundFile } = await import("../src/server/sms/analysis");
const { storage } = await import("../src/lib/storage");
const { encryptBuffer } = await import("../src/lib/storage/crypto");

const rollback = new Error("ROLLBACK");
let assertions = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions++; console.log(`  ✓ ${msg}`); };

async function phaseA() {
  console.log("\n── Phase A：事务回滚验证 ──");
  const tag = randomUUID().slice(0, 8);
  try {
    await prisma.$transaction(async (tx) => {
      const owner = await tx.user.create({ data: { name: "回归测试律师", email: `reg-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER" } });
      const matter = await tx.matter.create({ data: { title: "回归测试案件", internalCode: `REG-${tag}`, ownerId: owner.id } });
      const proc1 = await tx.matterProcedure.create({ data: { matterId: matter.id, order: 1, type: "FIRST_INSTANCE", caseNumber: "（2026）粤01民初100号", leadLawyerId: owner.id, engagement: "ENGAGED" } });
      const proc2 = await tx.matterProcedure.create({ data: { matterId: matter.id, order: 2, type: "SECOND_INSTANCE", caseNumber: "（2026）粤01民终200号", leadLawyerId: owner.id, engagement: "ENGAGED" } });
      const sms = await tx.smsMessage.create({ data: { rawText: "测试短信", receivedById: owner.id, matchedMatterId: matter.id, smsType: "HEARING_NOTICE", processingState: "READY_FOR_REVIEW", parsedJson: {} } });

      // P1-01：确认开庭——触发器建立责任记录（无 raw INSERT）
      const hearingSugg = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "HEARING", payload: { title: "开庭", dateText: "2026-12-25", timeText: "09:30", caseNumbers: ["（2026）粤01民初100号"] }, status: "PENDING", createdById: owner.id } });
      const result = await applySuggestionCore(tx, { ...hearingSugg, sms: { id: sms.id, receivedById: owner.id, matchedMatterId: matter.id, generatedHearingId: null, generatedDeadlineId: null } } as any, { actor: { id: owner.id, role: "LAWYER" } });
      ok(!!result?.hearingId, "P1-01：开庭创建成功（触发器未报 42703）");
      const resp = await tx.workResponsibility.findFirst({ where: { hearingId: result!.hearingId } });
      ok(!!resp, "P1-01：触发器已建立 WorkResponsibility");
      ok(resp!.assigneeId === owner.id, "P1-01：责任落程序主办");

      // P2-8：案号唯一命中第一程序
      const hearing = await tx.hearing.findUnique({ where: { id: result!.hearingId } });
      ok(hearing!.procedureId === proc1.id, "P2-8：案号匹配归属第一程序");

      // P2-6：同批两条不同期限各自创建
      const dl1 = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "DEADLINE", payload: { title: "举证期限", dateText: "2027-01-10", caseNumbers: ["（2026）粤01民初100号"] }, status: "PENDING", createdById: owner.id } });
      const dl2 = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "DEADLINE", payload: { title: "上诉期限", dateText: "2027-01-20", caseNumbers: ["（2026）粤01民终200号"] }, status: "PENDING", createdById: owner.id } });
      const smsNow = { id: sms.id, receivedById: owner.id, matchedMatterId: matter.id, generatedHearingId: result!.hearingId, generatedDeadlineId: null };
      const r1 = await applySuggestionCore(tx, { ...dl1, sms: smsNow } as any, { actor: { id: owner.id, role: "LAWYER" } });
      const r2 = await applySuggestionCore(tx, { ...dl2, sms: { ...smsNow, generatedDeadlineId: r1!.deadlineId } } as any, { actor: { id: owner.id, role: "LAWYER" } });
      ok(r1!.deadlineId !== r2!.deadlineId, "P2-6：两条不同期限各自创建");
      const dlRec2 = await tx.deadline.findUnique({ where: { id: r2!.deadlineId } });
      ok(dlRec2!.procedureId === proc2.id, "P2-6/P2-8：第二条期限按案号归属第二程序");

      // P2-6：完全重复事项复用
      await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "DEADLINE", payload: { title: "举证期限", dateText: "2027-01-10", caseNumbers: ["（2026）粤01民初100号"] }, status: "ACCEPTED", targetType: "Deadline", targetId: r1!.deadlineId, createdById: owner.id } });
      const dl4 = await tx.smsSuggestion.create({ data: { smsId: sms.id, kind: "DEADLINE", payload: { title: "举证期限", dateText: "2027-01-10", caseNumbers: ["（2026）粤01民初100号"] }, status: "PENDING", createdById: owner.id } });
      const r4 = await applySuggestionCore(tx, { ...dl4, sms: { ...smsNow, generatedDeadlineId: r1!.deadlineId } } as any, { actor: { id: owner.id, role: "LAWYER" } });
      ok(r4!.deadlineId === r1!.deadlineId && r4!.reused === true, "P2-6：完全重复事项复用已生成记录");

      // P1-02：冲突归一候选（括号地域 + 反向简称）
      const matter2 = await tx.matter.create({ data: { title: "他案", internalCode: `REG2-${tag}`, ownerId: owner.id } });
      await tx.party.create({ data: { name: "星河（广州）科技有限公司", role: "OPPOSING_PARTY", matterId: matter2.id } });
      const conflict2 = await runConflictCheck([{ role: "CLIENT_PARTY", name: "星河科技有限公司" }], { excludeMatterId: matter.id, db: tx });
      ok(conflict2.hits.some(h => h.matchedName === "星河（广州）科技有限公司"), "P1-02：括号地域归一候选命中（此前漏检）");
      await tx.party.create({ data: { name: "星河科技", role: "OPPOSING_PARTY", matterId: matter2.id } });
      const conflict3 = await runConflictCheck([{ role: "CLIENT_PARTY", name: "广州市星河科技有限公司" }], { excludeMatterId: matter.id, db: tx });
      ok(conflict3.hits.some(h => h.matchedName === "星河科技"), "P1-02：反向两字商号简称命中（≥2 字门槛）");

      // P1-03：改期后提醒重新登记（revision 键变化）
      const now = new Date("2026-12-24T16:00:00+08:00");
      const dl = await tx.deadline.create({ data: { procedureId: proc1.id, title: "改期测试", dueAt: new Date("2026-12-24T00:00:00+08:00"), confirmStatus: "CONFIRMED", remindDays: 3 } });
      const reg1 = await refreshScheduleReminder("Deadline", dl.id, now, tx);
      ok(reg1?.registered === true, "P1-03：首次登记成功");
      await tx.deadline.update({ where: { id: dl.id }, data: { dueAt: new Date("2026-12-25T00:00:00+08:00"), updatedAt: new Date(now.getTime() + 1000) } });
      await retireScheduleReminders(tx, "Deadline", dl.id, new Date(now.getTime() + 1000));
      const reg2 = await refreshScheduleReminder("Deadline", dl.id, new Date(now.getTime() + 2000), tx);
      ok(reg2?.registered === true, "P1-03：改期后重新登记（revision 变化产生新键）");

      throw rollback;
    }, { timeout: 30000, isolationLevel: "Serializable" });
  } catch (e) { if (e !== rollback) throw e; }
  console.log(`  Phase A 回滚完成。`);
}

async function phaseB() {
  console.log("\n── Phase B：提交后清理验证 ──");
  const tag = randomUUID().slice(0, 8);
  const created: { users: string[]; matters: string[] } = { users: [], matters: [] };
  try {
    // P1-05：财务 grants 透传
    const owner = await prisma.user.create({ data: { name: "财务测试律师", email: `fin-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER" } });
    created.users.push(owner.id);
    const matter = await prisma.matter.create({ data: { title: "财务测试案件", internalCode: `FIN-${tag}`, ownerId: owner.id } });
    created.matters.push(matter.id);
    const other = await prisma.user.create({ data: { name: "管理权律师", email: `mgr-${tag}@example.invalid`, passwordHash: "INVALID", role: "LAWYER", managerAuthorized: true } });
    created.users.push(other.id);
    await assertCanAccessMatterFinance(other.id, "LAWYER", matter.id, MANAGER_GRANTS);
    ok(true, "P1-05：managerAuthorized 律师财务详情鉴权通过（grants 透传）");
    let denied = false;
    try { await assertCanAccessMatterFinance(other.id, "LAWYER", matter.id); } catch { denied = true; }
    ok(denied, "P1-05：无 grants 时归属过滤生效（他人案件不可访问）");

    // P1-04：已入卷加密文件分析（AI 未配置 → NEEDS_OCR，不是读取错误）
    const sms = await prisma.smsMessage.create({ data: { rawText: "入卷测试", receivedById: owner.id, matchedMatterId: matter.id, smsType: "HEARING_NOTICE", processingState: "READY_FOR_REVIEW", parsedJson: {} } });
    const plaintext = Buffer.from("（2026）粤01民初100号 开庭传票 2026年12月25日 09:30");
    const { ciphertext, iv, authTag } = encryptBuffer(plaintext);
    const storageKey = await storage.writeFile(`reg-test-${tag}`, ciphertext);
    const doc = await prisma.document.create({ data: { matterId: matter.id, name: "传票.txt", path: storageKey, mimeType: "text/plain", size: ciphertext.length, encrypted: true, iv: iv.toString("base64"), authTag: authTag.toString("base64"), uploadedById: owner.id } });
    const file = await prisma.smsInboundFile.create({ data: { smsId: sms.id, originalName: "传票.txt", mimeType: "text/plain", storageKey: "", sourceUrl: "https://example.invalid/test", size: ciphertext.length, sha256: "test-sha256", state: "FILED", documentId: doc.id, downloadedById: owner.id, analysisState: "PENDING" } });
    const res = await analyzeInboundFile(file.id);
    ok(res.state === "NEEDS_OCR", "P1-04：已入卷加密文件正常读取（AI 未配置降级 NEEDS_OCR，非读取错误）");
    const fileAfter = await prisma.smsInboundFile.findUnique({ where: { id: file.id } });
    ok(!fileAfter!.analysisError?.includes("不存在") && !fileAfter!.analysisError?.includes("无权"), "P1-04：无权限/读取错误（收件人即上传者，资格通过）");
    await prisma.smsSuggestion.deleteMany({ where: { smsId: sms.id } });
    await prisma.smsInboundFile.deleteMany({ where: { smsId: sms.id } });
    await prisma.smsMessage.delete({ where: { id: sms.id } });
    await prisma.document.delete({ where: { id: doc.id } });
  } finally {
    for (const mid of created.matters) {
      await prisma.matterProcedure.deleteMany({ where: { matterId: mid } });
      await prisma.party.deleteMany({ where: { matterId: mid } });
      await prisma.matter.delete({ where: { id: mid } }).catch(() => {});
    }
    for (const uid of created.users) await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    rmSync(process.env.APP_STORAGE_DIR!, { recursive: true, force: true });
  }
  console.log(`  Phase B 清理完成。`);
}

async function main() {
  await phaseA();
  await phaseB();
  console.log(`\nPASS: 共 ${assertions} 项真库断言通过（lawlink_e2e，合成资料，主库未触碰）。`);
}
main().catch(e => { console.error("FAIL:", e); process.exitCode = 1; }).finally(() => prisma.$disconnect());