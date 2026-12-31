import { PENDING_INTAKE, pendingIntakeWhere, laterReviewedIntakes } from "./submitted-intakes";
import { formatDateTime } from "@/lib/utils";
import { collectMatches, type CoordinationMatch } from "./coordination-matches";
/**
 * 冲突检索算法（V2）
 *
 * 与 V1 的关键区别：
 *   - V1 把"客户库同名"也当作冲突命中并标 HIGH，会出现"自己跟自己冲突"
 *     的错觉（系统已有同名客户档案 ≠ 利益冲突）。
 *   - V2 严格把"利益冲突"定义为：候选当事人在过去 Matter 里的角色与本次
 *     候选角色组合构成冲突。命中只落在 Matter 上，不落在 Client。
 *   - 同名客户档案单独走 sameNameClients 提示，不染色、不计入 hits。
 *   - 身份证号一致 → 单独走 idMatchedClients（强提示，可点开人工核对）。
 *
 * 严重度判定：
 *   候选 CLIENT_PARTY  ×  历史 OPPOSING_PARTY  → HIGH        曾经的对手现在要变委托方
 *   候选 OPPOSING_PARTY × 历史 CLIENT_PARTY    → BLOCKING    拟代理的对方曾是我所客户
 *   候选 OPPOSING_PARTY × 历史 OPPOSING_PARTY  → LOW         历史交锋提示，可继续办
 *   候选 CLIENT_PARTY  ×  历史 CLIENT_PARTY    → LOW         熟客户复办
 *   候选 THIRD_PARTY    × 任何                  → MEDIUM
 *   身份证一致 → 在原严重度基础上升 1 级（BLOCKING 顶天）
 *
 * 检索范围（2026-09-14 用户确认）：历史案件当事人、客户档案关联案件，以及尚未转为案件的在办收案
 * （仅 PENDING_CONFIRMATION）的当事人与委托方。在办收案命中只披露收案名称、
 * 登记人、状态、登记日期与命中角色（targetType = "Intake"），不开放收案内容。
 *
 * 名称匹配（2026-09-21 第六轮体检 P2-2）：单向 contains 改为「探针扩候选 + 归一双向比对」
 * （src/lib/conflicts/name-normalize.ts）——全称/简称互查、组织后缀与括号地域差异不再漏检；
 * 归一命中降一级严重度并标注「请人工核对」，由律师判断（宁可降级提示，不可静默漏检）。
 *
 * 回溯窗口（2026-12-24 叶森决定）：结案或归档满一年的案件不再限制其他律师代理——
 * 命中原案件的 HIGH/BLOCKING 降为 MEDIUM 提示并标注原因，仍展示、不静默丢弃，但不再触发放行门禁；
 * 所内案源归属提示同样不再计入这类案件的承办人。
 */

import { Prisma } from "@prisma/client";
import type { PartyRole, LitigationStanding, MatterCategory, MatterStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { blindIdNumber, decryptIdNumber } from "@/lib/clients/id-number-crypto";
import { matterSummarySelect, matterSummary, type MatterSummary } from "@/server/matters/summary";
import { normalizeIdNumber } from "@/lib/clients/identity";
import { buildNameProbes, nameMatchLevel, normalizeOrgName, type NameMatchLevel } from "@/lib/conflicts/name-normalize";
import { normalizedCandidateIds } from "@/server/conflicts/name-sql";
import { isActiveLegalCounsel, isMatterBeyondLookback } from "@/lib/conflicts/lookback";
export { isActiveLegalCounsel };

export type QueryItem = {
  /** 仅工作区预检由服务端分配，正式收案保持原去重规则。 */
  queryIndex?: number;
  role: PartyRole;
  name: string;
  idNumber?: string;
  formerNames?: string[];
  legalRep?: string;
};

export type MatterInfoForHit = {
  restricted?: boolean;
  summary?: Omit<MatterSummary, "id">;
  matterId: string;
  internalCode: string;
  title: string;
  category: MatterCategory;
  status: MatterStatus;
  intakeDate: Date | null;
  causeText: string | null;
  ownerName: string | null;
  partyRole: PartyRole;
  partyStanding: LitigationStanding | null;
  /** 该案是否已结案 / 归档满一年（不受原案件限制） */
  beyondLookback: boolean;
  /** 是否为在期常年法律顾问案件 */
  activeLegalCounsel?: boolean;
  /** 是否命中原案双方攻守倒置 / 原审案号关联（疑似同案或同案后续程序） */
  sameDisputeFlip?: boolean;
  caseNumbers?: string[];
};

const matterInfoSelect = {
  ...matterSummarySelect,
  teamAccessRestricted: true,
  closedAt: true,
  archivedAt: true,
  category: true,
  serviceStart: true,
  serviceEnd: true
} satisfies Prisma.MatterSelect;

type SelectedMatterInfo = Prisma.MatterGetPayload<{ select: typeof matterInfoSelect }>;

export function normalizeCaseNumber(raw?: string | null): string {
  if (!raw) return "";
  return raw
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[（【〔［]/g, "(")
    .replace(/[）】〕］]/g, ")")
    .replace(/\s+/g, "")
    .toUpperCase();
}

