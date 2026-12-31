/**
 * 冲突放行待复核队列（2026-12-24 叶森决定：全部取消自签，统一由律所指定人员处理）。
 *
 * 律所指定的冲突放行复核人（系统超级管理员默认具备）在「冲突预检」页集中查看全所待处理的高风险命中，
 * 就地认定为非同一主体或签核书面豁免；承办人本人不能签核自己经办的收案 / 案件（超级管理员可自签，审计留痕）。
 *
 * 披露范围（复核职能所需，不开放收案 / 案件正文）：收案或案件名称、承办人、命中说明、
 * 双方证件号脱敏（前 4 后 4，见 lib/conflicts/mask.ts）、本案材料名称（用于选择书面豁免附件，不提供下载）。
 * 每次查看到待复核项时写审计。
 *
 * 内部模块（非 "use server"）。
 */
import type { Prisma } from "@prisma/client";
import { readConflictPayload } from "@/lib/approvals/intake-detail";
import { decryptIdNumber } from "@/lib/clients/id-number-crypto";
import { maskIdNumber } from "@/lib/conflicts/mask";
import { audit } from "@/server/audit";
import { intakeWorkflowReady } from "@/server/intakes/workflow";
import { currentReviewSource } from "./review-source";
import { isConflictReviewer, readHandlerIds, readSignBlock } from "./waiver-authority";
import { isIdentityConfirmed, readWaiverGate, readWaiverViews, type ConflictWaiverView } from "./waiver-core";

export type ReviewQueueHit = {
  id: string;
  matchedName: string;
  reason: string;
  severity: string;
  /** 证件 / 信用代码一致：身份已确认，只能书面豁免 */
  identityConfirmed: boolean;
  waiverPolicy?: "FORBIDDEN" | "CONDITIONAL_VERIFY" | "WAIVABLE";
  requiresBilateralConsent?: boolean;
  /** 检索方（本次收案 / 案件）登记的证件号（脱敏） */
  queryIdMasked: string | null;
  /** 命中方（历史案件 / 在办收案）登记的证件号（脱敏）；本所成员命中不展示 */
  targetIdMasked: string | null;
};

export type ReviewQueueItem = {
  key: string;
  kind: "INTAKE" | "MATTER";
  id: string | null;
  title: string;
  /** 案件系统编号（收案为空） */
  code: string | null;
  status: string;
  href: string | null;
  checkId: string;
  checkedAt: string;
  handlerNames: string[];
  /** 当前复核人能否签核：不是本案承办人，或本人是超级管理员（可自签） */
  canSign: boolean;
  cannotSignReason: string | null;
  /** 本次签核是否属于承办人自签（仅超级管理员）：签核时审计留痕 */
  selfSign: boolean;
  pendingHits: ReviewQueueHit[];
  waivers: ConflictWaiverView[];
  documents: { id: string; name: string }[];
};

const HANDLER_REASON = "你是本案承办人，不能自行签核利益冲突放行；请由律所其他指定的冲突放行复核人处理。";

/** 命中方登记的证件号（本所成员命中不展示：其号码即检索方自己输入的号码，无比对意义）。 */
async function readTargetIdNumber(
  db: Prisma.TransactionClient,
  hit: { targetType: string; targetId: string; matchedName: string }
): Promise<string | null> {
  const select = { idNumber: true, enterpriseSocialCode: true } as const;
  if (hit.targetType === "Matter") {
    const party = await db.party.findFirst({ where: { matterId: hit.targetId, name: hit.matchedName }, select });
    if (party) return party.idNumber || party.enterpriseSocialCode || null;
    // 委托方命中可能来自客户档案而非案件当事人
    const matter = await db.matter.findUnique({ where: { id: hit.targetId }, select: { primaryClient: { select: { name: true, idNumber: true } } } });
    if (matter?.primaryClient && matter.primaryClient.name === hit.matchedName) return decryptIdNumber(matter.primaryClient.idNumber) || null;
    return null;
  }
  if (hit.targetType === "Intake") {
    const party = await db.party.findFirst({ where: { intakeId: hit.targetId, name: hit.matchedName }, select });
    return party ? party.idNumber || party.enterpriseSocialCode || null : null;
  }
  return null;
}

/**
 * 读取待复核队列；非复核人返回 null（页面不渲染队列）。
 * 只收录「当前有效」检索记录上的未处理高风险命中：收案 / 案件主体或范围已变化的旧检索须先由承办人重新检索，
 * 在旧记录上签核用不上（门禁只认最新且指纹一致的记录）。
 */
