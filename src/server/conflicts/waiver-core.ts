import { currentHits } from "./submitted-intakes";
/**
 * 利益冲突放行复核记录与门禁（2026-12-24 叶森批准；同日修订为律所指定复核人 + 取消自签）。
 *
 * HIGH/BLOCKING 冲突命中要放行（结论置 DIFFERENT / 转正式案件 / 案件动态复核承接）时，
 * 本次检索的每一条高风险命中都必须已被处理：
 *   - WAIVER 书面豁免：确属同一主体，由复核人签核并附书面附件（当事人知情同意书等），逐条绑定命中；
 *   - NOT_SAME_SUBJECT 非同一主体认定：仅名称命中的单条命中，由复核人核验身份后记录，不需附件。
 * 复核人＝系统超级管理员或律所指定人员，且不得是本案承办人（超级管理员可自签，见 waiver-authority.ts）。
 * 已结案或归档满一年的案件命中不受限制（见 lib/conflicts/lookback.ts）。
 *
 * 内部模块（非 "use server"）：供冲突结论、案件动态复核、转案门禁与各页面共用。
 * 复核人资格在签核时校验，并在每次放行门禁实时复核（在职 + 仍在指定名单内），撤权即时失效。
 */
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { isActiveLegalCounsel, isMatterBeyondLookback } from "@/lib/conflicts/lookback";
import { readDesignatedReviewerIds } from "./waiver-authority";
import { auditTx } from "@/server/audit";

export type ConflictWaiverKind = "WAIVER" | "NOT_SAME_SUBJECT";

/**
 * 冲突豁免合规策略（对照《律师法(2026修正)》第42条、《律师执业管理办法》第28条、《律师执业行为规范》第51-53条）：
 *   - FORBIDDEN：法定绝对禁止（如本所成员证件命中对方/非委托方），禁止签核书面豁免；
 *   - CONDITIONAL_VERIFY：疑似同案双代、同案后续程序反戈原委托人或刑事同案冲突，须复核人先核实确认非上述法定禁止情形；
 *   - WAIVABLE：相对利益冲突，可凭各方委托人知情同意书豁免。
 */
export type ConflictWaiverPolicy = "FORBIDDEN" | "CONDITIONAL_VERIFY" | "WAIVABLE";

/** 身份是否已由证件 / 信用代码确认（此类命中不能认定为「非同一主体」，只能书面豁免）。 */
export function isIdentityConfirmed(matchedField: string): boolean {
  return matchedField === "idNumber" || matchedField === "enterpriseSocialCode";
}

export function classifyHitWaiverPolicy(
  hit: { hitType?: string | null; targetType: string; severity: string; reason: string },
  matter?: { category?: string | null } | null
): ConflictWaiverPolicy {
  if ((hit.targetType === "User" || hit.hitType === "FIRM_MEMBER") && !hit.reason.includes("（本次委托方）")) {
    return "FORBIDDEN";
  }
  if (
    hit.reason.includes("疑似同一案件") ||
    (hit.severity === "BLOCKING" &&
      (matter?.category === "CRIMINAL" || hit.reason.includes("共同诉讼人")))
  ) {
    // 刑事同案共同诉讼人即使历史案件是民事/行政，也属于法定绝对禁止的疑似情形
    return "CONDITIONAL_VERIFY";
  }
  return "WAIVABLE";
}

export function hitRequiresBilateralConsent(
  hit: { targetType: string; severity: string; reason: string },
  policy: ConflictWaiverPolicy
): boolean {
  if (policy === "FORBIDDEN") return false;
  return (
    hit.severity === "BLOCKING" &&
    (hit.targetType === "Matter" || hit.targetType === "Intake") &&
    hit.reason.includes("委托方")
  );
}

export type WaiverGateHit = {
  id: string;
  hitType?: string;
  targetType: string;
  targetId: string;
  restricted: boolean;
  severity: string;
  matchedField: string;
  matchedName: string;
  matchedValue: string;
  reason: string;
  identityConfirmed: boolean;
  waiverPolicy: ConflictWaiverPolicy;
  requiresBilateralConsent: boolean;
};