export function cleanFormerNames(list?: readonly string[] | null, primaryName?: string | null): string[] {
  const primary = primaryName?.trim() ?? "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list ?? []) {
    const t = typeof item === "string" ? item.trim() : "";
    if (!t || t === primary || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function safeDecryptClientId(cipher?: string | null): string | null {
  if (!cipher) return null;
  try {
    return normalizeIdNumber(decryptIdNumber(cipher));
  } catch {
    return normalizeIdNumber(cipher);
  }
}

function toMatterInfo(
  matter: SelectedMatterInfo,
  partyRole: PartyRole,
  partyStanding: LitigationStanding | null,
  now: Date
): MatterInfoForHit {
  // 受限命中只展示概要，不把用于内部去重和审计的主键发给客户端。
  const summary = matter.teamAccessRestricted ? matterSummary(matter) : null;
  const publicFields = summary && {
    title: summary.title, internalCode: summary.internalCode, firmCaseNo: summary.firmCaseNo, status: summary.status,
    lawyers: summary.lawyers, teams: summary.teams, clients: summary.clients, opponents: summary.opponents,
    caseNumbers: summary.caseNumbers, cause: summary.cause, intakeDate: summary.intakeDate
  };
  const activeCounsel = isActiveLegalCounsel(matter, now);
  const rawProcs = (matter as { procedures?: { caseNumber?: string | null }[] }).procedures ?? [];
  const caseNumbers = [...new Set(rawProcs.map((p) => p.caseNumber?.trim() || "").filter(Boolean))];
  return {
    summary: publicFields ?? undefined,
    restricted: matter.teamAccessRestricted,
    matterId: matter.id,
    internalCode: matter.internalCode,
    title: matter.title,
    category: matter.category,
    status: matter.status,
    intakeDate: matter.intakeDate,
    causeText: matter.cause?.name ?? matter.causeFreeText ?? null,
    ownerName: matter.owner?.name ?? null,
    partyRole,
    partyStanding,
    activeLegalCounsel: activeCounsel,
    caseNumbers,
    beyondLookback: activeCounsel
      ? false
      : isMatterBeyondLookback({ status: matter.status, closedAt: matter.closedAt ?? null, archivedAt: matter.archivedAt ?? null }, now)
  };
}



export type IntakeInfoForHit = {
  intakeId: string;
  title: string;
  category?: MatterCategory;
  status: typeof PENDING_INTAKE;
  submittedAt: Date | null;
  round: number | null;
  receivedAt: Date;
  registrantName: string | null;
  partyRole: PartyRole;
  partyStanding: LitigationStanding | null;
};

const intakeInfoSelect = {
  id: true,
  title: true,
  category: true,
  status: true,
  receivedAt: true,
  revisions: { orderBy: { round:"desc" }, take:1, select:{ submittedAt:true, round:true } },
  ownerUser: { select: { name: true } },
  createdBy: { select: { name: true } }
} as const;

type SelectedIntakeInfo = {
  id: string;
  title: string;
  category?: MatterCategory;
  status: string;
  receivedAt: Date;
  revisions?: { submittedAt:Date; round:number }[];
  ownerUser: { name: string } | null;
  createdBy: { name: string } | null;
};

function toIntakeInfo(intake: SelectedIntakeInfo, partyRole: PartyRole, partyStanding: LitigationStanding | null): IntakeInfoForHit {
  return {
    intakeId: intake.id,
    title: intake.title,
    category: intake.category,
    status: intake.status as IntakeInfoForHit["status"],
    receivedAt: intake.receivedAt,
    submittedAt: intake.revisions?.[0]?.submittedAt ?? null,
    round: intake.revisions?.[0]?.round ?? null,
    registrantName: intake.ownerUser?.name ?? intake.createdBy?.name ?? null,
    partyRole,
    partyStanding
  };
}

export type ConflictHitDraft = {
  queryIndex?: number;
  businessQuery?: QueryItem;
  hitType: "HISTORICAL_PARTY" | "IN_PROGRESS_INTAKE" | "FIRM_MEMBER";
  targetType: "Matter" | "Intake" | "User";
  targetId: string;
  matchedName: string;
  matchedField: "name" | "idNumber";
  matchedValue: string;
  matchedRatio: number;
  severity: "LOW" | "MEDIUM" | "HIGH" | "BLOCKING";
  reason: string;
  matterInfo: MatterInfoForHit | null;
  intakeInfo?: IntakeInfoForHit | null;
};

export type SameNameClient = {
  clientId: string;
  name: string;
};

export type IdMatchedClient = {
  clientId: string;
  name: string;
  idNumber: string;
};

/**
 * 所内案源归属提示（P1，2026-12-24）：检索命中与某客户档案同源时，读取该客户
 * 关联案件/在办收案的承办律师，产出「该客户已由 X 律师承办」的轻提示。
 * 原始承办信息仅作资料展示。所内协调由结构化角色匹配独立判断，不改变
 * 原有风险分级。最小披露：只给姓名与提示文案，
 * 不暴露 clientId / userId，不因预检开放客户档案正文。
 */
export type ClientOwnershipNote = {
  clientName: string;
  matchedField: "name" | "idNumber";
  ownerNames: string[];
  note: string;
};

export type ConflictCheckResult = {
  coordination?: CoordinationMatch[];
  hits: ConflictHitDraft[];
  sameNameClients: SameNameClient[];
  idMatchedClients: IdMatchedClient[];
  clientOwnershipNotes: ClientOwnershipNote[];
};

export function conflictHitKey(hit: { targetId: string; matchedField: string; matchedValue: string; matchedName: string }) {
  return JSON.stringify([hit.targetId, hit.matchedField, hit.matchedValue, hit.matchedName]);
}

export const SEV_ORDER = { LOW: 0, MEDIUM: 1, HIGH: 2, BLOCKING: 3 } as const;
const SEV_BY_ORDER = ["LOW", "MEDIUM", "HIGH", "BLOCKING"] as const;

/**
 * 同案同查询下的不同命中名称必须保留；相同命中才合并最高严重度。
 * 供 runConflictCheck 与编排层（收案检索 / 案件动态复核）合并本所成员证件级命中时共用同一口径。
 */
export function dedupAndSortHits(hits: ConflictHitDraft[]): ConflictHitDraft[] {
  const dedup = new Map<string, ConflictHitDraft>();
  for (const h of hits) {
    const key = JSON.stringify([h.queryIndex,h.targetType,conflictHitKey(h)]);
    const existing = dedup.get(key);
    if (!existing || SEV_ORDER[h.severity] > SEV_ORDER[existing.severity]) {
      dedup.set(key, h);
    }
  }
  return Array.from(dedup.values()).sort(
    (a, b) => SEV_ORDER[b.severity] - SEV_ORDER[a.severity]
  );
}

function bumpSeverity(s: ConflictHitDraft["severity"]): ConflictHitDraft["severity"] {
  return SEV_BY_ORDER[Math.min(SEV_ORDER[s] + 1, 3)];
}

/** 归一化命中降一级（第六轮体检 P2-2）：提示交律师判断，但不再直接阻断 */
function downgradeSeverity(s: ConflictHitDraft["severity"]): ConflictHitDraft["severity"] {
  return SEV_BY_ORDER[Math.max(SEV_ORDER[s] - 1, 0)];
}

export function pickSeverity(
  candidateRole: PartyRole,
  historyRole: PartyRole,
  queryCategory?: MatterCategory | null,
  targetCategory?: MatterCategory | null
): ConflictHitDraft["severity"] {
  const isCriminal = queryCategory === "CRIMINAL" || targetCategory === "CRIMINAL";
  if (
    isCriminal &&
    ((candidateRole === "CLIENT_PARTY" && historyRole === "CO_LITIGANT") ||
      (candidateRole === "CO_LITIGANT" && historyRole === "CLIENT_PARTY"))
  ) {
    return "BLOCKING";
  }
  if (candidateRole === "THIRD_PARTY" || historyRole === "THIRD_PARTY") return "MEDIUM";
  if (candidateRole === "OPPOSING_PARTY" && historyRole === "CLIENT_PARTY") return "BLOCKING";
  if (candidateRole === "CLIENT_PARTY" && historyRole === "OPPOSING_PARTY") return "HIGH";
  if (candidateRole === "OPPOSING_PARTY" && historyRole === "OPPOSING_PARTY") return "LOW";
  if (candidateRole === "CLIENT_PARTY" && historyRole === "CLIENT_PARTY") return "LOW";
  return "MEDIUM";
}

type NamedVariant = { value: string; isFormer: boolean };

function buildVariants(primary: string, formerNames?: readonly string[] | null): NamedVariant[] {
  const p = primary.trim();
  const out: NamedVariant[] = [];
  if (p) out.push({ value: p, isFormer: false });
  for (const fn of cleanFormerNames(formerNames, p)) {
    out.push({ value: fn, isFormer: true });
  }
  return out;
}

const MATCH_RANK: Record<NameMatchLevel["level"], number> = {
  EXACT: 5,
  NORMALIZED_EQUAL: 4,
  NORMALIZED_CONTAINS: 3,
  CORE_BRAND_EQUAL: 2,
  CONTAINS: 1
};

function bestVariantMatch(
  qVariants: NamedVariant[],
  sVariants: NamedVariant[],
  opts?: { skipPrimaryExact?: boolean; onlyExact?: boolean }
): { match: NameMatchLevel; qv: NamedVariant; sv: NamedVariant } | null {
  let best: { match: NameMatchLevel; qv: NamedVariant; sv: NamedVariant; score: number } | null = null;
  for (const qv of qVariants) {
    for (const sv of sVariants) {
      if (opts?.skipPrimaryExact && qv.value === sv.value) continue;
      const m = nameMatchLevel(qv.value, sv.value);
      if (!m) continue;
      if (opts?.onlyExact && m.level !== "EXACT") continue;
      const formerBonus = !qv.isFormer && !sv.isFormer ? 0.01 : 0;
      const score = MATCH_RANK[m.level] * 10 + m.ratio + formerBonus;
      if (!best || score > best.score) {
        best = { match: m, qv, sv, score };
      }
    }
  }
  return best ? { match: best.match, qv: best.qv, sv: best.sv } : null;
}

function formatNameMatchText(match: NameMatchLevel, qv: NamedVariant, sv: NamedVariant, intakeStyle = false): string {
  const core =
    match.level === "EXACT"
      ? "同名"
      : match.level === "NORMALIZED_EQUAL"
        ? intakeStyle
          ? "名称归一化相同，请人工核对"
          : "名称归一化匹配，请人工核对"
        : match.level === "NORMALIZED_CONTAINS"
          ? "名称归一化匹配，请人工核对"
          : match.level === "CORE_BRAND_EQUAL"
            ? `核心商号相同（「${match.coreBrand}」），请核对是否为关联或更名企业`
            : "名称相似";
  if (!qv.isFormer && !sv.isFormer) return core;
  if (!qv.isFormer && sv.isFormer) {
    return match.level === "EXACT"
      ? `曾用名「${sv.value}」一致（企业历史更名）`
      : `曾用名「${sv.value}」${core}`;
  }
  if (qv.isFormer && !sv.isFormer) {
    return `以曾用名「${qv.value}」匹配（${core}）`;
  }
  return `曾用名「${qv.value} / ${sv.value}」匹配（${core}）`;
}

function scoreNameMatch(
  base: ConflictHitDraft["severity"],
  match: NameMatchLevel,
  activeCounselAdverse = false
): ConflictHitDraft["severity"] {
  // 在期常年法律顾问客户作对方：任何名称形态命中（原文/归一/包含）都不得降级，保持阻塞
  if (activeCounselAdverse) return base;
  if (match.level === "EXACT") return base;
  if (match.level === "NORMALIZED_EQUAL") return downgradeSeverity(base);
  if (match.level === "NORMALIZED_CONTAINS") return downgradeSeverity(base);
  if (match.level === "CORE_BRAND_EQUAL") return SEV_ORDER[base] >= SEV_ORDER.HIGH ? "MEDIUM" : "LOW";
  return "LOW";
}

/**
 * 与已落库的检索记录比对：是否存在新增命中，或同一命中严重度上升。
 * 严重度下降或提示文案变化（如原案件已结案满一年）不算新增——降级不应逼律师重新检索；
 * 新增命中或升级必须重新复核。
 */
export function hasNewOrEscalatedHits(
  previous: { targetId: string; matchedField: string; matchedValue: string; matchedName: string; severity: string }[],
  fresh: ConflictHitDraft[]
): boolean {
  const prev = new Map(previous.map((h) => [conflictHitKey(h), SEV_ORDER[h.severity as keyof typeof SEV_ORDER]]));
  return fresh.some((h) => {
    const before = prev.get(conflictHitKey(h));
    return before === undefined || SEV_ORDER[h.severity] > before;
  });
}

type DiscoveredBridge = {
  query: QueryItem;
  queryDisplayName: string;
  normCode: string | null;
  idBlind: string | null;
  anchorName: string;
};

export type RunConflictCheckOptions = {
  excludeIntakeId?: string;
  preserveSubmissionOrder?: boolean;
  excludeMatterId?: string;
  category?: MatterCategory | null;
  caseNumbers?: string[];
  db?: Prisma.TransactionClient;
  now?: Date;
};

/** excludeIntakeId：收案发起的正式检索须排除该收案自身的当事人；now：回溯窗口的基准时刻（测试可注入） */
export async function runConflictCheck(
  queries: QueryItem[],
  options: RunConflictCheckOptions = {}
): Promise<ConflictCheckResult> {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const hits: ConflictHitDraft[] = [];
  const later = options.preserveSubmissionOrder && options.excludeIntakeId
    ? await laterReviewedIntakes(db,options.excludeIntakeId) : [];
  const intakeScope = pendingIntakeWhere(options.excludeIntakeId,later);
  const sameNameClients = new Map<string, SameNameClient>();
  const idMatchedClients = new Map<string, IdMatchedClient>();
  // 所内案源归属提示：按 clientId 去重累积承办律师，证件命中优先于名称命中
  const ownershipNotes = new Map<string, { clientName: string; matchedField: "name" | "idNumber"; ownerNames: Set<string> }>();
  // 同统一社会信用代码跨记录异名二跳串联
  const discoveredBridges: DiscoveredBridge[] = [];
  const bridgeSeen = new Set<string>();
  // 同案攻守倒置识别：同一历史案件在本次检索中既命中「对方→历史委托方」又命中「委托方→历史对方」
  const clientHitMatters = new Set<string>();
  const opponentHitMatters = new Set<string>();
  const intakeClientHitIds = new Set<string>();
  const intakeOpponentHitIds = new Set<string>();

  function recordRoleFlipSignal(targetType: "Matter" | "Intake", targetId: string, qRole: PartyRole, hRole: PartyRole, strong: boolean) {
    if (!strong) return;
    if (targetType === "Matter") {
      if (qRole === "OPPOSING_PARTY" && hRole === "CLIENT_PARTY") clientHitMatters.add(targetId);
      if (qRole === "CLIENT_PARTY" && hRole === "OPPOSING_PARTY") opponentHitMatters.add(targetId);
    } else {
      if (qRole === "OPPOSING_PARTY" && hRole === "CLIENT_PARTY") intakeClientHitIds.add(targetId);
      if (qRole === "CLIENT_PARTY" && hRole === "OPPOSING_PARTY") intakeOpponentHitIds.add(targetId);
    }
  }

  function addBridge(q: QueryItem, displayName: string, normCode: string | null, idBlind: string | null, anchorName: string) {
    if (!displayName || (!normCode && !idBlind)) return;
    const key = `${q.queryIndex ?? ""}|${q.role}|${displayName}|${normCode ?? ""}|${idBlind ?? ""}`;
    if (bridgeSeen.has(key)) return;
    bridgeSeen.add(key);
    discoveredBridges.push({ query: q, queryDisplayName: displayName, normCode, idBlind, anchorName });
  }

  for (const q of queries) {
    const firstHit = hits.length;
    const name = q.name.trim();
    const idNumber = q.idNumber?.trim() || null;
    const legalRep = q.legalRep?.trim() || null;
    const qVariants = buildVariants(name, q.formerNames);
    const allQueryNames = qVariants.map((v) => v.value);
    const displayValue = name || allQueryNames[0] || "";
    if (allQueryNames.length === 0 && !idNumber && !legalRep) continue;

    // ============ 历史案件 Party 匹配 ============
    const partyWhere: Prisma.PartyWhereInput[] = [];
    if (allQueryNames.length === 1) {
      partyWhere.push({ name: allQueryNames[0] });
    } else if (allQueryNames.length > 1) {
      partyWhere.push({ name: { in: allQueryNames } });
    }
    if (allQueryNames.length > 0) {
      partyWhere.push({ formerNames: { hasSome: allQueryNames } });
      partyWhere.push({ legalRep: allQueryNames.length === 1 ? allQueryNames[0] : { in: allQueryNames } });
    }
    if (legalRep) {
      partyWhere.push({ name: legalRep }, { legalRep });
    }
    const normId = idNumber ? normalizeIdNumber(idNumber) : null;
    if (idNumber) {
      partyWhere.push({ idNumber }, { enterpriseSocialCode: idNumber });
      if (normId && normId !== idNumber) partyWhere.push({ idNumber: normId }, { enterpriseSocialCode: normId });
    }
    if (partyWhere.length === 0) continue;
    const idBlind = idNumber ? blindIdNumber(normalizeIdNumber(idNumber) ?? idNumber) : null;

    const partiesExact = await db.party.findMany({
      where: {
        OR: partyWhere,
        matterId: { not: null },
        matter: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) }
      },
      select: {
        id: true,
        name: true,
        formerNames: true,
        legalRep: true,
        idNumber: true,
        enterpriseSocialCode: true,
        role: true,
        standing: true,
        matter: {
          select: matterInfoSelect
        }
      }
    });

    for (const p of partiesExact) {
      if (!p.matter) continue;
      const matterInfo = toMatterInfo(p.matter, p.role, p.standing, now);
      const counselAdverse = Boolean(matterInfo.activeLegalCounsel && q.role === "OPPOSING_PARTY" && p.role === "CLIENT_PARTY");
      const counselTag = counselAdverse ? "（在期常年法律顾问客户）" : "";

      // 身份证 / 信用代码一致 → 在基础严重度上升 1 级
      const pNormCode = normalizeIdNumber(p.enterpriseSocialCode || p.idNumber);
      if (idNumber && (p.idNumber === idNumber || p.enterpriseSocialCode === idNumber || (normId && (p.idNumber === normId || p.enterpriseSocialCode === normId)))) {
        const base = pickSeverity(q.role, p.role, options.category, p.matter.category);
        const sev = bumpSeverity(base);
        const renamedSuffix =
          displayValue && normalizeOrgName(p.name) !== normalizeOrgName(displayValue)
            ? `（历史登记名为「${p.name}」，企业/主体名称已变更）`
            : "";
        recordRoleFlipSignal("Matter", p.matter.id, q.role, p.role, true);
        hits.push({
        businessQuery: q,
          hitType: "HISTORICAL_PARTY",
          targetType: "Matter",
          targetId: p.matter.id,
          matchedName: p.name,
          matchedField: "idNumber",
          matchedValue: idNumber,
          matchedRatio: 1,
          severity: sev,
          reason: `身份证 / 信用代码与案件「${p.matter.internalCode}」中 ${roleLabel(p.role)}「${p.name}」一致${renamedSuffix}${counselTag}`,
          matterInfo
        });
      }

      const sVariants = buildVariants(p.name, (p as { formerNames?: string[] }).formerNames);
      const exactPair = bestVariantMatch(qVariants, sVariants, { onlyExact: true });
      if (exactPair && displayValue) {
        const base = pickSeverity(q.role, p.role, options.category, p.matter.category);
        const sev = scoreNameMatch(base, exactPair.match, counselAdverse);
        const what = formatNameMatchText(exactPair.match, exactPair.qv, exactPair.sv);
        recordRoleFlipSignal("Matter", p.matter.id, q.role, p.role, true);
        if (!idNumber && pNormCode) {
          addBridge(q, displayValue, pNormCode, blindIdNumber(pNormCode), p.name);
        }
        hits.push({
        businessQuery: q,
          hitType: "HISTORICAL_PARTY",
          targetType: "Matter",
          targetId: p.matter.id,
          matchedName: p.name,
          matchedField: "name",
          matchedValue: displayValue,
          matchedRatio: 1,
          severity: sev,
          reason: `与案件「${p.matter.internalCode}」中 ${roleLabel(p.role)}「${p.name}」${what}${counselTag}`,
          matterInfo
        });
      }

      // 法定代表人交叉关联提示（MEDIUM）
      const pLegalRep = (p as { legalRep?: string | null }).legalRep?.trim() || null;
      if (!exactPair && pLegalRep && allQueryNames.includes(pLegalRep) && displayValue) {
        hits.push({
          hitType: "HISTORICAL_PARTY",
          targetType: "Matter",
          targetId: p.matter.id,
          matchedName: p.name,
          matchedField: "name",
          matchedValue: displayValue,
          matchedRatio: 1,
          severity: "MEDIUM",
          reason: `与案件「${p.matter.internalCode}」中 ${roleLabel(p.role)}「${p.name}」的法定代表人「${pLegalRep}」同名，请核实关联或利害关系`,
          matterInfo
        });
      } else if (!exactPair && legalRep && (p.name === legalRep || pLegalRep === legalRep)) {
        hits.push({
          hitType: "HISTORICAL_PARTY",
          targetType: "Matter",
          targetId: p.matter.id,
          matchedName: p.name,
          matchedField: "name",
          matchedValue: displayValue || legalRep,
          matchedRatio: 1,
          severity: "MEDIUM",
          reason: `本次${roleLabel(q.role)}的法定代表人「${legalRep}」与案件「${p.matter.internalCode}」中 ${roleLabel(p.role)}「${p.name}」${p.name === legalRep ? "同名" : "法定代表人同名"}，请核实控制或关联关系`,
          matterInfo
        });
      }
    }

    // Party 姓名模糊与归一化匹配（含曾用名与省市核心商号）
    const probes = [...new Set(allQueryNames.flatMap((n) => buildNameProbes(n)))];
    const normalizedPartyIds = allQueryNames.length
      ? await normalizedCandidateIds(
          db,
          allQueryNames,
          Prisma.sql`"Party" x JOIN "Matter" m ON m.id = x."matterId" WHERE x."matterId" IS NOT NULL AND m."deletedAt" IS NULL${options.excludeMatterId ? Prisma.sql` AND m.id <> ${options.excludeMatterId}` : Prisma.empty}`
        )
      : [];
    const normalizedClientIds = allQueryNames.length
      ? await normalizedCandidateIds(db, allQueryNames, Prisma.sql`"Client" x WHERE x."deletedAt" IS NULL`)
      : [];
    if (probes.length > 0 || normalizedPartyIds.length > 0) {
      const partiesFuzzy = await db.party.findMany({
        where: {
          matterId: { not: null },
          matter: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) },
          OR: [
            ...probes.map((p) => ({ name: { contains: p, mode: "insensitive" as const } })),
            ...(normalizedPartyIds.length ? [{ id: { in: normalizedPartyIds } }] : [])
          ],
          ...(allQueryNames.length === 1 ? { NOT: { name: allQueryNames[0] } } : {})
        },
        select: {
          id: true,
          name: true,
          formerNames: true,
          idNumber: true,
          enterpriseSocialCode: true,
          role: true,
          standing: true,
          matter: {
            select: matterInfoSelect
          }
        }
      });
      for (const p of partiesFuzzy) {
        if (!p.matter || !displayValue) continue;
        const sVariants = buildVariants(p.name, (p as { formerNames?: string[] }).formerNames);
        const pair = bestVariantMatch(qVariants, sVariants, { skipPrimaryExact: true });
        if (!pair || pair.match.level === "EXACT") continue;
        const matterInfo = toMatterInfo(p.matter, p.role, p.standing, now);
        const counselAdverse = Boolean(matterInfo.activeLegalCounsel && q.role === "OPPOSING_PARTY" && p.role === "CLIENT_PARTY");
        const counselTag = counselAdverse ? "（在期常年法律顾问客户）" : "";
        const base = pickSeverity(q.role, p.role, options.category, p.matter.category);
        const sev = scoreNameMatch(base, pair.match, counselAdverse);
        const what = formatNameMatchText(pair.match, pair.qv, pair.sv);
        if (pair.match.level === "NORMALIZED_EQUAL") {
          recordRoleFlipSignal("Matter", p.matter.id, q.role, p.role, true);
          const pNormCode = normalizeIdNumber((p as { enterpriseSocialCode?: string | null }).enterpriseSocialCode || (p as { idNumber?: string | null }).idNumber);
          if (!idNumber && pNormCode) {
            addBridge(q, displayValue, pNormCode, blindIdNumber(pNormCode), p.name);
          }
        }
        hits.push({
        businessQuery: q,
          hitType: "HISTORICAL_PARTY",
          targetType: "Matter",
          targetId: p.matter.id,
          matchedName: p.name,
          matchedField: "name",
          matchedValue: displayValue,
          matchedRatio: pair.match.ratio,
          severity: sev,
          reason: `与案件「${p.matter.internalCode}」中 ${roleLabel(p.role)}「${p.name}」${what}${counselTag}`,
          matterInfo
        });
      }
    }

    // ============ 在办收案（尚未转为案件）============
    await collectIntakeHits(
      hits,
      q,
      qVariants,
      displayValue,
      idNumber,
      legalRep,
      options.category,
      options.excludeIntakeId,
      intakeScope,
      db,
      normalizedClientIds,
      recordRoleFlipSignal,
      addBridge
    );

    // ============ v0.43: 客户档案 → 关联案件 检索（修复漏报）============
    const clientWhere: Prisma.ClientWhereInput[] = [];
    if (allQueryNames.length === 1) {
      clientWhere.push({ name: allQueryNames[0] });
    } else if (allQueryNames.length > 1) {
      clientWhere.push({ name: { in: allQueryNames } });
    }
    if (allQueryNames.length > 0) {
      clientWhere.push({ formerNames: { hasSome: allQueryNames } });
      clientWhere.push({ legalRep: allQueryNames.length === 1 ? allQueryNames[0] : { in: allQueryNames } });
    }
    if (legalRep) {
      clientWhere.push({ name: legalRep }, { legalRep });
    }
    if (idBlind) clientWhere.push({ idNumberBlind: idBlind });
    for (const p of probes) clientWhere.push({ name: { contains: p, mode: "insensitive" } });
    if (normalizedClientIds.length) clientWhere.push({ id: { in: normalizedClientIds } });

    if (clientWhere.length > 0) {
      const clients = await db.client.findMany({
        where: { deletedAt: null, OR: clientWhere },
        select: {
          id: true,
          name: true,
          formerNames: true,
          legalRep: true,
          idNumber: true,
          idNumberBlind: true,
          matters: { where: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) }, select: matterInfoSelect },
          matterLinks: {
            where: { matter: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) } },
            select: { matter: { select: matterInfoSelect } }
          },
          intakes: { where: intakeScope, select: { ownerUser: { select: { name: true } } } }
        }
      });

      for (const c of clients) {
        const matters = [...c.matters, ...c.matterLinks.map((l) => l.matter)].filter(
          (m, i, arr) => arr.findIndex((x) => x.id === m.id) === i
        );

        const idHit = !!(idBlind && c.idNumberBlind === idBlind);
        const sVariants = buildVariants(c.name, (c as { formerNames?: string[] }).formerNames);
        const pair = qVariants.length ? bestVariantMatch(qVariants, sVariants) : null;
        const cLegalRep = (c as { legalRep?: string | null }).legalRep?.trim() || null;

        if (!idNumber && pair && (pair.match.level === "EXACT" || pair.match.level === "NORMALIZED_EQUAL")) {
          const cNorm = safeDecryptClientId((c as { idNumber?: string | null }).idNumber);
          const cBlind = c.idNumberBlind || (cNorm ? blindIdNumber(cNorm) : null);
          if (cNorm || cBlind) addBridge(q, displayValue, cNorm, cBlind, c.name);
        }

        const ownershipField: "name" | "idNumber" | null = idHit ? "idNumber" : pair ? "name" : null;
        if (ownershipField) {
          const ownerNames = new Set<string>();
          for (const m of matters) {
            const activeCounsel = isActiveLegalCounsel(m, now);
            const beyond = !activeCounsel && isMatterBeyondLookback({ status: m.status, closedAt: m.closedAt ?? null, archivedAt: m.archivedAt ?? null }, now);
            if (m.owner?.name && !beyond) ownerNames.add(m.owner.name);
          }
          for (const it of c.intakes ?? []) if (it.ownerUser?.name) ownerNames.add(it.ownerUser.name);
          if (ownerNames.size > 0) {
            const prev = ownershipNotes.get(c.id);
            if (prev) {
              for (const n of ownerNames) prev.ownerNames.add(n);
              if (ownershipField === "idNumber") prev.matchedField = "idNumber";
            } else {
              ownershipNotes.set(c.id, { clientName: c.name, matchedField: ownershipField, ownerNames });
            }
          }
        }

        for (const m of matters) {
          const matterInfo = toMatterInfo(m, "CLIENT_PARTY", null, now);
          const counselAdverse = Boolean(matterInfo.activeLegalCounsel && q.role === "OPPOSING_PARTY");
          const counselTag = counselAdverse ? "（在期常年法律顾问客户）" : "";

          if (idHit) {
            const sev = bumpSeverity(pickSeverity(q.role, "CLIENT_PARTY", options.category, m.category));
            const renamedSuffix =
              displayValue && normalizeOrgName(c.name) !== normalizeOrgName(displayValue)
                ? `（档案登记名为「${c.name}」，企业/主体名称已变更）`
                : "";
            recordRoleFlipSignal("Matter", m.id, q.role, "CLIENT_PARTY", true);
            hits.push({
            businessQuery: q,
              hitType: "HISTORICAL_PARTY",
              targetType: "Matter",
              targetId: m.id,
              matchedName: c.name,
              matchedField: "idNumber",
              matchedValue: idNumber!,
              matchedRatio: 1,
              severity: sev,
              reason: `身份证 / 信用代码与案件「${m.internalCode}」的委托方「${c.name}」一致${renamedSuffix}${counselTag}`,
              matterInfo
            });
          }
          if (pair && displayValue) {
            const base = pickSeverity(q.role, "CLIENT_PARTY", options.category, m.category);
            const sev = scoreNameMatch(base, pair.match, counselAdverse);
            const what = formatNameMatchText(pair.match, pair.qv, pair.sv);
            if (pair.match.level === "EXACT" || pair.match.level === "NORMALIZED_EQUAL") {
              recordRoleFlipSignal("Matter", m.id, q.role, "CLIENT_PARTY", true);
            }
            hits.push({
            businessQuery: q,
              hitType: "HISTORICAL_PARTY",
              targetType: "Matter",
              targetId: m.id,
              matchedName: c.name,
              matchedField: "name",
              matchedValue: displayValue,
              matchedRatio: pair.match.ratio,
              severity: sev,
              reason: `与案件「${m.internalCode}」的委托方「${c.name}」${what}${counselTag}`,
              matterInfo
            });
          } else if (cLegalRep && allQueryNames.includes(cLegalRep) && displayValue) {
            hits.push({
              hitType: "HISTORICAL_PARTY",
              targetType: "Matter",
              targetId: m.id,
              matchedName: c.name,
              matchedField: "name",
              matchedValue: displayValue,
              matchedRatio: 1,
              severity: "MEDIUM",
              reason: `与案件「${m.internalCode}」的委托方「${c.name}」的法定代表人「${cLegalRep}」同名，请核实关联或利害关系`,
              matterInfo
            });
          } else if (legalRep && (c.name === legalRep || cLegalRep === legalRep)) {
            hits.push({
              hitType: "HISTORICAL_PARTY",
              targetType: "Matter",
              targetId: m.id,
              matchedName: c.name,
              matchedField: "name",
              matchedValue: displayValue || legalRep,
              matchedRatio: 1,
              severity: "MEDIUM",
              reason: `本次${roleLabel(q.role)}的法定代表人「${legalRep}」与案件「${m.internalCode}」的委托方「${c.name}」${c.name === legalRep ? "同名" : "法定代表人同名"}，请核实控制或关联关系`,
              matterInfo
            });
          }
        }
      }
    }
    if (q.queryIndex !== undefined) {
      for (let i=firstHit; i<hits.length; i++) hits[i].queryIndex=q.queryIndex;
    }
  }

  // ============ 二跳串联：同统一社会信用代码跨记录历史更名穿透 ============
  if (discoveredBridges.length > 0) {
    await collectBridgedIdentityHits(
      hits,
      discoveredBridges,
      options,
      intakeScope,
      db,
      now,
      recordRoleFlipSignal
    );
  }

  // 识别同案攻守倒置或关联原审法院案号（《律师执业行为规范》第 51 条第 7 项：同一案件后续程序终身禁反戈，不受 1 年回溯豁免）
  const queriedCaseNos = new Set((options.caseNumbers ?? []).map(normalizeCaseNumber).filter(Boolean));
  for (const h of hits) {
    if (h.targetType === "Matter" && h.matterInfo) {
      const mId = h.targetId;
      const roleFlipped = clientHitMatters.has(mId) && opponentHitMatters.has(mId);
      const caseNoLinked =
        queriedCaseNos.size > 0 &&
        clientHitMatters.has(mId) &&
        (h.matterInfo.caseNumbers ?? []).some((cn) => queriedCaseNos.has(normalizeCaseNumber(cn)));
      if (roleFlipped || caseNoLinked) {
        const wasBeyond = h.matterInfo.beyondLookback;
        h.matterInfo.sameDisputeFlip = true;
        h.matterInfo.beyondLookback = false;
        if (SEV_ORDER[h.severity] >= SEV_ORDER.HIGH) {
          const suffix = wasBeyond
            ? "（双方攻守倒置或原审案号关联，疑似同一案件后续程序反戈原委托人，不受一年回溯期豁免）"
            : "（双方攻守倒置或案号关联，疑似同一案件）";
          if (!h.reason.includes("疑似同一案件")) h.reason = `${h.reason}${suffix}`;
        }
      }
    } else if (h.targetType === "Intake") {
      if (intakeClientHitIds.has(h.targetId) && intakeOpponentHitIds.has(h.targetId) && SEV_ORDER[h.severity] >= SEV_ORDER.HIGH) {
        if (!h.reason.includes("疑似同一案件")) {
          h.reason = `${h.reason}（双方与在办收案攻守倒置，疑似同一案件同时代理双方）`;
        }
      }
    }
  }

  // 回溯窗口：结案或归档满一年的案件命中降为提示级（MEDIUM），仍展示但不再触发放行门禁
  for (const h of hits) {
    if (!h.matterInfo?.beyondLookback || SEV_ORDER[h.severity] <= SEV_ORDER.MEDIUM) continue;
    h.severity = "MEDIUM";
    h.reason = `${h.reason}（该案已结案或归档满一年，不受原案件限制）`;
  }

  for (const hit of hits) {
    const info=hit.intakeInfo;
    if (!info) continue;
    const when=info.submittedAt ? formatDateTime(info.submittedAt) + " 送审（第" + info.round + "轮）" : "送审时间未记录";
    hit.reason += " · 在先收案待审批 · " + when;
  }
  const coordination = collectMatches(hits);
  for (const hit of hits) delete hit.businessQuery;
  const sortedHits = dedupAndSortHits(hits);

  return {
    hits: sortedHits,
    coordination,
    sameNameClients: Array.from(sameNameClients.values()),
    idMatchedClients: Array.from(idMatchedClients.values()),
    clientOwnershipNotes: Array.from(ownershipNotes.values()).map((n) => {
      const ownerNames = Array.from(n.ownerNames);
      return {
        clientName: n.clientName,
        matchedField: n.matchedField,
        ownerNames,
        note: `客户「${n.clientName}」已由 ${ownerNames.join("、")} 律师承办，请核对承办关系及代理立场。`
      };
    })
  };
}