export async function readConflictReviewQueue(db: Prisma.TransactionClient, userId: string, page?: { skip: number; take: number }): Promise<ReviewQueueItem[] | null> {
  if (!(await isConflictReviewer(db, userId))) return null;
  if (!(await intakeWorkflowReady(db))) return [];

  // 先选每份业务最新检索，再检查风险。历史记录再多也不能挤掉其他业务。
  const latest = await db.$queryRaw<Array<{
    id: string; checkedAt: Date; intakeId: string | null; matterId: string | null;
    subjectFingerprint: string | null; conclusion: string; queryPayload: Prisma.JsonValue;
  }>>`
    WITH current_checks AS (
      SELECT DISTINCT ON (c."intakeId",c."matterId") c.id
      FROM "ConflictCheck" c
      LEFT JOIN "Intake" i ON i.id=c."intakeId"
      LEFT JOIN "Matter" m ON m.id=c."matterId"
      WHERE i.status::text IN ('INTAKE','NEEDS_REVISION','PENDING_CONFIRMATION')
         OR (m.id IS NOT NULL AND m."deletedAt" IS NULL AND m.status::text NOT IN ('ARCHIVED','CLOSED'))
      ORDER BY c."intakeId",c."matterId",c."checkedAt" DESC,c.id DESC
    )
    SELECT c.id,c."checkedAt",c."intakeId",c."matterId",c."subjectFingerprint",c.conclusion,c."queryPayload"
    FROM current_checks l JOIN "ConflictCheck" c ON c.id=l.id
    WHERE EXISTS (SELECT 1 FROM "ConflictHit" h WHERE h."checkId"=c.id AND h.severity::text IN ('HIGH','BLOCKING'))
    ORDER BY c."checkedAt" DESC,c.id DESC`;

  const items: ReviewQueueItem[] = [];
  let skipped = 0;
  for (const c of latest) {
    if (page && items.length >= page.take) break;
    const gate = await readWaiverGate(db, c.id);
    if (!gate.pending.length) continue;
    const source = await currentReviewSource(db,c);
    if (!source) continue;
    if (page && skipped++ < page.skip) continue;
    const { kind, id, title, code, status, restricted } = source;

    const handlerIds = await readHandlerIds(db, kind === "INTAKE" ? { intakeId: id } : { matterId: id });
    const [handlers, documents, waivers] = await Promise.all([
      handlerIds.length ? db.user.findMany({ where: { id: { in: handlerIds } }, select: { name: true } }) : Promise.resolve([]),
      db.document.findMany({
        where: kind === "INTAKE" ? { intakeId: id, deletedAt: null } : { matterId: id, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: { id: true, name: true }
      }),
      readWaiverViews(db, c.id)
    ]);
    const payload = readConflictPayload(c.queryPayload);
    const pendingHits: ReviewQueueHit[] = await Promise.all(gate.pending.map(async (h) => {
      const matchedValue = h.matchedValue.trim();
      const matchedId = matchedValue.replace(/\s+/g, "").toUpperCase();
      const query = payload.queries.find((q) =>
        q.name === h.matchedValue ||
        (q.idNumber && h.matchedField === "idNumber" && q.idNumber.replace(/\s+/g, "").toUpperCase() === matchedId) ||
        (q.formerNames ?? []).includes(h.matchedValue)
      );
      const targetId = h.restricted || isIdentityConfirmed(h.matchedField) ? null : await readTargetIdNumber(db, h);
      return {
        id: h.id,
        matchedName: h.matchedName,
        reason: h.reason,
        severity: h.severity,
        identityConfirmed: h.identityConfirmed,
        waiverPolicy: h.waiverPolicy,
        requiresBilateralConsent: h.requiresBilateralConsent,
        queryIdMasked: maskIdNumber(query?.idNumber),
        targetIdMasked: maskIdNumber(targetId)
      };
    }));
    const sign = await readSignBlock(db, userId, kind === "INTAKE" ? { intakeId: id } : { matterId: id });
    items.push({
      key: c.id,
      kind,
      id: restricted ? null : id,
      title,
      code,
      status,
      href: restricted ? null : kind === "INTAKE" ? `/intakes/${id}` : `/matters/${id}`,
      checkId: c.id,
      checkedAt: c.checkedAt.toISOString(),
      handlerNames: handlers.map((h) => h.name),
      canSign: !sign.blocked,
      cannotSignReason: sign.blocked ? HANDLER_REASON : null,
      selfSign: sign.selfSign,
      pendingHits,
      waivers,
      documents
    });
  }

  if (items.length) {
    await audit({
      userId,
      action: "CONFLICT_REVIEW_QUEUE_VIEW",
      targetType: "ConflictCheck",
      targetId: "review-queue",
      detail: { count: items.length, intakeCount: items.filter((i) => i.kind === "INTAKE").length, matterCount: items.filter((i) => i.kind === "MATTER").length }
    });
  }
  return items;
}