export type WaiverHitView = {
  id: string;
  matchedName: string;
  reason: string;
  severity: string;
  identityConfirmed: boolean;
  waiverPolicy?: ConflictWaiverPolicy;
  requiresBilateralConsent?: boolean;
};

/** 客户端复核只凭命中记录签核，不传关联案件、收案或成员的主键。 */
export function waiverHitView({
  id,
  matchedName,
  reason,
  severity,
  identityConfirmed,
  waiverPolicy,
  requiresBilateralConsent
}: WaiverGateHit): WaiverHitView {
  return { id, matchedName, reason, severity, identityConfirmed, waiverPolicy, requiresBilateralConsent };
}

export type WaiverGateState = {
  /** 须放行复核的高风险命中（已结案 / 归档满一年的非同案反戈案件命中除外） */
  hits: WaiverGateHit[];
  /** 尚未被有效书面豁免或「非同一主体」认定覆盖的命中 */
  pending: WaiverGateHit[];
  distinctSubjectIds?: string[];
  satisfied: boolean;
};

/** 复核人当前是否仍具资格（null＝有效）。 */
async function approverInvalidReason(db: Prisma.TransactionClient, approverId: string): Promise<string | null> {
  const approver = await db.user.findUnique({ where: { id: approverId }, select: { active: true, systemRole: true } });
  if (!approver?.active) return "复核人已停用";
  if (approver.systemRole === "SUPER_ADMIN") return null;
  if (!(await readDesignatedReviewerIds(db)).includes(approverId)) return "复核人已无放行复核资格";
  return null;
}

async function documentInvalidReason(db: Prisma.TransactionClient, documentId: string, label = "书面豁免附件"): Promise<string | null> {
  // 附件签核后被软删除的，豁免不再有效：门禁不能凭一份已不在卷的「书面豁免」放行
  const doc = await db.document.findFirst({ where: { id: documentId, deletedAt: null }, select: { id: true } });
  return doc ? null : `${label}已删除`;
}

/** 单条复核记录失效原因（null＝有效）。门禁与展示共用同一口径。 */
export async function waiverInvalidReason(
  db: Prisma.TransactionClient,
  w: { approverId: string; documentId: string | null; secondaryDocumentId?: string | null; kind?: ConflictWaiverKind | null }
): Promise<string | null> {
  if (!w.approverId) return "记录缺少复核人";
  if ((w.kind ?? "WAIVER") === "WAIVER") {
    if (!w.documentId) return "豁免缺少书面附件";
    const appErr = await approverInvalidReason(db, w.approverId);
    if (appErr) return appErr;
    const docErr = await documentInvalidReason(db, w.documentId);
    if (docErr) return docErr;
    if (w.secondaryDocumentId) {
      const secErr = await documentInvalidReason(db, w.secondaryDocumentId, "双边豁免第二份附件");
      if (secErr) return secErr;
    }
    return null;
  }
  return approverInvalidReason(db, w.approverId);
}

/**
 * 读取某次检索的放行门禁状态：哪些高风险命中须复核、哪些仍未处理。
 * 门禁、页面展示与审批详情共用本函数，保证同一口径。
 */
