/**
 * 第4步：文书送达事件登记与期限草稿生成（内部模块，非 Server Action）。
 *
 * 口径（设计稿「回执台账与期限」）：
 * - 登记事实即建事件；核定事件时同事务建 PENDING 期限草稿，立即催核；律师确认才生效。
 * - 期限草稿一律 PENDING，不做自动审批、不自动记账。
 * - 来源明细键（src）防重；跨源同文同人只提示合并，不自动合并。
 * - 更正留版本；已确认或已调整的期限不静默覆盖，仅提示复核。
 * - 登记与落账一律 createMany + skipDuplicates：事务内 create 撞唯一约束会毒化事务（25P02）。
 *
 * 本模块不含任何法条内容：期间、起算、依据全部来自 DeadlineRule（v49/v50 种子）。
 */
import { syncCompanionDates } from "@/server/tasks/companion-dates";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { auditTx } from "@/server/audit";
import { recordTimelineEvent } from "@/server/timeline/record";
import { loadHolidayMapForDueKey, type HolidayMap } from "@/lib/calendar/holidays";
import { computeDeadlineKey } from "@/lib/deadline-rules";
import { matterHref } from "@/lib/matters/route";
import { shDayKey } from "@/lib/ui/sh-time";
import { responsibilityReady } from "@/server/reminders/responsibility";
import { qualifiedRecipient, notifyMissing } from "@/server/reminders/access";
import { retireScheduleReminders } from "@/server/reminders/schedule";
import {
  buildManualSourceKey,
  dateColumnFromKey,
  dateColumnKey,
  instantDayKey,
  serviceEventDocTypeLabel,
  serviceEventKindLabel,
  serviceEventSourceTypeLabel,
  subjectKeyOf,
  triggerDateKeyOf,
  type ServiceEventKind,
  type ServiceEventMeta,
  type ServiceEventSubject,
  type TraceSnapshotItem
} from "@/lib/service-events/vocab";
import {
  categoryApplies,
  checkRuleCondition,
  computeDeadlineDraft,
  evaluateRuleCandidates,
  parallelDomesticRuleCode,
  parallelForeignRuleCode,
  procedureApplies,
  ruleConditionOf,
  type DeadlineCalc,
  type DeadlineCorrection,
  type DeadlineRecheck,
  type DraftComputation,
  type RuleCandidate,
  type RuleRow
} from "@/lib/service-events/rule-match";

type Db = Prisma.TransactionClient;

// ============ 规则与程序上下文 ============

export const RULE_SELECT = {
  id: true,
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
  triggerKey: true,
  roll: true,
  updatedAt: true
} satisfies Prisma.DeadlineRuleSelect;

const RECIPIENT_SELECT = {
  id: true,
  active: true,
  role: true,
  roleDefinition: { select: { active: true } }
} satisfies Prisma.UserSelect;

const PROCEDURE_SELECT = {
  id: true,
  matterId: true,
  type: true,
  isExternalLead: true,
  leadLawyer: { select: RECIPIENT_SELECT },
  matter: {
    select: {
      id: true,
      category: true,
      title: true,
      internalCode: true,
      deletedAt: true,
      owner: { select: RECIPIENT_SELECT }
    }
  }
} satisfies Prisma.MatterProcedureSelect;

export type ProcedureContext = Prisma.MatterProcedureGetPayload<{ select: typeof PROCEDURE_SELECT }>;

export async function loadProcedureContext(db: Db, procedureId: string): Promise<ProcedureContext> {
  const procedure = await db.matterProcedure.findUnique({ where: { id: procedureId }, select: PROCEDURE_SELECT });
  if (!procedure) throw new ActionError("程序不存在");
  if (procedure.matter.deletedAt) throw new ActionError("案件已删除");
  return procedure;
}

/** 启用且已核验的规则；ids 传入时只取所选（登记路径须全部命中） */
export async function loadActiveRules(db: Db, ids?: string[]): Promise<RuleRow[]> {
  return db.deadlineRule.findMany({
    where: { enabled: true, verifiedAt: { not: null }, ...(ids ? { id: { in: ids } } : {}) },
    select: RULE_SELECT,
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }]
  });
}

// ============ meta 读写 ============

const FALLBACK_SUBJECT: ServiceEventSubject = {
  name: "（主体未记录）",
  side: "OTHER",
  domicile: "UNKNOWN",
  custody: "UNKNOWN",
  awardType: "UNKNOWN",
  unrelatedToOriginalJudgment: "UNKNOWN"
};