async function collectBridgedIdentityHits(
  hits: ConflictHitDraft[],
  bridges: DiscoveredBridge[],
  options: RunConflictCheckOptions,
  intakeScope: Prisma.IntakeWhereInput,
  db: Prisma.TransactionClient,
  now: Date,
  recordRoleFlipSignal: (targetType: "Matter" | "Intake", targetId: string, qRole: PartyRole, hRole: PartyRole, strong: boolean) => void
) {
  const codes = [...new Set(bridges.map((b) => b.normCode).filter((x): x is string => Boolean(x)))];
  const blinds = [...new Set(bridges.map((b) => b.idBlind).filter((x): x is string => Boolean(x)))];

  const [matterParties, intakeParties, bridgedClients] = await Promise.all([
    codes.length > 0
      ? db.party.findMany({
          where: {
            matterId: { not: null },
            matter: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) },
            OR: [{ enterpriseSocialCode: { in: codes } }, { idNumber: { in: codes } }]
          },
          select: {
            id: true,
            name: true,
            idNumber: true,
            enterpriseSocialCode: true,
            role: true,
            standing: true,
            matter: { select: matterInfoSelect }
          }
        })
      : Promise.resolve([]),
    codes.length > 0
      ? db.party.findMany({
          where: {
            intakeId: { not: null },
            intake: intakeScope,
            OR: [{ enterpriseSocialCode: { in: codes } }, { idNumber: { in: codes } }]
          },
          select: {
            id: true,
            name: true,
            idNumber: true,
            enterpriseSocialCode: true,
            role: true,
            standing: true,
            intake: { select: intakeInfoSelect }
          }
        })
      : Promise.resolve([]),
    blinds.length > 0
      ? db.client.findMany({
          where: { deletedAt: null, idNumberBlind: { in: blinds } },
          select: {
            id: true,
            name: true,
            idNumberBlind: true,
            matters: { where: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) }, select: matterInfoSelect },
            matterLinks: {
              where: { matter: { deletedAt: null, ...(options.excludeMatterId ? { id: { not: options.excludeMatterId } } : {}) } },
              select: { matter: { select: matterInfoSelect } }
            },
            intakes: {
              where: intakeScope,
              select: intakeInfoSelect
            }
          }
        })
      : Promise.resolve([])
  ]);

  // 同一在办收案已由 Party 同码命中时，避免 Client 档案回查重复产出同一更名命中
  const bridgedIntakeCodeKeys = new Set<string>();
  for (const b of bridges) {
    const firstHit = hits.length;
    for (const p of matterParties) {
      if (!p.matter) continue;
      const pCode = normalizeIdNumber(p.enterpriseSocialCode || p.idNumber);
      if (!b.normCode || pCode !== b.normCode) continue;
      if (p.name === b.anchorName) continue;
      const matterInfo = toMatterInfo(p.matter, p.role, p.standing, now);
      const counselAdverse = Boolean(matterInfo.activeLegalCounsel && b.query.role === "OPPOSING_PARTY" && p.role === "CLIENT_PARTY");
      const counselTag = counselAdverse ? "（在期常年法律顾问客户）" : "";
      const sev = counselAdverse ? "BLOCKING" : pickSeverity(b.query.role, p.role, options.category, p.matter.category);
      recordRoleFlipSignal("Matter", p.matter.id, b.query.role, p.role, true);
      hits.push({
      businessQuery: b.query,
        hitType: "HISTORICAL_PARTY",
        targetType: "Matter",
        targetId: p.matter.id,
        matchedName: p.name,
        matchedField: "name",
        matchedValue: b.queryDisplayName,
        matchedRatio: 1,
        severity: sev,
        reason: `与案件「${p.matter.internalCode}」中 ${roleLabel(p.role)}「${p.name}」同一统一社会信用代码/证件更名关联（经「${b.anchorName}」同码串联），请核对${counselTag}`,
        matterInfo
      });
    }

    for (const p of intakeParties) {
      if (p.intake?.status !== PENDING_INTAKE) continue;
      const pCode = normalizeIdNumber(p.enterpriseSocialCode || p.idNumber);
      if (!b.normCode || pCode !== b.normCode) continue;
      if (p.name === b.anchorName) continue;
      const sev = pickSeverity(b.query.role, p.role, options.category, p.intake.category);
      recordRoleFlipSignal("Intake", p.intake.id, b.query.role, p.role, true);
      bridgedIntakeCodeKeys.add(`${b.query.queryIndex ?? ""}|${p.intake.id}|${b.normCode}`);
      hits.push({
      businessQuery: b.query,
        hitType: "IN_PROGRESS_INTAKE",
        targetType: "Intake",
        targetId: p.intake.id,
        matchedName: p.name,
        matchedField: "name",
        matchedValue: b.queryDisplayName,
        matchedRatio: 1,
        severity: sev,
        reason: `与在办收案「${p.intake.title}」中 ${roleLabel(p.role)}「${p.name}」同一统一社会信用代码/证件更名关联（经「${b.anchorName}」同码串联），请核对`,
        matterInfo: null,
        intakeInfo: toIntakeInfo(p.intake, p.role, p.standing)
      });
    }

    for (const c of bridgedClients) {
      if (!b.idBlind || c.idNumberBlind !== b.idBlind) continue;
      if (c.name === b.anchorName) continue;
      const matters = [...c.matters, ...c.matterLinks.map((l) => l.matter)].filter(
        (m, i, arr) => arr.findIndex((x) => x.id === m.id) === i
      );
      for (const m of matters) {
        const matterInfo = toMatterInfo(m, "CLIENT_PARTY", null, now);
        const counselAdverse = Boolean(matterInfo.activeLegalCounsel && b.query.role === "OPPOSING_PARTY");
        const counselTag = counselAdverse ? "（在期常年法律顾问客户）" : "";
        const sev = counselAdverse ? "BLOCKING" : pickSeverity(b.query.role, "CLIENT_PARTY", options.category, m.category);
        recordRoleFlipSignal("Matter", m.id, b.query.role, "CLIENT_PARTY", true);
        hits.push({
        businessQuery: b.query,
          hitType: "HISTORICAL_PARTY",
          targetType: "Matter",
          targetId: m.id,
          matchedName: c.name,
          matchedField: "name",
          matchedValue: b.queryDisplayName,
          matchedRatio: 1,
          severity: sev,
          reason: `与案件「${m.internalCode}」的委托方「${c.name}」同一统一社会信用代码/证件更名关联（经「${b.anchorName}」同码串联），请核对${counselTag}`,
          matterInfo
        });
      }
      for (const intake of c.intakes ?? []) {
        if (intake.status !== PENDING_INTAKE) continue;
        if (bridgedIntakeCodeKeys.has(`${b.query.queryIndex ?? ""}|${intake.id}|${b.normCode}`)) continue;
        const sev = pickSeverity(b.query.role, "CLIENT_PARTY", options.category, intake.category);
        recordRoleFlipSignal("Intake", intake.id, b.query.role, "CLIENT_PARTY", true);
        hits.push({
        businessQuery: b.query,
          hitType: "IN_PROGRESS_INTAKE",
          targetType: "Intake",
          targetId: intake.id,
          matchedName: c.name,
          matchedField: "name",
          matchedValue: b.queryDisplayName,
          matchedRatio: 1,
          severity: sev,
          reason: `与在办收案「${intake.title}」中 委托方「${c.name}」同一统一社会信用代码/证件更名关联（经「${b.anchorName}」同码串联），请核对`,
          matterInfo: null,
          intakeInfo: toIntakeInfo(intake, "CLIENT_PARTY", null)
        });
      }
    }
    if (b.query.queryIndex !== undefined) {
      for (let i=firstHit; i<hits.length; i++) hits[i].queryIndex=b.query.queryIndex;
    }
  }
}