export async function readWaiverGate(db: Prisma.TransactionClient, checkId: string, now: Date = new Date()): Promise<WaiverGateState> {
  const stored = await db.conflictHit.findMany({
    where: { checkId, severity: { in: ["HIGH", "BLOCKING"] } },
    select: {
      id: true,
      check: { select: { checkedAt: true } },
      hitType: true,
      targetType: true,
      targetId: true,
      severity: true,
      matchedField: true,
      matchedName: true,
      matchedValue: true,
      reason: true
    },
    orderBy: { id: "asc" }
  });
  const rows = await currentHits(db,stored,stored[0]?.check?.checkedAt);
  if (!rows.length) return { hits: [], pending: [], satisfied: true };
  const matterIds = [...new Set(rows.filter((h) => h.targetType === "Matter").map((h) => h.targetId))];
  const matters = matterIds.length
    ? await db.matter.findMany({
        where: { id: { in: matterIds } },
        select: {
          id: true,
          status: true,
          category: true,
          serviceEnd: true,
          closedAt: true,
          archivedAt: true,
          teamAccessRestricted: true,
          title: true,
          internalCode: true
        }
      })
    : [];
  const matterById = new Map(matters.map((m) => [m.id, m]));
  const sameDisputeMatterIds = new Set(
    rows
      .filter((h) => h.targetType === "Matter" && (h.reason.includes("不受一年回溯期豁免") || h.reason.includes("疑似同一案件")))
      .map((h) => h.targetId)
  );
  const beyond = new Set(
    matters
      .filter((m) => !isActiveLegalCounsel(m, now) && !sameDisputeMatterIds.has(m.id) && isMatterBeyondLookback(m, now))
      .map((m) => m.id)
  );
  const restricted = new Map(matters.filter((m) => m.teamAccessRestricted).map((m) => [m.id, m]));
  const hits: WaiverGateHit[] = rows
    .filter((h) => !(h.targetType === "Matter" && beyond.has(h.targetId)))
    .map((h) => {
      const matter = h.targetType === "Matter" ? restricted.get(h.targetId) : undefined;
      const fullMatter = h.targetType === "Matter" ? matterById.get(h.targetId) : undefined;
      const waiverPolicy = classifyHitWaiverPolicy(h, fullMatter);
      return {
        ...h,
        restricted: !!matter,
        reason: matter ? `【受限】${matter.internalCode} ${matter.title} · ${h.reason}` : h.reason,
        identityConfirmed: isIdentityConfirmed(h.matchedField),
        waiverPolicy,
        requiresBilateralConsent: hitRequiresBilateralConsent(h, waiverPolicy)
      };
    });
  if (!hits.length) return { hits: [], pending: [], satisfied: true };

  const waivers = await db.conflictWaiver.findMany({
    where: { checkId },
    select: {
      approverId: true,
      documentId: true,
      secondaryDocumentId: true,
      verifiedSeparateMatter: true,
      kind: true,
      hitId: true
    }
  });
  const approverIds = [...new Set(waivers.map((w) => w.approverId))];
  const approverReasons = new Map<string, string | null>();
  await Promise.all(
    approverIds.map(async (id) => {
      approverReasons.set(id, await approverInvalidReason(db, id));
    })
  );

  const distinctTargets = new Set(hits.map((h) => `${h.targetType}:${h.targetId}`));
  const cleared = new Set<string>();
  const distinctSubjectIds: string[] = [];
  const canWaiverCover = (w: { verifiedSeparateMatter?: boolean | null }, hit: WaiverGateHit) => {
    if (hit.waiverPolicy === "FORBIDDEN") return false;
    if (hit.waiverPolicy === "CONDITIONAL_VERIFY" && !w.verifiedSeparateMatter) return false;
    return true;
  };

  for (const w of waivers) {
    if (approverReasons.get(w.approverId)) continue;
    if ((w.kind ?? "WAIVER") === "WAIVER") {
      if (!w.documentId || (await documentInvalidReason(db, w.documentId))) continue;
      if (w.secondaryDocumentId && (await documentInvalidReason(db, w.secondaryDocumentId, "双边豁免第二份附件"))) continue;
      if (w.hitId) {
        const hit = hits.find((h) => h.id === w.hitId);
        if (hit && canWaiverCover(w, hit)) cleared.add(hit.id);
      } else if (distinctTargets.size <= 1) {
        // 兼容历史单目标旧豁免记录（hitId 为空）；多冲突主体时严禁跨目标「一签全免」
        for (const hit of hits) {
          if (canWaiverCover(w, hit)) cleared.add(hit.id);
        }
      }
    } else if (w.hitId) {
      const hit = hits.find((h) => h.id === w.hitId);
      if (
        hit &&
        !hit.identityConfirmed &&
        hit.waiverPolicy !== "FORBIDDEN" &&
        !(hit.waiverPolicy === "CONDITIONAL_VERIFY" && !w.verifiedSeparateMatter)
      ) {
        cleared.add(hit.id);
        distinctSubjectIds.push(hit.id);
      }
    }
  }
  const pending = hits.filter((h) => !cleared.has(h.id));
  return { hits, pending, satisfied: pending.length === 0, ...(distinctSubjectIds.length ? { distinctSubjectIds } : {}) };
}