export function parseServiceEventMeta(value: unknown, parse: (v: unknown) => ServiceEventMeta | null): ServiceEventMeta {
  const parsed = parse(value);
  if (parsed) return parsed;
  return {
    subject: FALLBACK_SUBJECT,
    method: "OTHER",
    docType: "OTHER",
    source: { type: "MANUAL" },
    verification: { status: "UNVERIFIED" },
    version: 1,
    versions: []
  };
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function asCalc(value: unknown): DeadlineCalc | null {
  if (!value || typeof value !== "object") return null;
  const calc = value as Partial<DeadlineCalc>;
  if (typeof calc.originalDueAt !== "string" || typeof calc.suggestedDueAt !== "string") return null;
  return {
    originalDueAt: calc.originalDueAt,
    suggestedDueAt: calc.suggestedDueAt,
    triggerDate: typeof calc.triggerDate === "string" ? calc.triggerDate : calc.originalDueAt,
    ...(typeof calc.parallelDueAt === "string" ? { parallelDueAt: calc.parallelDueAt } : {}),
    ...(typeof calc.earlyWarnDueAt === "string" ? { earlyWarnDueAt: calc.earlyWarnDueAt } : {}),
    ruleVersion: calc.ruleVersion ?? {
      code: "",
      periodValue: 0,
      periodUnit: "",
      verifiedAt: null,
      updatedAt: null,
      triggerKey: null,
      roll: null
    },
    roll: calc.roll ?? { policy: "YES", applied: false, calendarConfigured: false, custody: "UNKNOWN" },
    warnings: Array.isArray(calc.warnings) ? calc.warnings.filter((w): w is string => typeof w === "string") : [],
    warnOriginalDate: Boolean(calc.warnOriginalDate),
    corrections: Array.isArray(calc.corrections) ? (calc.corrections as DeadlineCorrection[]) : [],
    recheck: calc.recheck ?? null
  };
}

// ============ 起算事实日 ============

/** 补录取 fact；送达类取送达日，其次签收时刻的上海日 */
export function resolveTriggerDateKey(input: {
  kind: string;
  servedDate?: string | null;
  factDate?: string | null;
  signedAt?: Date | null;
}): string | null {
  if (input.kind === "BACKFILL") return input.factDate ?? input.servedDate ?? null;
  return input.servedDate ?? instantDayKey(input.signedAt);
}

/** 各类事件的最低事实要求：送达须有送达日或签收时间，提交须有提交时间，补录须有事实日 */
export function assertEventFacts(input: {
  kind: string;
  servedDate?: string | null;
  signedAt?: Date | null;
  submittedAt?: Date | null;
  factDate?: string | null;
}): void {
  if (input.kind === "BACKFILL") {
    if (!input.factDate && !input.servedDate) throw new ActionError("补录起算事实须填写事实日");
    return;
  }
  if (input.kind === "OUR_SUBMISSION") {
    if (!input.submittedAt) throw new ActionError("我方提交须填写提交时间");
    return;
  }
  if (!input.servedDate && !input.signedAt) throw new ActionError("送达事件须填写送达日或签收时间");
}

// ============ 草稿计算 ============

/**
 * 逐条计算草稿。继承期间（管辖异议）不独算：须与答辩规则同时生成并沿用其到期日。
 */
export async function computeDrafts(input: {
  rules: RuleRow[];
  triggerDateKey: string;
  subject: ServiceEventSubject;
  matterCategory?: ProcedureContext["matter"]["category"];
  docType?: string | null;
  allRules?: RuleRow[];
  /** 继承规则的供体到期日（用于更正时供体已确认的情形） */
  donorDueKey?: (code: string) => string | null;
}): Promise<DraftComputation[]> {
  const rawKeys = new Map<string, string>();
  const parallelByRuleId = new Map<string, { rule: RuleRow; rawKey: string; parallelDomicile: "DOMESTIC" | "FOREIGN" }>();
  const rulePool = input.allRules ?? input.rules;
  for (const rule of input.rules) {
    rawKeys.set(rule.id, computeDeadlineKey(input.triggerDateKey, rule.periodValue, rule.periodUnit));
    const cond = ruleConditionOf(rule.code);
    if (cond?.domicile === "FOREIGN" && input.subject.domicile === "UNKNOWN" && input.matterCategory) {
      const pCode = parallelDomesticRuleCode(rule.code, input.matterCategory, input.docType);
      const pRule = pCode ? rulePool.find((r) => r.code === pCode) : undefined;
      if (pRule) {
        parallelByRuleId.set(rule.id, {
          rule: pRule,
          rawKey: computeDeadlineKey(input.triggerDateKey, pRule.periodValue, pRule.periodUnit),
          parallelDomicile: "DOMESTIC"
        });
      }
    } else if (cond?.domicile === "DOMESTIC_DEFAULT" && input.subject.domicile === "UNKNOWN") {
      const pCode = parallelForeignRuleCode(rule.code);
      const pRule = pCode ? rulePool.find((r) => r.code === pCode) : undefined;
      if (pRule) {
        parallelByRuleId.set(rule.id, {
          rule: pRule,
          rawKey: computeDeadlineKey(input.triggerDateKey, pRule.periodValue, pRule.periodUnit),
          parallelDomicile: "FOREIGN"
        });
      }
    }
  }
  const allRawKeys = new Set<string>([...rawKeys.values(), ...[...parallelByRuleId.values()].map((p) => p.rawKey)]);
  const maps = new Map<string, HolidayMap>();
  for (const key of allRawKeys) maps.set(key, await loadHolidayMapForDueKey(key));

  const own: DraftComputation[] = [];
  const inheriting: RuleRow[] = [];
  for (const rule of input.rules) {
    const cond = ruleConditionOf(rule.code);
    if (cond?.inheritsFrom?.length) {
      inheriting.push(rule);
    } else {
      const parallel = parallelByRuleId.get(rule.id);
      const parallelDraft = parallel
        ? computeDeadlineDraft({
            rule: parallel.rule,
            triggerDateKey: input.triggerDateKey,
            subject: { ...input.subject, domicile: parallel.parallelDomicile },
            holidayMap: maps.get(parallel.rawKey)!
          })
        : null;
      own.push(
        computeDeadlineDraft({
          rule,
          triggerDateKey: input.triggerDateKey,
          subject: input.subject,
          holidayMap: maps.get(rawKeys.get(rule.id)!)!,
          parallelDueKey: parallelDraft?.dueKey ?? null,
          parallelRuleName: parallel?.rule.name ?? null
        })
      );
    }
  }
  for (const rule of inheriting) {
    const cond = ruleConditionOf(rule.code)!;
    const donor = own.find((d) => cond.inheritsFrom!.includes(d.ruleCode));
    const overrideDueKey = donor?.dueKey ?? input.donorDueKey?.(rule.code) ?? null;
    if (!overrideDueKey) {
      throw new ActionError(`「${rule.name}」须与一审答辩同步生成（沿用答辩期间，不独算 15 日），请同时勾选答辩规则`);
    }
    own.push(
      computeDeadlineDraft({
        rule,
        triggerDateKey: input.triggerDateKey,
        subject: input.subject,
        holidayMap: maps.get(rawKeys.get(rule.id)!)!,
        overrideDueKey,
        overrideNote: donor ? `沿用「${donor.title}」的到期日` : "沿用答辩期间到期日，不独算 15 日"
      })
    );
  }
  return own;
}

// ============ 接收人与催核通知 ============

/** 程序主办 → 案件主办（供无具体期限行时的送达事件线索复核） */
async function resolveProcedureRecipient(db: Db, procedure: ProcedureContext): Promise<string | null> {
  const lead = procedure.isExternalLead ? null : procedure.leadLawyer;
  const fallback =
    (await qualifiedRecipient(db, procedure.matterId, lead)) ?? (await qualifiedRecipient(db, procedure.matterId, procedure.matter.owner));
  return fallback?.id ?? null;
}

async function notifyEventClueTx(
  db: Db,
  procedure: ProcedureContext,
  eventId: string,
  meta: ServiceEventMeta,
  triggerDateKey: string | null
): Promise<void> {
  const userId = await resolveProcedureRecipient(db, procedure);
  if (!userId) {
    await notifyMissing(db, `ServiceEvent:${eventId}`, new Date());
    return;
  }
  await db.notification.createMany({
    skipDuplicates: true,
    data: [
      {
        id: `eventcheck_${createHash("sha256").update(JSON.stringify([eventId])).digest("hex")}`,
        userId,
        type: "SYSTEM",
        priority: "HIGH",
        title: "待核文书送达线索",
        content: `来源：${serviceEventSourceTypeLabel[meta.source.type]} · ${serviceEventDocTypeLabel[meta.docType]}（${meta.subject.name}）${triggerDateKey ? `，线索日期 ${triggerDateKey}` : ""}。签收与短信仅作线索，请核对回执并补选适用期限规则。`,
        href: matterHref(procedure.matter),
        refType: "ServiceEvent",
        refId: eventId
      }
    ]
  });
}
/** 接收人：事项责任人 → 程序主办 → 案件主办；全无则升级提示接管 */
async function resolveDraftRecipient(db: Db, procedure: ProcedureContext, deadlineId: string): Promise<string | null> {
  if (await responsibilityReady(db)) {
    const rows = await db.$queryRaw<{ assigneeId: string }[]>`SELECT "assigneeId" FROM "WorkResponsibility" WHERE "deadlineId" = ${deadlineId} AND state = 'OPEN'`;
    if (rows[0]) {
      const assignee = await db.user.findUnique({ where: { id: rows[0].assigneeId }, select: RECIPIENT_SELECT });
      const qualified = await qualifiedRecipient(db, procedure.matterId, assignee);
      if (qualified) return qualified.id;
    }
  }
  const lead = procedure.isExternalLead ? null : procedure.leadLawyer;
  const fallback =
    (await qualifiedRecipient(db, procedure.matterId, lead)) ?? (await qualifiedRecipient(db, procedure.matterId, procedure.matter.owner));
  return fallback?.id ?? null;
}

function draftNotificationId(deadlineId: string, dueKey: string): string {
  return `draftcheck_${createHash("sha256").update(JSON.stringify([deadlineId, dueKey])).digest("hex")}`;
}

/** 立即催核：草稿按「期限 + 建议届满日」幂等，日期更正后重新提示 */
export async function notifyDraftReviewTx(
  db: Db,
  procedure: ProcedureContext,
  deadlineId: string,
  title: string,
  dueKey: string,
  warnings: string[]
): Promise<void> {
  const userId = await resolveDraftRecipient(db, procedure, deadlineId);
  if (!userId) {
    await notifyMissing(db, `Deadline:${deadlineId}`, new Date());
    return;
  }
  await db.notification.createMany({
    skipDuplicates: true,
    data: [
      {
        id: draftNotificationId(deadlineId, dueKey),
        userId,
        type: "SYSTEM",
        priority: "HIGH",
        title: "待核期限草稿",
        content: `「${title}」建议届满日 ${dueKey}${warnings.length ? `；${warnings.join("；")}` : ""}。请核对起算事实后确认或说明理由改期。`,
        href: matterHref(procedure.matter),
        refType: "DeadlineDraft",
        refId: deadlineId
      }
    ]
  });
}

async function notifyRecheckTx(
  db: Db,
  procedure: ProcedureContext,
  deadlineId: string,
  title: string,
  suggestedDueKey: string,
  reason: string,
  returned = false
): Promise<void> {
  const userId = await resolveDraftRecipient(db, procedure, deadlineId);
  if (!userId) {
    await notifyMissing(db, `Deadline:${deadlineId}`, new Date());
    return;
  }
  const now = new Date();
  await db.notification.createMany({
    skipDuplicates: true,
    data: [
      {
        id: `recheck_${createHash("sha256").update(JSON.stringify([deadlineId, userId, suggestedDueKey, reason, shDayKey(now)])).digest("hex")}`,
        userId,
        type: "SYSTEM",
        priority: "HIGH",
        title: returned ? "退件关联期限待复核" : "已确认期限待复核",
        content: returned
          ? `「${title}」${reason}。原登记届满日 ${suggestedDueKey} 未变，请核对回执和期限。`
          : `「${title}」的送达事件已更正（${reason}），按新事实重算建议届满日 ${suggestedDueKey}。系统未改动该期限，请复核后自行调整。`,
        href: matterHref(procedure.matter),
        refType: "DeadlineDraft",
        refId: deadlineId
      }
    ]
  });
}

// ============ 登记 ============

export type RegisterEventInput = {
  procedureId: string;
  kind: ServiceEventKind;
  servedDate?: string | null;
  signedAt?: Date | null;
  submittedAt?: Date | null;
  factDate?: string | null;
  meta: ServiceEventMeta;
  /** 律师勾选要生成的规则（空＝只登记事实） */
  ruleIds?: string[];
  /** 来源明细键；手工登记由系统生成，快递 / 短信来源传来源记录键 */
  sourceKey?: string | null;
  resolution?: string;
  supplement?: {id:string;version:number};
};

export type DraftSummary = {
  owner?: string;
  id: string;
  ruleId: string | null;
  category?: string;
  title: string;
  dueKey: string;
  rawDueKey: string | null;
  confirmStatus: string;
  completed: boolean;
  warnings: string[];
  recheck: DeadlineRecheck | null;
};

export type MergeCandidate = {
  deadlineTitles?:string[];
  id: string;
  sourceType: string;
  sourceLabel: string;
  docTypeLabel: string;
  dateKey: string | null;
  occurredAt: string;
};

export type RegisterEventResult = {
  needsResolution?: boolean;
  eventId: string;
  procedureId: string;
  duplicated: boolean;
  triggerDateKey: string | null;
  drafts: DraftSummary[];
  warnings: string[];
  mergeCandidates: MergeCandidate[];
};

const DEADLINE_SUMMARY_SELECT = {
  id: true,
  sourceRuleId: true,
  category: true,
  title: true,
  dueAt: true,
  confirmStatus: true,
  completed: true,
  calc: true
} satisfies Prisma.DeadlineSelect;

function toDraftSummary(row: Prisma.DeadlineGetPayload<{ select: typeof DEADLINE_SUMMARY_SELECT }>): DraftSummary {
  const calc = asCalc(row.calc);
  return {
    id: row.id,
    ruleId: row.sourceRuleId,
    category: row.category,
    title: row.title,
    dueKey: shDayKey(row.dueAt),
    rawDueKey: calc?.originalDueAt ?? null,
    confirmStatus: row.confirmStatus,
    completed: row.completed,
    warnings: calc?.warnings ?? [],
    recheck: calc?.recheck ?? null
  };
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

/** 同一程序下跨来源的同文同人事件（只提示，不合并） */
async function findMergeCandidates(
  db: Db,
  procedureId: string,
  selfId: string,
  meta: ServiceEventMeta,
  kind: string,
  parse: (v: unknown) => ServiceEventMeta | null
): Promise<MergeCandidate[]> {
  const others = await db.serviceEvent.findMany({
    where: { procedureId, id: { not: selfId } },
    select: {deadlines:{select:{title:true}}, id: true, kind: true, meta: true, servedAt: true, factDate: true, signedAt: true, occurredAt: true },
    orderBy: { occurredAt: "desc" },
  });
  const key = subjectKeyOf(meta.subject);
  const out: MergeCandidate[] = [];
  for (const row of others) {
    if (row.kind !== kind) continue;
    const other = parseServiceEventMeta(row.meta, parse);
    if (other.voided || other.linkedEventId) continue;
    if (other.docType !== meta.docType) continue;
    if (other.source.type === meta.source.type) continue;
    if (subjectKeyOf(other.subject) !== key) continue;
    out.push({
      id: row.id,
      deadlineTitles:row.deadlines?.map(d=>d.title),
      sourceType: other.source.type,
      sourceLabel: serviceEventSourceTypeLabel[other.source.type],
      docTypeLabel: serviceEventDocTypeLabel[other.docType],
      dateKey: triggerDateKeyOf(row),
      occurredAt: row.occurredAt.toISOString()
    });
  }
  return out;
}

/** 核对附件归属，防止送达事件引用其他案件的材料。 */
async function assertEventReferencesTx(
  tx: Db,
  procedure: { id: string; matterId: string },
  meta: ServiceEventMeta
): Promise<void> {
  const docId = meta.source.documentId?.trim();
  if (docId) {
    const doc = await tx.document.findFirst({
      where: { id: docId, matterId: procedure.matterId, deletedAt: null },
      select: { id: true }
    });
    if (!doc) throw new ActionError("关联的案件材料不存在或不属于本案");
  }
}

export async function registerServiceEventTx(
  tx: Db,
  actor: { id: string },
  input: RegisterEventInput,
  parse: (v: unknown) => ServiceEventMeta | null
): Promise<RegisterEventResult> {
  const procedure = await loadProcedureContext(tx, input.procedureId);
  let meta = {...input.meta};
  delete meta.linkedEventId;
  if (meta.voided) throw new ActionError("事件不能以作废状态登记");

  assertEventFacts(input);
  await assertEventReferencesTx(tx, procedure, meta);
  const triggerDateKey = resolveTriggerDateKey(input);
  const sourceKey =
    input.sourceKey ??
    buildManualSourceKey({
      procedureId: input.procedureId,
      kind: input.kind,
      docType: meta.docType,
      subject: meta.subject,
      receiptRef: meta.source.receiptRef,
      dateKey: triggerDateKey
    });

  let ruleIds = [...new Set(input.ruleIds ?? [])];
  if (ruleIds.length && !triggerDateKey) {
    throw new ActionError("生成期限草稿须先填写起算事实日期（送达日 / 签收时间 / 补录事实日）");
  }

  // 跨来源先核对，选择追加凭证时保留本次独立来源但不再次推算期限。
  const mergeCandidates = input.kind==="OUR_SUBMISSION" || input.supplement ? []
    : await findMergeCandidates(tx,input.procedureId,"",meta,input.kind,parse);
  if (mergeCandidates.length && !input.resolution && ruleIds.length) {
    return {eventId:"",procedureId:input.procedureId,duplicated:false,needsResolution:true,
      triggerDateKey,drafts:[],warnings:["发现可能为同一文书送达的记录，请先核对"],mergeCandidates};
  }
  if (input.resolution && input.resolution!=="DISTINCT"){
    if(!mergeCandidates.some(candidate=>candidate.id===input.resolution))throw new ActionError("原送达记录已变化，请刷新核对");
    meta.linkedEventId=input.resolution;
    ruleIds=[];
  }

  // 登记：createMany + skipDuplicates，重复来源键不毒化事务
  const inserted = await tx.serviceEvent.createMany({
    data: [
      {
        procedureId: input.procedureId,
        kind: input.kind,
        sourceKey,
        servedAt: input.servedDate ? dateColumnFromKey(input.servedDate) : null,
        signedAt: input.signedAt ?? null,
        submittedAt: input.submittedAt ?? null,
        factDate: input.factDate ? dateColumnFromKey(input.factDate) : null,
        meta: asJson(meta),
        actorId: actor.id
      }
    ],
    skipDuplicates: true
  });
  const event = await tx.serviceEvent.findUnique({ where: { sourceKey }, select: { id: true, procedureId: true, meta:true, servedAt:true, signedAt:true, factDate:true } });
  if (!event) throw new ActionError("送达事件登记失败，请重试");

  const donorDays=new Map<string,string>();
  if (inserted.count === 0) {
    const existing = await tx.deadline.findMany({ where: { originId: event.id }, select: DEADLINE_SUMMARY_SELECT, orderBy: { dueAt: "asc" } });
    const stored=triggerDateKeyOf(event);
    const existingRules=new Set(existing.map(d=>d.sourceRuleId));
    ruleIds=ruleIds.filter(id=>!existingRules.has(id));
    if(input.supplement){
      const savedMeta=parseServiceEventMeta(event.meta,parse);
      if(event.id!==input.supplement.id||savedMeta.version!==input.supplement.version||savedMeta.voided||savedMeta.linkedEventId)
        throw new ActionError("送达记录已变化或仅作补充凭证，请从主记录重新核对");
      meta=savedMeta;
      for(const d of existing){
        const calc=asCalc(d.calc);
        if(!d.completed && calc?.ruleVersion?.code && !calc.recheck)donorDays.set(calc.ruleVersion.code,shDayKey(d.dueAt));
      }
    }
    if (!input.supplement || !ruleIds.length) return {
      eventId: event.id,
      procedureId: event.procedureId,
      duplicated: true,
      triggerDateKey: stored,
      drafts: existing.map(toDraftSummary),
      warnings: [stored!==triggerDateKey ? "该来源已登记，本次输入日期未保存。请到案件送达记录更正事实后补选规则" :
        ruleIds.length ? "该来源已登记，请在案件送达记录中补选尚未生成的规则" : "同一来源明细键的事件已登记，本次未重复生成"],
      mergeCandidates: []
    };
  }

  // 规则校验：存在、启用、已核验、类别与程序适用、主体条件不明确不符
  let drafts: DraftSummary[] = [];
  const warnings: string[] = [];
  if (ruleIds.length) {
    const rules = await loadActiveRules(tx, ruleIds);
    if (rules.length !== ruleIds.length) throw new ActionError("部分规则不存在、未启用或未经核验，请刷新后重试");
    for (const rule of rules) {
      if (!categoryApplies(rule, procedure.matter.category)) throw new ActionError(`「${rule.name}」不适用于本案案件类别`);
      if (!procedureApplies(rule, procedure.type)) throw new ActionError(`「${rule.name}」不适用于当前程序`);
      const condition = checkRuleCondition(ruleConditionOf(rule.code), meta.subject);
      if (condition.status === "VIOLATED") throw new ActionError(`「${rule.name}」不适用：${condition.message}`);
      if (condition.status === "UNKNOWN") warnings.push(`「${rule.name}」${condition.message}`);
    }
    const allRules = meta.subject.domicile === "UNKNOWN" ? await loadActiveRules(tx) : rules;
    const computations = await computeDrafts({
      rules,
      allRules,
      matterCategory: procedure.matter.category,
      docType: meta.docType,
      triggerDateKey: triggerDateKey!,
      donorDueKey:code=>{
        const days=new Set((ruleConditionOf(code)?.inheritsFrom??[]).flatMap(key=>donorDays.get(key)??[]));
        if(days.size>1)throw new ActionError("关联期限日期不一致，请先核对原事件");
        return [...days][0]??null;
      },
      subject: meta.subject
    });
    for (const c of computations) warnings.push(...c.warnings.map((w) => `「${c.title}」${w}`));

    // 同事务建 PENDING 草稿；同一事件同一规则只有一行（UNIQUE(origin, sourceRuleId)）
    await tx.deadline.createMany({
      data: computations.map((c) => ({
        procedureId: input.procedureId,
        title: c.title,
        category: c.category,
        dueAt: c.dueAt,
        basis: c.basis,
        remindDays: c.remindDays,
        sourceRuleId: c.ruleId,
        startFact: c.startFact,
        sourceDocumentId: meta.source.documentId ?? null,
        confirmStatus: "PENDING" as const,
        originId: event.id,
        calc: asJson(c.calc)
      })),
      skipDuplicates: true
    });
    const rows = await tx.deadline.findMany({ where: { originId: event.id }, select: DEADLINE_SUMMARY_SELECT, orderBy: { dueAt: "asc" } });
    drafts = rows.filter(row=>row.sourceRuleId && ruleIds.includes(row.sourceRuleId)).map(toDraftSummary);
    const byRule = new Map(computations.map((c) => [c.ruleId, c]));
    for (const row of rows) {
      const c = row.sourceRuleId ? byRule.get(row.sourceRuleId) : null;
      if (!c) continue;
      await notifyDraftReviewTx(tx, procedure, row.id, row.title, c.dueKey, c.warnings);
      await auditTx(tx, {
        userId: actor.id,
        action: "DEADLINE_DRAFT_CREATE",
        targetType: "Deadline",
        targetId: row.id,
        detail: {
          origin: event.id,
          sourceRuleId: row.sourceRuleId,
          ruleCode: c.ruleCode,
          triggerDate: c.triggerDateKey,
          originalDueAt: c.rawDueKey,
          suggestedDueAt: c.dueKey,
          rolled: c.rolled
        }
      });
    }
  }

  if (
    drafts.length === 0 &&
    input.kind !== "OUR_SUBMISSION" &&
    meta.source.type !== "MANUAL" &&
    meta.verification.status !== "VERIFIED"
  ) {
    await notifyEventClueTx(tx, procedure, event.id, meta, triggerDateKey);
  }

  await recordTimelineEvent(tx, {
    matterId: procedure.matterId,
    eventType: "SERVICE_EVENT_REGISTERED",
    title: `${input.supplement?"补充期限规则":meta.linkedEventId?"追加送达凭证":"登记文书送达"}：${serviceEventKindLabel[input.kind]}·${serviceEventDocTypeLabel[meta.docType]}`,
    content: `${meta.subject.name}${triggerDateKey ? `；${meta.verification.status==="VERIFIED"?"起算事实日":"待核日期"} ${triggerDateKey}` : ""}${drafts.length ? `；生成 ${drafts.length} 条待核期限草稿` : ""}`,
    refType: "ServiceEvent",
    refId: event.id
  });
  await auditTx(tx, {
    userId: actor.id,
    action: "SERVICE_EVENT_REGISTER",
    targetType: "ServiceEvent",
    targetId: event.id,
    detail: {
      procedureId: input.procedureId,
      kind: input.kind,
      docType: meta.docType,
      source: meta.source.type,
      triggerDate: triggerDateKey,
      draftCount: drafts.length, linkedEventId:meta.linkedEventId, addedRules:input.supplement ? ruleIds : undefined
    }
  });

  if (meta.linkedEventId) warnings.unshift("已作为原事件的补充凭证保留，未重复生成期限");
  if (mergeCandidates.length && !input.resolution) {
    warnings.unshift(`同一程序下已有同文种、同主体的${mergeCandidates.map((m) => m.sourceLabel).join("、")}来源事件，请核对是否同一文书送达，避免重复生成期限`);
  }

  return { eventId: event.id, procedureId: event.procedureId, duplicated: false, triggerDateKey, drafts, warnings, mergeCandidates };
}

// ============ 更正 ============

export type CorrectEventInput = {
  id: string;
  reason: string;
  /** undefined＝不改；null＝清空 */
  servedDate?: string | null;
  factDate?: string | null;
  signedAt?: Date | null;
  submittedAt?: Date | null;
  /** 整体替换主体 / 方式 / 文种 / 备注 / 核验状态 / 关联节点（来源、版本、作废状态不可替换） */
  meta?: ServiceEventMeta;
};

export type CorrectEventResult = {
  eventId: string;
  version: number;
  updatedDraftIds: string[];
  recheckIds: string[];
  warnings: string[];
};

export async function correctServiceEventTx(
  tx: Db,
  actor: { id: string },
  input: CorrectEventInput,
  parse: (v: unknown) => ServiceEventMeta | null
): Promise<CorrectEventResult> {
  const existing = await tx.serviceEvent.findUnique({
    where: { id: input.id },
    select: { id: true, procedureId: true, kind: true, sourceKey: true, servedAt: true, signedAt: true, submittedAt: true, factDate: true, meta: true }
  });
  if (!existing) throw new ActionError("送达事件不存在");
  const procedure = await loadProcedureContext(tx, existing.procedureId);
  const oldMeta = parseServiceEventMeta(existing.meta, parse);
  if (input.meta && input.meta.version !== oldMeta.version) throw new ActionError("送达记录已更新，请刷新后再更正");
  if (oldMeta.voided) throw new ActionError("该事件已作废，不能更正");

  const now = new Date();
  const nowIso = now.toISOString();
  const servedDate = input.servedDate === undefined ? dateColumnKey(existing.servedAt) : input.servedDate;
  const factDate = input.factDate === undefined ? dateColumnKey(existing.factDate) : input.factDate;
  const signedAt = input.signedAt === undefined ? existing.signedAt : input.signedAt;
  const submittedAt = input.submittedAt === undefined ? existing.submittedAt : input.submittedAt;

  const changes: Record<string, unknown> = {};
  if (servedDate !== dateColumnKey(existing.servedAt)) changes.servedDate = [dateColumnKey(existing.servedAt), servedDate];
  if (factDate !== dateColumnKey(existing.factDate)) changes.factDate = [dateColumnKey(existing.factDate), factDate];
  if ((signedAt?.getTime() ?? null) !== (existing.signedAt?.getTime() ?? null)) {
    changes.signedAt = [existing.signedAt?.toISOString() ?? null, signedAt?.toISOString() ?? null];
  }
  if ((submittedAt?.getTime() ?? null) !== (existing.submittedAt?.getTime() ?? null)) {
    changes.submittedAt = [existing.submittedAt?.toISOString() ?? null, submittedAt?.toISOString() ?? null];
  }

  let nextMeta: ServiceEventMeta = oldMeta;
  if (input.meta) {
    for (const key of ["subject", "method", "docType", "notes", "verification", "procedureNote"] as const) {
      if (JSON.stringify(oldMeta[key]) !== JSON.stringify(input.meta[key])) changes[key] = [oldMeta[key], input.meta[key]];
    }
    nextMeta = {
      ...input.meta,
      source: oldMeta.source,
      linkedEventId:oldMeta.linkedEventId,
      verification: { ...input.meta.verification, by: actor.id, at: nowIso },
      version: oldMeta.version + 1,
      versions: oldMeta.versions,
      voided: null
    };
  }
  if (nextMeta.verification.status==="VERIFIED" && oldMeta.source.type==="SMS" && !servedDate) {
    throw new ActionError("请先核对回证，填写实际送达日");
  }
  if (!Object.keys(changes).length) throw new ActionError("未检测到更正内容");
  assertEventFacts({ kind: existing.kind, servedDate, signedAt, submittedAt, factDate });
  await assertEventReferencesTx(tx, procedure, nextMeta);
  nextMeta = {
    ...nextMeta,
    version: oldMeta.version + 1,
    versions: [...oldMeta.versions, { at: nowIso, by: actor.id, reason: input.reason, changes }]
  };

  const triggerDateKey = resolveTriggerDateKey({ kind: existing.kind, servedDate, factDate, signedAt });
  const nextSourceKey =
    oldMeta.source.type === "MANUAL"
      ? buildManualSourceKey({
          procedureId: existing.procedureId,
          kind: existing.kind,
          docType: nextMeta.docType,
          subject: nextMeta.subject,
          receiptRef: nextMeta.source.receiptRef,
          dateKey: triggerDateKey
        })
      : existing.sourceKey;

  if (nextSourceKey !== existing.sourceKey) {
    const clash = await tx.serviceEvent.findUnique({ where: { sourceKey: nextSourceKey }, select: { id: true } });
    if (clash && clash.id !== existing.id) {
      throw new ActionError("更正后与既有送达事件重复（同一程序、同一文种、同一主体、同一文书标识、同一日），请核对");
    }
  }

  try {
    await tx.serviceEvent.update({
      where: { id: existing.id },
      data: {
        sourceKey: nextSourceKey,
        servedAt: servedDate ? dateColumnFromKey(servedDate) : null,
        factDate: factDate ? dateColumnFromKey(factDate) : null,
        signedAt: signedAt ?? null,
        submittedAt: submittedAt ?? null,
        meta: asJson(nextMeta)
      }
    });
    if(existing.kind==="OUR_SUBMISSION")await (await import("@/server/tasks/companion-links")).reviewSubmission(tx,actor.id,existing.id,"提交事件已更正");
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ActionError("更正后与既有送达事件重复（同一程序、同一文种、同一主体、同一文书标识、同一日），请核对");
    }
    throw err;
  }

  // 关联期限：待核草稿重算；已确认 / 已调整 / 已办结的仅提示复核，不覆盖
  const linked = await tx.deadline.findMany({
    where: { originId: existing.id },
    select: { ...DEADLINE_SUMMARY_SELECT, basis: true, startFact: true },
    orderBy: { dueAt: "asc" }
  });
  const ruleIds = [...new Set(linked.map((d) => d.sourceRuleId).filter((id): id is string => Boolean(id)))];
  const rules = ruleIds.length ? await tx.deadlineRule.findMany({ where: { id: { in: ruleIds } }, select: RULE_SELECT }) : [];
  const ruleById = new Map(rules.map((r) => [r.id, r]));

  const updatedDraftIds: string[] = [];
  const recheckIds: string[] = [];
  const warnings: string[] = [];
  const effectiveDueKey = new Map<string, string>();
  for (const d of linked) effectiveDueKey.set(d.id, shDayKey(d.dueAt));

  if (triggerDateKey) {
    const allRules = nextMeta.subject.domicile === "UNKNOWN" ? await loadActiveRules(tx) : rules;
    const own = linked.filter((d) => d.sourceRuleId && ruleById.has(d.sourceRuleId) && !ruleConditionOf(ruleById.get(d.sourceRuleId)!.code)?.inheritsFrom?.length);
    const computations = own.length
      ? await computeDrafts({
          rules: own.map((d) => ruleById.get(d.sourceRuleId!)!),
          allRules,
          matterCategory: procedure.matter.category,
          docType: nextMeta.docType,
          triggerDateKey,
          subject: nextMeta.subject
        })
      : [];
    const byRule = new Map(computations.map((c) => [c.ruleId, c]));

    const inheriting = linked.filter((d) => d.sourceRuleId && ruleById.has(d.sourceRuleId) && ruleConditionOf(ruleById.get(d.sourceRuleId)!.code)?.inheritsFrom?.length);
    const inheritedDrafts = new Map<string, DraftComputation>();
    for (const d of inheriting) {
      const rule = ruleById.get(d.sourceRuleId!)!;
      const isInheritingDraft = d.confirmStatus === "PENDING" && !d.completed;
      const donors = linked.filter((x) => x.sourceRuleId && ruleConditionOf(rule.code)?.inheritsFrom?.includes(ruleById.get(x.sourceRuleId)?.code ?? ""));
      const donorKey = donors
        .map((x) => {
          const recomputedDonor = x.sourceRuleId ? byRule.get(x.sourceRuleId)?.dueKey : undefined;
          const donorIsDraft = x.confirmStatus === "PENDING" && !x.completed;
          // 继承草稿重算时：若供体也是待核草稿则取供体新算日，若供体已确认/改期则沿用供体现值；继承项本身已确认需比对复核建议日时取供体新算日
          if (!isInheritingDraft) return recomputedDonor ?? effectiveDueKey.get(x.id);
          return donorIsDraft ? (recomputedDonor ?? effectiveDueKey.get(x.id)) : effectiveDueKey.get(x.id);
        })
        .find((k): k is string => Boolean(k));
      if (!donorKey) continue;
      const [draft] = await computeDrafts({ rules: [rule], triggerDateKey, subject: nextMeta.subject, donorDueKey: () => donorKey });
      if (draft) inheritedDrafts.set(d.id, draft);
    }

    for (const d of linked) {
      if (!d.sourceRuleId) continue;
      const draft = byRule.get(d.sourceRuleId) ?? inheritedDrafts.get(d.id);
      if (!draft) continue;
      const oldCalc = asCalc(d.calc);
      const isDraft = d.confirmStatus === "PENDING" && !d.completed;
      if (isDraft) {
        // 退件尚未核实，不能因补记备注而撤销待复核标记、重排届满日。
        if (nextMeta.verification.status === "NEEDS_CHECK" && oldCalc?.recheck) {
          warnings.push(`「${d.title}」须先核实送达情况，原期限未变`);
          continue;
        }
        const dueChanged = d.dueAt.getTime() !== draft.dueAt.getTime();
        await tx.deadline.update({
          where: { id: d.id },
          data: {
            ...(dueChanged ? { dueAt: draft.dueAt } : {}),
            title: draft.title,
            basis: draft.basis,
            startFact: draft.startFact,
            calc: asJson({ ...draft.calc, corrections: oldCalc?.corrections ?? [], recheck: null })
          }
        });
        if (dueChanged) await syncCompanionDates(tx, actor.id, procedure.matterId, "DEADLINE", d.id, d.dueAt, draft.dueAt);
        if (dueChanged) await retireScheduleReminders(tx, "Deadline", d.id);
        effectiveDueKey.set(d.id, draft.dueKey);
        updatedDraftIds.push(d.id);
        warnings.push(...draft.warnings.map((w) => `「${draft.title}」${w}`));
        await notifyDraftReviewTx(tx, procedure, d.id, draft.title, draft.dueKey, draft.warnings);
        await auditTx(tx, {
          userId: actor.id,
          action: "DEADLINE_DRAFT_RECOMPUTE",
          targetType: "Deadline",
          targetId: d.id,
          detail: { origin: existing.id, previousDueAt: shDayKey(d.dueAt), suggestedDueAt: draft.dueKey, reason: input.reason }
        });
        continue;
      }
      // 已确认 / 已调整 / 已办结：不改 dueAt，仅在建议日与现值不同时提示复核
      if (draft.dueKey === shDayKey(d.dueAt)) continue;
      const recheck: DeadlineRecheck = { at: nowIso, by: actor.id, reason: input.reason, suggestedDueAt: draft.dueKey };
      if (oldCalc) {
        await tx.deadline.update({ where: { id: d.id }, data: { calc: asJson({ ...oldCalc, recheck }) } });
      }
      recheckIds.push(d.id);
      await notifyRecheckTx(tx, procedure, d.id, d.title, draft.dueKey, input.reason);
      await auditTx(tx, {
        userId: actor.id,
        action: "DEADLINE_RECHECK_FLAG",
        targetType: "Deadline",
        targetId: d.id,
        detail: { origin: existing.id, currentDueAt: shDayKey(d.dueAt), suggestedDueAt: draft.dueKey, reason: input.reason }
      });
    }
  } else if (existing.kind !== "OUR_SUBMISSION") {
    warnings.push("起算事实日期缺失：未重算关联期限，请补录日期后再次更正");
    for (const d of linked) {
      const oldCalc = asCalc(d.calc);
      if (!oldCalc) continue;
      const nextWarnings = [...oldCalc.warnings, `起算事实日期已清空（${nowIso.slice(0, 10)}），请补录后重新计算`];
      await tx.deadline.update({ where: { id: d.id }, data: { calc: asJson({ ...oldCalc, warnings: nextWarnings }) } });
    }
  }

  await recordTimelineEvent(tx, {
    matterId: procedure.matterId,
    eventType: "SERVICE_EVENT_CORRECTED",
    title: `更正文书送达：${serviceEventDocTypeLabel[nextMeta.docType]}（${nextMeta.subject.name}）`,
    content: `${input.reason}；版本 ${nextMeta.version}${updatedDraftIds.length ? `；重算 ${updatedDraftIds.length} 条待核草稿` : ""}${recheckIds.length ? `；${recheckIds.length} 条已确认期限待复核` : ""}`,
    refType: "ServiceEvent",
    refId: existing.id
  });
  await auditTx(tx, {
    userId: actor.id,
    action: "SERVICE_EVENT_CORRECT",
    targetType: "ServiceEvent",
    targetId: existing.id,
    detail: { reason: input.reason, version: nextMeta.version, changes, updatedDraftIds, recheckIds }
  });

  return { eventId: existing.id, version: nextMeta.version, updatedDraftIds, recheckIds, warnings };
}

// ============ 作废 ============

export async function voidServiceEventTx(
  tx: Db,
  actor: { id: string },
  input: { id: string; reason: string },
  parse: (v: unknown) => ServiceEventMeta | null
): Promise<{ eventId: string }> {
  const existing = await tx.serviceEvent.findUnique({ where: { id: input.id }, select: { id: true, procedureId: true, meta: true } });
  if (!existing) throw new ActionError("送达事件不存在");
  const procedure = await loadProcedureContext(tx, existing.procedureId);
  const meta = parseServiceEventMeta(existing.meta, parse);
  if (meta.voided) throw new ActionError("该事件已作废");
  const open = await tx.deadline.count({ where: { originId: existing.id, completed: false } });
  if (open) throw new ActionError("该事件尚有未处置的期限，请先确认、忽略或办结后再作废事件");

  const nowIso = new Date().toISOString();
  const nextMeta: ServiceEventMeta = {
    ...meta,
    version: meta.version + 1,
    versions: [...meta.versions, { at: nowIso, by: actor.id, reason: `作废：${input.reason}`, changes: { voided: [null, input.reason] } }],
    voided: { at: nowIso, by: actor.id, reason: input.reason }
  };
  await tx.serviceEvent.update({ where: { id: existing.id }, data: { meta: asJson(nextMeta) } });
  await (await import("@/server/tasks/companion-links")).reviewSubmission(tx,actor.id,existing.id,"提交事件已作废");

  await recordTimelineEvent(tx, {
    matterId: procedure.matterId,
    eventType: "SERVICE_EVENT_VOIDED",
    title: `作废文书送达：${serviceEventDocTypeLabel[meta.docType]}（${meta.subject.name}）`,
    content: input.reason,
    refType: "ServiceEvent",
    refId: existing.id
  });
  await auditTx(tx, {
    userId: actor.id,
    action: "SERVICE_EVENT_VOID",
    targetType: "ServiceEvent",
    targetId: existing.id,
    detail: { reason: input.reason, version: nextMeta.version }
  });
  return { eventId: existing.id };
}

// ============ 读取与预览 ============

export type ServiceEventView = {
  id: string;
  kind: string;
  kindLabel: string;
  occurredAt: string;
  servedDate: string | null;
  factDate: string | null;
  signedAt: string | null;
  submittedAt: string | null;
  triggerDateKey: string | null;
  meta: ServiceEventMeta;
  deadlines: DraftSummary[];
};

export async function listServiceEventsData(
  db: Db,
  procedureId: string,
  parse: (v: unknown) => ServiceEventMeta | null,
  opts?: { includeAttachments?: boolean }
): Promise<ServiceEventView[]> {
  const includeAttachments = opts?.includeAttachments ?? true;
  const rows = await db.serviceEvent.findMany({
    where: { procedureId },
    select: {
      id: true,
      kind: true,
      occurredAt: true,
      servedAt: true,
      factDate: true,
      signedAt: true,
      submittedAt: true,
      meta: true,
      deadlines: { select: { ...DEADLINE_SUMMARY_SELECT, responsibility:{select:{assignee:{select:{name:true}}}} }, orderBy: { dueAt: "asc" } }
    },
    orderBy: { occurredAt: "desc" },
    take: 200
  });
  return rows.map((row) => {
    const rawMeta = parseServiceEventMeta(row.meta, parse);
    const meta = includeAttachments
      ? rawMeta
      : { ...rawMeta, source: { ...rawMeta.source, documentId: null } };
    return {
      id: row.id,
      kind: row.kind,
      kindLabel: serviceEventKindLabel[row.kind as ServiceEventKind] ?? row.kind,
      occurredAt: row.occurredAt.toISOString(),
      servedDate: dateColumnKey(row.servedAt),
      factDate: dateColumnKey(row.factDate),
      signedAt: row.signedAt?.toISOString() ?? null,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      triggerDateKey: triggerDateKeyOf(row),
      meta,
      deadlines: row.deadlines.map(d=>({...toDraftSummary(d),owner:d.responsibility?.assignee.name}))
    };
  });
}

export type CandidatePreview = {
  ruleId: string;
  code: string;
  name: string;
  category: string;
  periodValue: number;
  periodUnit: string;
  legalBasis: string;
  legalBasisUrl: string | null;
  verifiedAt: string | null;
  triggerLabel: string;
  triggerKey: string | null;
  status: RuleCandidate["status"];
  selectable: boolean;
  blockedReason: string | null;
  reviewNote: string | null;
  inheritsFrom: string[] | null;
  conditionMessage: string;
  missing: string[];
  draft: { title: string; dueKey: string; rawDueKey: string; rolled: boolean; warnings: string[]; startFact: string; basis: string; inherited: boolean } | null;
};

export async function previewCandidatesData(
  db: Db,
  input: { procedureId: string; kind: string; docType: string; subject: ServiceEventSubject; servedDate?: string | null; factDate?: string | null; signedAt?: Date | null }
): Promise<{ triggerDateKey: string | null; candidates: CandidatePreview[] }> {
  const procedure = await loadProcedureContext(db, input.procedureId);
  const rules = await loadActiveRules(db);
  const candidates = evaluateRuleCandidates({
    kind: input.kind,
    docType: input.docType,
    subject: input.subject,
    procedureType: procedure.type,
    matterCategory: procedure.matter.category,
    rules
  });
  const triggerDateKey = resolveTriggerDateKey(input);
  const nonInheritingComputed = new Map<string, DraftComputation>();
  if (triggerDateKey) {
    for (const c of candidates) {
      if (!c.selectable || c.inheritsFrom?.length) continue;
      const [computed] = await computeDrafts({
        rules: [c.rule],
        allRules: rules,
        matterCategory: procedure.matter.category,
        docType: input.docType,
        triggerDateKey,
        subject: input.subject
      });
      if (computed) nonInheritingComputed.set(c.rule.code, computed);
    }
  }
  const out: CandidatePreview[] = [];
  for (const c of candidates) {
    let draft: CandidatePreview["draft"] = null;
    if (triggerDateKey && c.selectable) {
      let computed: DraftComputation;
      if (c.inheritsFrom?.length) {
        const donorCandidates = candidates.filter((d) => c.inheritsFrom!.includes(d.rule.code) && d.selectable);
        const preferredDonor = donorCandidates.find((d) => d.status === "AUTO") ?? donorCandidates[0];
        const donorDraft = preferredDonor ? nonInheritingComputed.get(preferredDonor.rule.code) : undefined;
        computed = computeDeadlineDraft({
          rule: c.rule,
          triggerDateKey,
          subject: input.subject,
          holidayMap: await loadHolidayMapForDueKey(computeDeadlineKey(triggerDateKey, c.rule.periodValue, c.rule.periodUnit)),
          overrideDueKey: donorDraft?.dueKey ?? null,
          overrideNote: donorDraft ? `沿用「${donorDraft.title}」的到期日` : null
        });
      } else {
        computed = nonInheritingComputed.get(c.rule.code)!;
      }
      draft = {
        title: computed.title,
        dueKey: computed.dueKey,
        rawDueKey: computed.rawDueKey,
        rolled: computed.rolled,
        warnings: computed.warnings,
        startFact: computed.startFact,
        basis: computed.basis,
        inherited: Boolean(c.inheritsFrom?.length)
      };
    }
    out.push({
      ruleId: c.rule.id,
      code: c.rule.code,
      name: c.rule.name,
      category: c.rule.category,
      periodValue: c.rule.periodValue,
      periodUnit: c.rule.periodUnit,
      legalBasis: c.rule.legalBasis,
      legalBasisUrl: c.rule.legalBasisUrl,
      verifiedAt: c.rule.verifiedAt ? new Date(c.rule.verifiedAt).toISOString() : null,
      triggerLabel: c.rule.triggerLabel,
      triggerKey: c.rule.triggerKey,
      status: c.status,
      selectable: c.selectable,
      blockedReason: c.blockedReason,
      reviewNote: c.reviewNote,
      inheritsFrom: c.inheritsFrom,
      conditionMessage: c.condition.message,
      missing: c.condition.missing,
      draft
    });
  }
  return { triggerDateKey, candidates: out };
}

// ============ 快递退签 / 退回联动标记待复核 ============

export async function flagExpressReturnedEventsTx(
  tx: Db,
  actor: { id: string },
  input: {
    matterId: string;
    expressId: string;
    trackingNo: string;
    state: string;
    tracesSnapshot: TraceSnapshotItem[];
  },
  parse: (v: unknown) => ServiceEventMeta | null
): Promise<{ flaggedEventIds: string[]; flaggedDeadlineIds: string[] }> {
  const rows = await tx.serviceEvent.findMany({
    where: { procedure: { matterId: input.matterId } },
    select: {
      id: true,
      procedureId: true,
      meta: true,kind:true,
      deadlines: { select: DEADLINE_SUMMARY_SELECT }
    }
  });
  const nowIso = new Date().toISOString();
  const reason = `快递（${input.trackingNo}）物流状态变更为「${input.state}」，请核对送达或交邮效力`;
  const flaggedEventIds: string[] = [];
  const flaggedDeadlineIds: string[] = [];

  for (const row of rows) {
    const meta = parseServiceEventMeta(row.meta, parse);
    if (meta.voided) continue;
    if (meta.source.type !== "EXPRESS" || meta.source.expressId !== input.expressId) continue;

    if (meta.verification.status === "NEEDS_CHECK" && meta.verification.note === reason) continue;
    const procedure = await loadProcedureContext(tx, row.procedureId);
    const nextMeta: ServiceEventMeta = {
      ...meta,
      source: {
        ...meta.source,
        ...(input.tracesSnapshot.length ? { tracesSnapshot: input.tracesSnapshot } : {})
      },
      verification: {
        status: "NEEDS_CHECK",
        by: actor.id,
        at: nowIso,
        note: reason
      },
      version: meta.version + 1,
      versions: [
        ...meta.versions,
        {
          at: nowIso,
          by: actor.id,
          reason,
          changes: { expressState: [null, input.state] }
        }
      ]
    };
    await tx.serviceEvent.update({
      where: { id: row.id },
      data: { meta: asJson(nextMeta) }
    });
    if(row.kind==="OUR_SUBMISSION")await (await import("@/server/tasks/companion-links")).reviewSubmission(tx,actor.id,row.id,"交邮记录出现退件");
    flaggedEventIds.push(row.id);

    await auditTx(tx, {
      userId: actor.id,
      action: "SERVICE_EVENT_RECHECK_FLAG",
      targetType: "ServiceEvent",
      targetId: row.id,
      detail: { expressId: input.expressId, trackingNo: input.trackingNo, state: input.state, version: nextMeta.version }
    });

    const openDeadlines = row.deadlines.filter((d) => !d.completed);
    if (openDeadlines.length === 0) {
      await notifyEventClueTx(tx, procedure, row.id, nextMeta, null);
    }
    for (const d of openDeadlines) {
      const dueKey = shDayKey(d.dueAt);
      const oldCalc = asCalc(d.calc);
      const recheck: DeadlineRecheck = {
        at: nowIso,
        by: actor.id,
        reason,
        suggestedDueAt: dueKey
      };
      if (oldCalc) {
        await tx.deadline.update({
          where: { id: d.id },
          data: {
            calc: asJson({
              ...oldCalc,
              warnings: [...new Set([...oldCalc.warnings, reason])],
              recheck
            })
          }
        });
      }
      flaggedDeadlineIds.push(d.id);
      await notifyRecheckTx(tx, procedure, d.id, d.title, dueKey, reason, true);
      await auditTx(tx, {
        userId: actor.id,
        action: "DEADLINE_RECHECK_FLAG",
        targetType: "Deadline",
        targetId: d.id,
        detail: { origin: row.id, expressId: input.expressId, state: input.state, currentDueAt: dueKey }
      });
    }
  }
  return { flaggedEventIds, flaggedDeadlineIds };
}