async function collectIntakeHits(
  hits: ConflictHitDraft[],
  q: QueryItem,
  qVariants: NamedVariant[],
  displayValue: string,
  idNumber: string | null,
  legalRep: string | null,
  queryCategory: MatterCategory | null | undefined,
  excludeIntakeId: string | undefined,
  intakeScope: Prisma.IntakeWhereInput,
  db: Prisma.TransactionClient,
  normalizedClientIds: string[],
  recordRoleFlipSignal: (targetType: "Matter" | "Intake", targetId: string, qRole: PartyRole, hRole: PartyRole, strong: boolean) => void,
  addBridge: (q: QueryItem, displayName: string, normCode: string | null, idBlind: string | null, anchorName: string) => void
) {
  const allQueryNames = qVariants.map((v) => v.value);

  const normId = idNumber ? normalizeIdNumber(idNumber) : null;
  const exactOr: Prisma.PartyWhereInput[] = [];
  if (allQueryNames.length === 1) exactOr.push({ name: allQueryNames[0] });
  else if (allQueryNames.length > 1) exactOr.push({ name: { in: allQueryNames } });
  if (allQueryNames.length > 0) {
    exactOr.push({ formerNames: { hasSome: allQueryNames } });
    exactOr.push({ legalRep: allQueryNames.length === 1 ? allQueryNames[0] : { in: allQueryNames } });
  }
  if (legalRep) {
    exactOr.push({ name: legalRep }, { legalRep });
  }
  if (idNumber) {
    exactOr.push({ idNumber }, { enterpriseSocialCode: idNumber });
    if (normId && normId !== idNumber) exactOr.push({ idNumber: normId }, { enterpriseSocialCode: normId });
  }
  const probes = [...new Set(allQueryNames.flatMap((n) => buildNameProbes(n)))];
  const normalizedIntakePartyIds = allQueryNames.length
    ? await normalizedCandidateIds(
        db,
        allQueryNames,
        Prisma.sql`"Party" x JOIN "Intake" i ON i.id = x."intakeId" WHERE x."intakeId" IS NOT NULL AND i.status::text = ${PENDING_INTAKE}${excludeIntakeId ? Prisma.sql` AND i.id <> ${excludeIntakeId}` : Prisma.empty}`
      )
    : [];
  const fuzzyOr: Prisma.PartyWhereInput[] = [
    ...probes.map((p) => ({ name: { contains: p, mode: "insensitive" as const } })),
    ...(normalizedIntakePartyIds.length ? [{ id: { in: normalizedIntakePartyIds } }] : [])
  ];
  if (exactOr.length || fuzzyOr.length) {
    const baseSelect = {
      id: true,
      name: true,
      formerNames: true,
      legalRep: true,
      idNumber: true,
      enterpriseSocialCode: true,
      role: true,
      standing: true,
      intake: { select: intakeInfoSelect }
    } as const;
    const parties = [
      ...(exactOr.length ? await db.party.findMany({ where: { intakeId: { not: null }, intake: intakeScope, OR: exactOr }, select: baseSelect }) : []),
      ...(fuzzyOr.length
        ? await db.party.findMany({
            where: {
              intakeId: { not: null },
              intake: intakeScope,
              OR: fuzzyOr,
              ...(allQueryNames.length === 1 ? { NOT: [{ name: allQueryNames[0] }] } : {})
            },
            select: baseSelect
          })
        : [])
    ];
    const seen = new Set<string>();
    for (const p of parties) {
      if (p.intake?.status !== PENDING_INTAKE || seen.has(p.id)) continue;
      seen.add(p.id);
      const base = pickSeverity(q.role, p.role, queryCategory, p.intake.category);
      const pNormCode = normalizeIdNumber(p.enterpriseSocialCode || p.idNumber);
      const idMatched = !!(idNumber && (p.idNumber === idNumber || p.enterpriseSocialCode === idNumber || (normId && (p.idNumber === normId || p.enterpriseSocialCode === normId))));
      if (idMatched) {
        recordRoleFlipSignal("Intake", p.intake.id, q.role, p.role, true);
        const renamedSuffix =
          displayValue && normalizeOrgName(p.name) !== normalizeOrgName(displayValue)
            ? `（登记名为「${p.name}」，企业/主体名称已变更）`
            : "";
        hits.push({
        businessQuery: q,
          hitType: "IN_PROGRESS_INTAKE",
          targetType: "Intake",
          targetId: p.intake.id,
          matchedName: p.name,
          matchedField: "idNumber",
          matchedValue: idNumber!,
          matchedRatio: 1,
          severity: bumpSeverity(base),
          reason: `与在办收案「${p.intake.title}」中 ${roleLabel(p.role)}「${p.name}」身份证 / 信用代码一致${renamedSuffix}`,
          matterInfo: null,
          intakeInfo: toIntakeInfo(p.intake, p.role, p.standing)
        });
      }
      const sVariants = buildVariants(p.name, (p as { formerNames?: string[] }).formerNames);
      const pair = qVariants.length ? bestVariantMatch(qVariants, sVariants) : null;
      if (pair && displayValue) {
        const sev = scoreNameMatch(base, pair.match);
        const what = formatNameMatchText(pair.match, pair.qv, pair.sv, true);
        if (pair.match.level === "EXACT" || pair.match.level === "NORMALIZED_EQUAL") {
          recordRoleFlipSignal("Intake", p.intake.id, q.role, p.role, true);
          if (!idNumber && pNormCode) addBridge(q, displayValue, pNormCode, blindIdNumber(pNormCode), p.name);
        }
        hits.push({
        businessQuery: q,
          hitType: "IN_PROGRESS_INTAKE",
          targetType: "Intake",
          targetId: p.intake.id,
          matchedName: p.name,
          matchedField: "name",
          matchedValue: displayValue,
          matchedRatio: pair.match.ratio,
          severity: sev,
          reason: `与在办收案「${p.intake.title}」中 ${roleLabel(p.role)}「${p.name}」${what}`,
          matterInfo: null,
          intakeInfo: toIntakeInfo(p.intake, p.role, p.standing)
        });
      } else {
        const pLegalRep = (p as { legalRep?: string | null }).legalRep?.trim() || null;
        if (pLegalRep && allQueryNames.includes(pLegalRep) && displayValue) {
          hits.push({
            hitType: "IN_PROGRESS_INTAKE",
            targetType: "Intake",
            targetId: p.intake.id,
            matchedName: p.name,
            matchedField: "name",
            matchedValue: displayValue,
            matchedRatio: 1,
            severity: "MEDIUM",
            reason: `与在办收案「${p.intake.title}」中 ${roleLabel(p.role)}「${p.name}」的法定代表人「${pLegalRep}」同名，请核实关联关系`,
            matterInfo: null,
            intakeInfo: toIntakeInfo(p.intake, p.role, p.standing)
          });
        } else if (legalRep && (p.name === legalRep || pLegalRep === legalRep)) {
          hits.push({
            hitType: "IN_PROGRESS_INTAKE",
            targetType: "Intake",
            targetId: p.intake.id,
            matchedName: p.name,
            matchedField: "name",
            matchedValue: displayValue || legalRep,
            matchedRatio: 1,
            severity: "MEDIUM",
            reason: `本次${roleLabel(q.role)}的法定代表人「${legalRep}」与在办收案「${p.intake.title}」中 ${roleLabel(p.role)}「${p.name}」${p.name === legalRep ? "同名" : "法定代表人同名"}，请核实关联关系`,
            matterInfo: null,
            intakeInfo: toIntakeInfo(p.intake, p.role, p.standing)
          });
        }
      }
    }
  }

  // 收案关联的客户档案（部分收案委托方只挂 clientId、未落 Party 行）
  const clientOr: Prisma.ClientWhereInput[] = [];
  if (allQueryNames.length === 1) clientOr.push({ name: allQueryNames[0] });
  else if (allQueryNames.length > 1) clientOr.push({ name: { in: allQueryNames } });
  if (allQueryNames.length > 0) {
    clientOr.push({ formerNames: { hasSome: allQueryNames } });
    clientOr.push({ legalRep: allQueryNames.length === 1 ? allQueryNames[0] : { in: allQueryNames } });
  }
  if (legalRep) clientOr.push({ name: legalRep }, { legalRep });
  for (const p of probes) clientOr.push({ name: { contains: p, mode: "insensitive" } });
  if (normalizedClientIds.length) clientOr.push({ id: { in: normalizedClientIds } });
  const idBlind = idNumber ? blindIdNumber(normalizeIdNumber(idNumber) ?? idNumber) : null;
  if (idBlind) clientOr.push({ idNumberBlind: idBlind });
  if (clientOr.length) {
    const intakes = await db.intake.findMany({
      where: { ...intakeScope, client: { deletedAt: null, OR: clientOr } },
      select: { ...intakeInfoSelect, client: { select: { name: true, formerNames: true, legalRep: true, idNumber: true, idNumberBlind: true } } }
    });
    for (const intake of intakes) {
      if (intake.status !== PENDING_INTAKE) continue;
      const c = intake.client;
      if (!c) continue;
      const base = pickSeverity(q.role, "CLIENT_PARTY", queryCategory, intake.category);
      if (idBlind && c.idNumberBlind === idBlind) {
        recordRoleFlipSignal("Intake", intake.id, q.role, "CLIENT_PARTY", true);
        hits.push({
        businessQuery: q,
          hitType: "IN_PROGRESS_INTAKE",
          targetType: "Intake",
          targetId: intake.id,
          matchedName: c.name,
          matchedField: "idNumber",
          matchedValue: idNumber!,
          matchedRatio: 1,
          severity: bumpSeverity(base),
          reason: `与在办收案「${intake.title}」中 委托方「${c.name}」身份证 / 信用代码一致`,
          matterInfo: null,
          intakeInfo: toIntakeInfo(intake, "CLIENT_PARTY", null)
        });
      }
      const sVariants = buildVariants(c.name, (c as { formerNames?: string[] }).formerNames);
      const pair = qVariants.length ? bestVariantMatch(qVariants, sVariants) : null;
      if (pair && displayValue) {
        const sev = scoreNameMatch(base, pair.match);
        const what = formatNameMatchText(pair.match, pair.qv, pair.sv, true);
        if (pair.match.level === "EXACT" || pair.match.level === "NORMALIZED_EQUAL") {
          recordRoleFlipSignal("Intake", intake.id, q.role, "CLIENT_PARTY", true);
          const cNorm = safeDecryptClientId((c as { idNumber?: string | null }).idNumber);
          const cBlind = c.idNumberBlind || (cNorm ? blindIdNumber(cNorm) : null);
          if (!idNumber && (cNorm || cBlind)) addBridge(q, displayValue, cNorm, cBlind, c.name);
        }
        hits.push({
        businessQuery: q,
          hitType: "IN_PROGRESS_INTAKE",
          targetType: "Intake",
          targetId: intake.id,
          matchedName: c.name,
          matchedField: "name",
          matchedValue: displayValue,
          matchedRatio: pair.match.ratio,
          severity: sev,
          reason: `与在办收案「${intake.title}」中 委托方「${c.name}」${what}`,
          matterInfo: null,
          intakeInfo: toIntakeInfo(intake, "CLIENT_PARTY", null)
        });
      }
    }
  }
}

function roleLabel(role: PartyRole) {
  switch (role) {
    case "CLIENT_PARTY":
      return "委托方";
    case "OPPOSING_PARTY":
      return "对方";
    case "THIRD_PARTY":
      return "第三人";
    case "CO_LITIGANT":
      return "共同诉讼人";
    case "AGENT":
      return "代理人";
    case "WITNESS":
      return "证人";
    default:
      return "当事人";
  }
}