/** 该次检索是否存在须放行复核的高风险（HIGH/BLOCKING）命中。 */
export async function hasHighRiskHits(db: Prisma.TransactionClient, checkId: string): Promise<boolean> {
  return (await readWaiverGate(db, checkId)).hits.length > 0;
}

/**
 * 放行门禁：存在未处理的高风险命中时拒绝放行。
 * 无高风险命中、或全部命中已由有效书面豁免 / 非同一主体认定覆盖时直接放行。
 */
export async function assertHighRiskWaiverTx(db: Prisma.TransactionClient, checkId: string): Promise<void> {
  const gate = await readWaiverGate(db, checkId);
  if (gate.satisfied) return;
  if (gate.pending.some((h) => h.waiverPolicy === "FORBIDDEN")) {
    throw new ActionError(
      "存在法定绝对禁止代理的利益冲突（本所成员为对方或利害对立方），依法不得通过书面豁免放行；若证件号码录入有误，请修正当事人信息后重新检索"
    );
  }
  if (gate.pending.some((h) => h.waiverPolicy === "CONDITIONAL_VERIFY")) {
    throw new ActionError(
      "存在疑似同一案件同时代理双方、同一案件后续审理/执行反戈原委托人或刑事同案冲突，须由冲突放行复核人核实排除法定绝对禁止情形并签核书面豁免后方可放行"
    );
  }
  throw new ActionError(
    gate.pending.some((h) => h.identityConfirmed)
      ? "存在高风险或阻塞冲突命中（证件一致，身份已确认），须由律所指定的冲突放行复核人签核书面豁免（附当事人知情同意书等附件）后方可放行"
      : "存在高风险或阻塞冲突命中，须由律所指定的冲突放行复核人处理：核验为非同一主体的逐条记录认定，确属同一主体的签核书面豁免（附当事人知情同意书等附件）后方可放行"
  );
}

/**
 * 登记书面豁免（按 hitIds 逐条绑定；调用方已完成复核人资格、非承办人、附件归属与合规策略校验）。
 * 若关联在办案件（matterId）或命中本所在办对立案件，同步开启受限案件保密隔离墙（teamAccessRestricted = true）。
 */
export async function recordConflictWaiverTx(
  db: Prisma.TransactionClient,
  input: {
    checkId: string;
    hitIds?: string[];
    targetMatterIdsToRestrict?: string[];
    approverId: string;
    documentId: string;
    secondaryDocumentId?: string | null;
    jointConsentConfirmed?: boolean;
    verifiedSeparateMatter?: boolean;
    reason: string;
    intakeId?: string | null;
    matterId?: string | null;
    selfSigned?: boolean;
  }
) {
  const hitIds = input.hitIds && input.hitIds.length > 0 ? [...new Set(input.hitIds)] : [null];
  const createdRows = [];
  for (const hitId of hitIds) {
    const row = await db.conflictWaiver.create({
      data: {
        checkId: input.checkId,
        kind: "WAIVER",
        ...(hitId ? { hitId } : {}),
        approverId: input.approverId,
        documentId: input.documentId,
        ...(input.secondaryDocumentId ? { secondaryDocumentId: input.secondaryDocumentId } : {}),
        ...(input.verifiedSeparateMatter ? { verifiedSeparateMatter: true } : {}),
        reason: input.reason
      }
    });
    createdRows.push(row);
  }

  // 《律师执业行为规范》第53条：豁免放行后须对各自委托人案件信息保密，自动开启受限案件隔离墙
  const restrictMatterIds = [
    ...new Set([input.matterId, ...(input.targetMatterIdsToRestrict ?? [])].filter((x): x is string => Boolean(x)))
  ];
  if (restrictMatterIds.length > 0 && (db as unknown as { matter?: { updateMany?: unknown } }).matter?.updateMany) {
    await db.matter.updateMany({
      where: { id: { in: restrictMatterIds }, deletedAt: null, teamAccessRestricted: false },
      data: { teamAccessRestricted: true }
    });
  }

  await auditTx(db, {
    userId: input.approverId,
    action: "CONFLICT_WAIVER_APPROVE",
    targetType: "ConflictCheck",
    targetId: input.checkId,
    detail: {
      waiverId: createdRows[0]?.id ?? null,
      waiverIds: createdRows.map((r) => r.id),
      hitIds: hitIds.filter((x): x is string => Boolean(x)),
      documentId: input.documentId,
      secondaryDocumentId: input.secondaryDocumentId ?? null,
      jointConsentConfirmed: Boolean(input.jointConsentConfirmed),
      verifiedSeparateMatter: Boolean(input.verifiedSeparateMatter),
      restrictedMatterIds: restrictMatterIds,
      intakeId: input.intakeId ?? null,
      matterId: input.matterId ?? null,
      reason: input.reason,
      selfSigned: input.selfSigned ?? false
    }
  });
  return createdRows[0];
}

