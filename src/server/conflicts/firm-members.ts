/**
 * 本所成员本人利害关系（P0，2026-12-24；证件级命中升级 BLOCKING 于同日第三批）。
 *
 * 现有冲突检索只比对历史案件当事人 / 客户档案 / 在办收案，覆盖「法律不能代理」的
 * 主体维度，但漏掉一个硬盲区：当事方本身就是本所成员（律师本人或其证件号出现在
 * 对方/当事人位置）。这里把「本所成员本人」纳入检索候选——按名称与证件号比对未停用
 * 的 User。
 *
 * 命中分级（叶森 2026-12-24 拍板）：
 *   - 证件级命中（证件号一致）＝正式 ConflictHit，severity=BLOCKING，hitType=FIRM_MEMBER，
 *     targetType=User。本所成员为当事人构成「不能代理」冲突，进入 hits 去重/severity 排序，
 *     使该次检索自动结论不再是无命中的 DIFFERENT（hits>0→PENDING，须人工决定），
 *     并经现有转案门禁（assertConflictReviewAllowsConversion 等）视作真实冲突阻断转案。
 *   - 同名命中（仅名称一致，可能不同人）＝非阻断软提示 note，不计 hits、不参与 severity、
 *     不改变自动结论，明确标注「请核对是否为同一人」。
 *
 * 边界（与任务口径一致）：
 *   - 只做「成员本人」这一层；近亲属 / 投资关联不建表、不录入，仅静态自查提示（见 self-check.ts）。
 *   - 证件号取自 User.identityDocumentNumber（明文、唯一约束列）。UserIdentityDocument
 *     存的是加密证件照片，不含号码，无法用于号码比对，故不读取。
 *   - 名称只认 EXACT / NORMALIZED_EQUAL（自然人姓名归一近似恒等）；不做 CONTAINS 模糊，
 *     避免「张三」误命中「张三丰」这类不同人。
 *   - 分级审批（BLOCKING 如何放行：高权限复核 + 书面豁免）不属本批，放行门槛维持现状。
 *   - 最小披露：hit 的 matchedValue 用检索人自己输入的证件号（非成员存储原值），
 *     targetId（userId）在编排层对非 Matter 目标统一剥离，不下发浏览器。
 */
import type { Prisma } from "@prisma/client";
import type { PartyRole } from "@prisma/client";
import { normalizeIdNumber } from "@/lib/clients/identity";
import { nameMatchLevel } from "@/lib/conflicts/name-normalize";
import { conflictPartyRoleLabel } from "@/lib/approvals/intake-detail";
import type { ConflictHitDraft, QueryItem } from "./algorithm";

export type FirmMemberNote = {
  memberName: string;
  matchedField: "name" | "idNumber";
  queryRole: PartyRole;
  note: string;
};

export type FirmMemberMatchResult = {
  /** 证件级命中：正式 BLOCKING 冲突，进入 hits 体系。 */
  hits: ConflictHitDraft[];
  /** 同名命中：非阻断软提示，不计 hits。 */
  notes: FirmMemberNote[];
};

function roleText(role: PartyRole): string {
  return conflictPartyRoleLabel[role] ?? "当事人";
}

/**
 * 比对未停用本所成员。每位成员至多产出一条结果：证件命中（BLOCKING hit）优先于名称命中（note）。
 * 成员表规模小（一至五人小所，至多数十人），一次性取 active 成员的姓名与证件号在 JS 侧比对，
 * 避免短姓名（两字）在 SQL 探针 ≥3 字门槛下漏检。
 */
export async function matchFirmMembers(
  queries: QueryItem[],
  db: Prisma.TransactionClient
): Promise<FirmMemberMatchResult> {
  const cleaned = queries
    .map((q) => ({
      queryIndex: q.queryIndex,
      role: q.role,
      name: q.name.trim(),
      idNumber: q.idNumber?.trim() || null,
      legalRep: q.legalRep?.trim() || null
    }))
    .filter((q) => q.name || q.idNumber || q.legalRep);
  if (cleaned.length === 0) return { hits: [], notes: [] };

  const users = await db.user.findMany({
    where: { active: true },
    select: { id: true, name: true, identityDocumentNumber: true }
  });

  const hits: ConflictHitDraft[] = [];
  const notes: FirmMemberNote[] = [];
  // 预检逐行保留身份及命中；正式检索同一成员仍按最不利角色处理。
  const groups = cleaned.some(q=>q.queryIndex!==undefined) ? cleaned.map(q=>[q]) : [cleaned];
  for (const group of groups) for (const u of users) {
    const memberNormId = normalizeIdNumber(u.identityDocumentNumber);
    let idMatch: { role: PartyRole; idNumber: string } | null = null;
    let nameMatch: { role: PartyRole } | null = null;
    let legalRepMatch: { role: PartyRole; orgName: string } | null = null;
    // 同一成员同时出现在「本次委托方」与对方/其他角色时，命中取不利角色优先，避免理由标成委托方绕过 FORBIDDEN
    const preferAdverse = <T extends { role: PartyRole }>(current: T | null, next: T) =>
      !current || (current.role === "CLIENT_PARTY" && next.role !== "CLIENT_PARTY") ? next : current;
    for (const q of group) {
      if (q.idNumber && memberNormId) {
        const qNorm = normalizeIdNumber(q.idNumber);
        if (qNorm && qNorm === memberNormId) idMatch = preferAdverse(idMatch, { role: q.role, idNumber: q.idNumber });
      }
      if (q.name) {
        const m = nameMatchLevel(q.name, u.name);
        if (m && (m.level === "EXACT" || m.level === "NORMALIZED_EQUAL")) nameMatch = preferAdverse(nameMatch, { role: q.role });
      }
      if (q.legalRep) {
        const m = nameMatchLevel(q.legalRep, u.name);
        if (m && (m.level === "EXACT" || m.level === "NORMALIZED_EQUAL")) {
          legalRepMatch = preferAdverse(legalRepMatch, { role: q.role, orgName: q.name || "检索机构" });
        }
      }
    }
    if (idMatch) {
      const adverse = idMatch.role !== "CLIENT_PARTY";
      hits.push({
        ...(group[0].queryIndex === undefined ? {} : {queryIndex:group[0].queryIndex}),
        hitType: "FIRM_MEMBER",
        targetType: "User",
        targetId: u.id,
        matchedName: u.name,
        matchedField: "idNumber",
        matchedValue: idMatch.idNumber,
        matchedRatio: 1,
        severity: "BLOCKING",
        reason: adverse
          ? `本所成员「${u.name}」为当事人（证件级命中），构成不能代理冲突（本次${roleText(idMatch.role)}）`
          : `本所成员「${u.name}」为当事人（证件级命中），构成不能代理冲突（本次委托方）`,
        matterInfo: null
      });
    } else if (nameMatch) {
      notes.push({
        memberName: u.name,
        matchedField: "name",
        queryRole: nameMatch.role,
        note: `本所成员「${u.name}」与检索主体同名，为本次${roleText(nameMatch.role)}，请核对是否为同一人`
      });
    } else if (legalRepMatch) {
      notes.push({
        memberName: u.name,
        matchedField: "name",
        queryRole: legalRepMatch.role,
        note: `本所成员「${u.name}」与本次${roleText(legalRepMatch.role)}「${legalRepMatch.orgName}」的法定代表人同名，请核实是否为同一人或存在近亲属利害关系`
      });
    }
  }
  return { hits, notes };
}