/** 登记「非同一主体」认定（调用方已完成复核人资格、非承办人、命中归属与理由校验）。 */
export async function recordNotSameSubjectTx(
  db: Prisma.TransactionClient,
  input: { checkId: string; approverId: string; hitIds: string[]; reason: string; verifiedSeparateMatter?: boolean; intakeId?: string | null; matterId?: string | null; selfSigned?: boolean }
): Promise<number> {
  if (!input.hitIds.length) return 0;
  const created = await db.conflictWaiver.createMany({
    data: input.hitIds.map((hitId) => ({ checkId: input.checkId, kind: "NOT_SAME_SUBJECT", hitId, approverId: input.approverId, reason: input.reason, ...(input.verifiedSeparateMatter ? { verifiedSeparateMatter: true } : {}) }))
  });
  await auditTx(db, {
    userId: input.approverId,
    action: "CONFLICT_NOT_SAME_SUBJECT_MARK",
    targetType: "ConflictCheck",
    targetId: input.checkId,
    detail: { hitIds: input.hitIds, intakeId: input.intakeId ?? null, matterId: input.matterId ?? null, reason: input.reason, verifiedSeparateMatter: Boolean(input.verifiedSeparateMatter), selfSigned: input.selfSigned ?? false }
  });
  return created.count;
}

/** 读取某次检索的复核记录（供 UI 展示复核人、附件、认定对象与理由）。 */
export async function listConflictWaivers(db: Prisma.TransactionClient, checkId: string) {
  return db.conflictWaiver.findMany({
    where: { checkId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      approverId: true,
      documentId: true,
      secondaryDocumentId: true,
      verifiedSeparateMatter: true,
      kind: true,
      hitId: true,
      reason: true,
      createdAt: true
    }
  });
}

export type ConflictWaiverView = {
  id: string;
  kind: ConflictWaiverKind;
  approverName: string;
  documentName: string | null;
  secondaryDocumentName?: string | null;
  verifiedSeparateMatter?: boolean;
  /** 指向的命中名称（逐条 WAIVER 或 NOT_SAME_SUBJECT） */
  matchedName: string | null;
  reason: string;
  createdAt: Date;
  /** 当前是否有效（复核人在职且仍具资格、书面附件未删除）；失效的记录不满足放行门禁 */
  valid: boolean;
  invalidReason: string | null;
};

/** 读取复核记录展示视图（补复核人姓名、附件名与认定对象；关联为标量引用），并按门禁同一口径标注有效性。 */
export async function readWaiverViews(db: Prisma.TransactionClient, checkId: string): Promise<ConflictWaiverView[]> {
  const rows = await listConflictWaivers(db, checkId);
  const approverIds = [...new Set(rows.map((r) => r.approverId))];
  const docIds = [
    ...new Set(
      rows
        .flatMap((r) => [r.documentId, (r as { secondaryDocumentId?: string | null }).secondaryDocumentId])
        .filter((x): x is string => Boolean(x))
    )
  ];
  const hitIds = [...new Set(rows.map((r) => r.hitId).filter((x): x is string => Boolean(x)))];
  const [approvers, docs, hits] = await Promise.all([
    approverIds.length ? db.user.findMany({ where: { id: { in: approverIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    docIds.length ? db.document.findMany({ where: { id: { in: docIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    hitIds.length
      ? db.conflictHit.findMany({
          where: { id: { in: hitIds }, checkId },
          select: { id: true, hitType: true, targetType: true, targetId: true, severity: true, reason: true, matchedName: true, matchedField: true }
        })
      : Promise.resolve([])
  ]);
  const hitMatterIds = [...new Set(hits.filter((h) => h.targetType === "Matter" && h.targetId).map((h) => h.targetId))];
  const hitMatters = hitMatterIds.length
    ? await db.matter.findMany({ where: { id: { in: hitMatterIds } }, select: { id: true, category: true } })
    : [];
  const hitMatterCategoryById = new Map(hitMatters.map((m) => [m.id, m.category ?? null]));
  const approverById = new Map(approvers.map((a) => [a.id, a.name]));
  const docById = new Map(docs.map((d) => [d.id, d.name]));
  const hitById = new Map(hits.map((h) => [h.id, h]));
  const approverReasons = new Map<string, string | null>();
  const docReasons = new Map<string, string | null>();
  await Promise.all(
    approverIds.map(async (id) => {
      approverReasons.set(id, await approverInvalidReason(db, id));
    })
  );
  const docsToCheck = [
    ...new Set(
      rows
        .filter((r) => (r.kind ?? "WAIVER") === "WAIVER" && !approverReasons.get(r.approverId))
        .flatMap((r) => [r.documentId, (r as { secondaryDocumentId?: string | null }).secondaryDocumentId])
        .filter((x): x is string => Boolean(x))
    )
  ];
  await Promise.all(
    docsToCheck.map(async (id) => {
      docReasons.set(id, await documentInvalidReason(db, id));
    })
  );
  return rows.map((r) => {
    const kind: ConflictWaiverKind = r.kind ?? "WAIVER";
    const secDocId = (r as { secondaryDocumentId?: string | null }).secondaryDocumentId ?? null;
    const verifiedSep = Boolean((r as { verifiedSeparateMatter?: boolean | null }).verifiedSeparateMatter);
    const hit = r.hitId ? hitById.get(r.hitId) : undefined;
    const hitPolicy = hit
      ? classifyHitWaiverPolicy(hit, hit.targetType === "Matter" ? { category: hitMatterCategoryById.get(hit.targetId) ?? null } : null)
      : "WAIVABLE";
    let invalidReason: string | null = null;
    if (!r.approverId) {
      invalidReason = "记录缺少复核人";
    } else if (kind === "WAIVER") {
      invalidReason = !r.documentId
        ? "豁免缺少书面附件"
        : approverReasons.get(r.approverId)
          ?? docReasons.get(r.documentId)
          ?? (secDocId && docReasons.get(secDocId) ? "双边豁免第二份附件已删除" : null)
          ?? (r.hitId && !hit ? "豁免指向的命中已不存在" : null)
          ?? (hitPolicy === "FORBIDDEN" ? "该命中属法定绝对禁止冲突，书面豁免无效" : null)
          ?? (hitPolicy === "CONDITIONAL_VERIFY" && !verifiedSep ? "尚未确认排除同案/关联犯罪绝对禁止情形" : null);
    } else {
      invalidReason = approverReasons.get(r.approverId)
        ?? (!hit
          ? "认定指向的命中已不存在"
          : hitPolicy === "FORBIDDEN"
            ? "该命中属法定绝对禁止冲突，不能认定放行"
            : isIdentityConfirmed(hit.matchedField)
              ? "该命中证件一致，不能认定为非同一主体"
              : hitPolicy === "CONDITIONAL_VERIFY" && !verifiedSep
                ? "尚未确认排除同案/关联犯罪绝对禁止情形"
                : null);
    }
    return {
      id: r.id,
      kind,
      approverName: approverById.get(r.approverId) ?? "未知",
      documentName: kind === "WAIVER" && r.documentId ? docById.get(r.documentId) ?? null : null,
      ...(secDocId ? { secondaryDocumentName: docById.get(secDocId) ?? null } : {}),
      ...(verifiedSep ? { verifiedSeparateMatter: true } : {}),
      matchedName: r.hitId ? hitById.get(r.hitId)?.matchedName ?? null : null,
      reason: r.reason,
      createdAt: r.createdAt,
      valid: !invalidReason,
      invalidReason
    };
  });
}

/**
 * 承接收案时把收案检索上已签核的复核记录带入案件动态复核的检索记录。
 * 逐条绑定的书面豁免与「非同一主体」认定均按命中身份映射到新检索的命中；历史无 hitId 的单目标旧豁免原样带入。
 */
export async function inheritWaiversTx(db: Prisma.TransactionClient, fromCheckId: string, toCheckId: string): Promise<number> {
  const source = await db.conflictWaiver.findMany({
    where: { checkId: fromCheckId },
    orderBy: { createdAt: "asc" },
    select: {
      approverId: true,
      documentId: true,
      secondaryDocumentId: true,
      verifiedSeparateMatter: true,
      kind: true,
      hitId: true,
      reason: true,
      createdAt: true
    }
  });
  if (!source.length) return 0;
  type CreateItem = {
    checkId: string;
    kind: ConflictWaiverKind;
    hitId: string | null;
    approverId: string;
    documentId: string | null;
    secondaryDocumentId?: string;
    verifiedSeparateMatter?: boolean;
    reason: string;
    createdAt: Date;
  };
  // 旧记录没有 hitId，转案前后必须仍指向同一个高风险目标。
  const legacy = source.filter((w) => (w.kind ?? "WAIVER") === "WAIVER" && !w.hitId);
  async function singleTarget(checkId: string) {
    const hits = await db.conflictHit.findMany({
      where: { checkId, severity: { in: ["HIGH", "BLOCKING"] } },
      select: { targetType: true, targetId: true }
    });
    const keys = new Set(hits.map((h) => JSON.stringify([h.targetType, h.targetId])));
    return keys.size === 1 ? [...keys][0] : null;
  }
  const [before, after] = legacy.length
    ? await Promise.all([singleTarget(fromCheckId), singleTarget(toCheckId)])
    : [null, null];
  const data: CreateItem[] = (before && before === after ? legacy : [])
    .map((w) => ({
      checkId: toCheckId,
      kind: "WAIVER" as const,
      hitId: null,
      approverId: w.approverId,
      documentId: w.documentId,
      ...(w.secondaryDocumentId ? { secondaryDocumentId: w.secondaryDocumentId } : {}),
      ...(w.verifiedSeparateMatter ? { verifiedSeparateMatter: true } : {}),
      reason: w.reason,
      createdAt: w.createdAt
    }));
  const targeted = source.filter((w) => Boolean(w.hitId));
  if (targeted.length) {
    const key = (h: { targetType: string; targetId: string; matchedField: string; matchedValue: string; matchedName: string }) =>
      JSON.stringify([h.targetType, h.targetId, h.matchedField, h.matchedValue, h.matchedName]);
    const hitSelect = { id: true, targetType: true, targetId: true, matchedField: true, matchedValue: true, matchedName: true } as const;
    const [fromHits, toHits] = await Promise.all([
      db.conflictHit.findMany({ where: { checkId: fromCheckId, id: { in: targeted.map((d) => d.hitId as string) } }, select: hitSelect }),
      db.conflictHit.findMany({ where: { checkId: toCheckId }, select: hitSelect })
    ]);
    const toByKey = new Map(toHits.map((h) => [key(h), h]));
    for (const d of targeted) {
      const from = fromHits.find((h) => h.id === d.hitId);
      const to = from ? toByKey.get(key(from)) : undefined;
      if (!to) continue;
      const kind: ConflictWaiverKind = d.kind ?? "WAIVER";
      if (kind === "NOT_SAME_SUBJECT" && isIdentityConfirmed(to.matchedField)) continue;
      data.push({
        checkId: toCheckId,
        kind,
        hitId: to.id,
        approverId: d.approverId,
        documentId: kind === "WAIVER" ? d.documentId : null,
        ...(kind === "WAIVER" && d.secondaryDocumentId ? { secondaryDocumentId: d.secondaryDocumentId } : {}),
        ...(d.verifiedSeparateMatter ? { verifiedSeparateMatter: true } : {}),
        reason: d.reason,
        createdAt: d.createdAt
      });
    }
  }
  if (!data.length) return 0;
  await db.conflictWaiver.createMany({ data });
  return data.length;
}
