/**
 * 第4步：事件 → 规则匹配与期限草稿计算（纯函数，无数据库依赖）。
 *
 * 匹配维度：案件类别、程序、地位（主体）、文种、事件（设计稿「事件映射与例外」）。
 * 只处理「启用且已核验」的规则；期限草稿一律 PENDING，须律师确认才生效。
 *
 * 口径（设计稿）：
 * - 规则缺结构化起算键（triggerKey）不自动生成，由律师在规则列表中选用；
 * - 管辖异议不独算 15 日，继承答辩期间；
 * - 涉外与在押无结构化字段，按 meta 记录，由律师选用规则；
 * - 未知时并列两日期、按较早日预警，核清再确认。
 *
 * 本模块不含任何法条内容：期间、起算、依据全部来自 DeadlineRule。
 */
import type { DeadlineCategory, DeadlinePeriodUnit, MatterCategory, ProcedureType } from "@prisma/client";
import { computeDeadlineKey, dueAtFromKey, periodLabel } from "@/lib/deadline-rules";
import { applyRollPolicy, type CustodyStatus, type HolidayMap } from "@/lib/calendar/holidays";
import {
  deriveTriggerKeys,
  serviceEventAwardTypeLabel,
  serviceEventDocTypeLabel,
  serviceEventRoleLabel,
  type ServiceEventSubject
} from "./vocab";

// ============ 规则行（服务端查询结果的可序列化子集）============

export type RuleRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  triggerLabel: string;
  periodValue: number;
  periodUnit: DeadlinePeriodUnit;
  category: DeadlineCategory;
  legalBasis: string;
  legalBasisUrl: string | null;
  verifiedAt: Date | string | null;
  applicableProcedures: ProcedureType[];
  applicableCategories: MatterCategory[];
  remindDays: number;
  enabled: boolean;
  triggerKey: string | null;
  roll: string | null;
  updatedAt?: Date | string | null;
};

// ============ 规则条件目录（按 code）============

export type SubjectGroup = { standings?: string[]; roles?: string[] };

export type RuleCondition = {
  /** false＝不按程序自动匹配，仅由律师在规则列表中选用 */
  autoMatch: boolean;
  /** 主体须命中任一分组（组内各维度同时满足；未填＝未知） */
  subjectAnyOf?: SubjectGroup[];
  /**
   * 住所分流：
   * - FOREIGN：主体须在境内无住所（未知列为待核，境内有住所互斥不可选）；
   * - DOMESTIC_DEFAULT：主体在境内有住所适用普通规则（未知时默认按较早的普通规则预勾选，并在 calc 并列涉外日期按较早日预警；境内无住所互斥不可选）。
   */
  domicile?: "FOREIGN" | "DOMESTIC_DEFAULT";
  /** 劳动仲裁裁决类型分流：FINAL_47＝第 47 条一裁终局；OTHER＝第 47 条以外其他裁决 */
  awardType?: "FINAL_47" | "OTHER";
  /** 须与原判决、裁定无关 */
  unrelated?: true;
  /** 继承期间：须与所列规则的草稿同时生成，并沿用其到期日 */
  inheritsFrom?: string[];
  /** 触发及复核条件（设计稿原文） */
  reviewNote: string;
  /** 起算事实的展示文案（缺省用规则 triggerLabel） */
  factLabel?: string;
  /** 依据栏附加说明（设计稿原文口径） */
  basisSuffix?: string;
};

const FOREIGN_REVIEW_NOTE = "主体在境内无住所；住所未知时与普通规则并列核对，按较早日预警，核清再确认";
const DOMESTIC_REVIEW_NOTE = "境内有住所按普通规则；住所未知时并列涉外期间按较早日预警，核清再确认";
const LABOR_REVIEW_NOTE = "主体和裁决类型据裁决书主文核，缺项催核";

export const RULE_CONDITIONS: Record<string, RuleCondition> = {
  // ---- v49（9 条有明确文书送达起算映射自动匹配；7 条需补录非送达起算点或由法院通知书个案指定，保持人工选用）----
  CIVIL_APPEAL_JUDGMENT: {
    autoMatch: true,
    domicile: "DOMESTIC_DEFAULT",
    reviewNote: `一审裁判送达，先核能否上诉；${DOMESTIC_REVIEW_NOTE}`
  },
  CIVIL_APPEAL_RULING: {
    autoMatch: true,
    domicile: "DOMESTIC_DEFAULT",
    reviewNote: `一审裁判送达，先核能否上诉；${DOMESTIC_REVIEW_NOTE}`
  },
  ADMIN_APPEAL_JUDGMENT: {
    autoMatch: true,
    domicile: "DOMESTIC_DEFAULT",
    reviewNote: `一审裁判送达，先核能否上诉；${DOMESTIC_REVIEW_NOTE}`
  },
  ADMIN_APPEAL_RULING: {
    autoMatch: true,
    domicile: "DOMESTIC_DEFAULT",
    reviewNote: `一审裁判送达，先核能否上诉；${DOMESTIC_REVIEW_NOTE}`
  },
  CIVIL_DEFENSE_FIRST: {
    autoMatch: true,
    domicile: "DOMESTIC_DEFAULT",
    reviewNote: `取起诉状副本实收日；${DOMESTIC_REVIEW_NOTE}`
  },
  CIVIL_DEFENSE_SECOND: {
    autoMatch: true,
    domicile: "DOMESTIC_DEFAULT",
    reviewNote: `取上诉状副本实收日；${DOMESTIC_REVIEW_NOTE}`
  },
  CIVIL_JURISDICTION_OBJECTION: {
    autoMatch: true,
    inheritsFrom: ["CIVIL_DEFENSE_FIRST", "FOREIGN_DEFENSE_FIRST"],
    reviewNote: "与一审答辩同步改期，不独算 15 日"
  },
  CIVIL_RETRIAL_APPLY: { autoMatch: false, reviewNote: "补录生效、例外知悉，核分期" },
  CIVIL_ENFORCEMENT_APPLY: { autoMatch: false, reviewNote: "补录履行期末日，核分期" },
  PRE_LITIGATION_PRESERVATION_SUE: { autoMatch: false, reviewNote: "补录实际采取日，勿取申请日" },
  ARBITRATION_SET_ASIDE_APPLY: { autoMatch: true, reviewNote: "收到裁决，核新旧法" },
  LABOR_ARBITRATION_SUE: {
    autoMatch: true,
    awardType: "OTHER",
    reviewNote: `第 47 条以外其他裁决 15 日起诉。${LABOR_REVIEW_NOTE}`
  },
  CIVIL_LIMITATION_GENERAL: { autoMatch: false, reviewNote: "补录知悉日，核中止中断、延长" },
  CIVIL_LIMITATION_MAX: { autoMatch: false, reviewNote: "补录受损日，核中止中断、延长" },
  EVIDENCE_DEADLINE_FIRST: { autoMatch: false, reviewNote: "核通知指定期限，下限仅提示" },
  EVIDENCE_DEADLINE_SECOND: { autoMatch: false, reviewNote: "核通知指定期限，下限仅提示" },

  // ---- v50（北大法宝核验 2026-12-25）----
  CRIMINAL_APPEAL_JUDGMENT: {
    autoMatch: true,
    factLabel: "接到判决书之日",
    basisSuffix: "按收件日加期间，不重复加一天",
    reviewNote: "按被告人、自诉人、附带民事诉讼当事人分别登记收件日；在押状态据羁押、释放凭证记入事件备注"
  },
  CRIMINAL_APPEAL_RULING: {
    autoMatch: true,
    factLabel: "接到裁定书之日",
    basisSuffix: "按收件日加期间，不重复加一天",
    reviewNote: "按被告人、自诉人、附带民事诉讼当事人分别登记收件日；在押状态据羁押、释放凭证记入事件备注"
  },
  CRIMINAL_VICTIM_PROTEST: {
    autoMatch: true,
    subjectAnyOf: [{ roles: ["VICTIM"] }],
    reviewNote: "被害人及其法定代理人收到一审刑事判决书"
  },
  PAYMENT_ORDER_OBJECTION: {
    autoMatch: false,
    reviewNote: "不按程序自动匹配，由律师在规则列表中选用（督促程序）"
  },
  ENFORCEMENT_RECONSIDERATION: {
    autoMatch: true,
    subjectAnyOf: [
      { standings: ["ENFORCEMENT_APPLICANT", "EXECUTED_PERSON"] },
      { roles: ["INTERESTED_PARTY"] }
    ],
    reviewNote: "执行行为异议走复议；主体为当事人或利害关系人"
  },
  ENFORCEMENT_OBJECTION_SUIT: {
    autoMatch: true,
    subjectAnyOf: [{ standings: ["ENFORCEMENT_APPLICANT"] }, { roles: ["OUTSIDER"] }],
    unrelated: true,
    reviewNote: "执行标的异议核主体及与原裁判无关后才提示诉讼"
  },
  FOREIGN_APPEAL: { autoMatch: true, domicile: "FOREIGN", reviewNote: FOREIGN_REVIEW_NOTE },
  FOREIGN_DEFENSE_SECOND: { autoMatch: true, domicile: "FOREIGN", reviewNote: FOREIGN_REVIEW_NOTE },
  FOREIGN_DEFENSE_FIRST: {
    autoMatch: true,
    domicile: "FOREIGN",
    subjectAnyOf: [{ standings: ["DEFENDANT", "JOINT_DEFENDANT"] }],
    reviewNote: `${FOREIGN_REVIEW_NOTE}；管辖异议联动改期`
  },
  LABOR_ARBITRATION_SUE_WORKER: {
    autoMatch: true,
    subjectAnyOf: [{ roles: ["WORKER"] }],
    awardType: "FINAL_47",
    reviewNote: `劳动者；裁决属第 47 条一裁终局。${LABOR_REVIEW_NOTE}`
  },
  LABOR_ARBITRATION_SET_ASIDE_EMPLOYER: {
    autoMatch: true,
    subjectAnyOf: [{ roles: ["EMPLOYER"] }],
    awardType: "FINAL_47",
    reviewNote: `用人单位；裁决属第 47 条一裁终局。${LABOR_REVIEW_NOTE}`
  },
  LABOR_ARBITRATION_SUE_AFTER_SET_ASIDE: { autoMatch: true, reviewNote: "收到撤销裁定书" }
};

export function ruleConditionOf(code: string): RuleCondition | undefined {
  return RULE_CONDITIONS[code];
}

// ============ 条件核对 ============

export type ConditionResult = { status: "OK" | "UNKNOWN" | "VIOLATED"; missing: string[]; message: string };

function groupStatus(group: SubjectGroup, subject: ServiceEventSubject): "MATCH" | "UNKNOWN" | "NO" {
  let unknown = false;
  if (group.standings?.length) {
    const standing = subject.standing?.trim();
    if (!standing) unknown = true;
    else if (!group.standings.includes(standing)) return "NO";
  }
  if (group.roles?.length) {
    if (!subject.role) unknown = true;
    else if (!group.roles.includes(subject.role)) return "NO";
  }
  return unknown ? "UNKNOWN" : "MATCH";
}

/** 逐项核对主体条件：OK 满足；UNKNOWN 缺项（催核）；VIOLATED 明确不符 */
export function checkRuleCondition(cond: RuleCondition | undefined, subject: ServiceEventSubject): ConditionResult {
  if (!cond) return { status: "OK", missing: [], message: "" };
  const missing: string[] = [];
  const violated: string[] = [];

  if (cond.subjectAnyOf?.length) {
    const statuses = cond.subjectAnyOf.map((g) => groupStatus(g, subject));
    if (!statuses.includes("MATCH")) {
      const labels = cond.subjectAnyOf
        .map((g) => [...(g.standings ?? []), ...(g.roles ?? []).map((r) => serviceEventRoleLabel[r as keyof typeof serviceEventRoleLabel] ?? r)].join("/"))
        .join(" 或 ");
      if (statuses.includes("UNKNOWN")) missing.push(`主体（${labels}）`);
      else violated.push(`主体须为 ${labels}`);
    }
  }
  if (cond.domicile === "FOREIGN") {
    if (subject.domicile === "UNKNOWN") missing.push("住所（境内有无住所）");
    else if (subject.domicile !== "FOREIGN") violated.push("主体须在境内无住所");
  } else if (cond.domicile === "DOMESTIC_DEFAULT") {
    if (subject.domicile === "FOREIGN") violated.push("主体在境内无住所，适用涉外期间规则");
  }
  if (cond.awardType === "FINAL_47") {
    if (subject.awardType === "UNKNOWN") missing.push(`裁决类型（是否${serviceEventAwardTypeLabel.FINAL_47}）`);
    else if (subject.awardType !== "FINAL_47") violated.push(`裁决须属${serviceEventAwardTypeLabel.FINAL_47}`);
  } else if (cond.awardType === "OTHER") {
    if (subject.awardType === "UNKNOWN") missing.push(`裁决类型（是否${serviceEventAwardTypeLabel.OTHER}）`);
    else if (subject.awardType !== "OTHER") violated.push(`裁决须属${serviceEventAwardTypeLabel.OTHER}`);
  }
  if (cond.unrelated) {
    if (subject.unrelatedToOriginalJudgment === "UNKNOWN") missing.push("与原判决、裁定是否无关");
    else if (subject.unrelatedToOriginalJudgment !== "YES") violated.push("须与原判决、裁定无关");
  }

  if (violated.length) return { status: "VIOLATED", missing, message: violated.join("；") };
  if (missing.length) return { status: "UNKNOWN", missing, message: `待核：${missing.join("、")}` };
  return { status: "OK", missing: [], message: "" };
}

// ============ 候选规则 ============

export type CandidateStatus = "AUTO" | "NEEDS_INFO" | "MANUAL";

export type RuleCandidate = {
  rule: RuleRow;
  status: CandidateStatus;
  /** 事件（类型+文种）是否命中规则的结构化起算键 */
  triggerMatched: boolean;
  /** 程序类型是否适用（不适用者不出现在列表中） */
  procedureApplies: boolean;
  condition: ConditionResult;
  reviewNote: string | null;
  inheritsFrom: string[] | null;
  /** 律师可否勾选生成（条件明确不符者不可选） */
  selectable: boolean;
  blockedReason: string | null;
};

export function categoryApplies(rule: RuleRow, category: MatterCategory): boolean {
  return rule.applicableCategories.length === 0 || rule.applicableCategories.includes(category);
}

export function procedureApplies(rule: RuleRow, procedureType: ProcedureType): boolean {
  return rule.applicableProcedures.length === 0 || rule.applicableProcedures.includes(procedureType);
}

/**
 * 事件 → 候选规则。输入规则须已过滤为「启用且已核验」。
 * - AUTO：起算键命中、程序与类别适用、条件满足，界面预勾选；
 * - NEEDS_INFO：起算键命中但条件缺项，界面提示待核，不预勾选；
 * - MANUAL：其余可由律师在规则列表中选用的规则（缺起算键、不按程序自动匹配等）。
 */
export function evaluateRuleCandidates(input: {
  kind: string;
  docType: string;
  subject: ServiceEventSubject;
  procedureType: ProcedureType;
  matterCategory: MatterCategory;
  rules: RuleRow[];
}): RuleCandidate[] {
  const keys = deriveTriggerKeys(input.kind, input.docType);
  const out: RuleCandidate[] = [];
  for (const rule of input.rules) {
    if (!categoryApplies(rule, input.matterCategory)) continue;
    const procOk = procedureApplies(rule, input.procedureType);
    if (!procOk) continue;
    const cond = ruleConditionOf(rule.code);
    const condition = checkRuleCondition(cond, input.subject);
    const triggerMatched = Boolean(rule.triggerKey && keys.includes(rule.triggerKey as never));
    let status: CandidateStatus;
    if (!triggerMatched || cond?.autoMatch === false) status = "MANUAL";
    else if (condition.status === "OK") status = "AUTO";
    else if (condition.status === "UNKNOWN") status = "NEEDS_INFO";
    else status = "MANUAL";
    out.push({
      rule,
      status,
      triggerMatched,
      procedureApplies: procOk,
      condition,
      reviewNote: cond?.reviewNote ?? null,
      inheritsFrom: cond?.inheritsFrom ?? null,
      selectable: condition.status !== "VIOLATED",
      blockedReason: condition.status === "VIOLATED" ? condition.message : null
    });
  }
  // 继承期间规则（管辖权异议）：与供体答辩规则同步状态，避免供体待核或互斥时产生孤立预勾选
  for (const item of out) {
    if (!item.inheritsFrom?.length) continue;
    const donors = out.filter((d) => item.inheritsFrom!.includes(d.rule.code));
    const selectableDonors = donors.filter((d) => d.selectable);
    if (donors.length > 0 && selectableDonors.length === 0) {
      item.status = "MANUAL";
      item.selectable = false;
      item.blockedReason = donors[0].blockedReason ?? "无可继承的一审答辩规则";
      continue;
    }
    if (item.status === "AUTO" && !selectableDonors.some((d) => d.status === "AUTO")) {
      item.status = selectableDonors.some((d) => d.status === "NEEDS_INFO") ? "NEEDS_INFO" : "MANUAL";
    }
  }
  const rank: Record<CandidateStatus, number> = { AUTO: 0, NEEDS_INFO: 1, MANUAL: 2 };
  return out.sort((a, b) => rank[a.status] - rank[b.status] || a.rule.code.localeCompare(b.rule.code));
}

// ============ 草稿计算 ============

export type DeadlineCorrection = { at: string; by: string; from: string; to: string; reason: string };
export type DeadlineRecheck = { at: string; by: string; reason: string; suggestedDueAt: string };

/** Deadline.calc：规则版本、原算日、建议日及依据、更正数组（设计稿「更正留版本」） */
export type DeadlineCalc = {
  originalDueAt: string;
  suggestedDueAt: string;
  triggerDate: string;
  /** 未知时并列的另一日期（如住所未知时的境内普通规则届满日） */
  parallelDueAt?: string | null;
  /** 未知时按较早日预警的日期（在押未知取原届满日，住所未知取境内较早日） */
  earlyWarnDueAt?: string | null;
  ruleVersion: {
    code: string;
    periodValue: number;
    periodUnit: string;
    verifiedAt: string | null;
    updatedAt: string | null;
    triggerKey: string | null;
    roll: string | null;
  };
  roll: { policy: string; applied: boolean; reason?: string; calendarConfigured: boolean; custody: string };
  warnings: string[];
  warnOriginalDate: boolean;
  corrections: DeadlineCorrection[];
  recheck?: DeadlineRecheck | null;
};

export type DraftComputation = {
  ruleId: string;
  ruleCode: string;
  title: string;
  startFact: string;
  basis: string;
  category: DeadlineCategory;
  remindDays: number;
  triggerDateKey: string;
  rawDueKey: string;
  dueKey: string;
  dueAt: Date;
  rolled: boolean;
  warnings: string[];
  calc: DeadlineCalc;
};

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** 涉外规则在住所未知时并列核对的境内普通规则 code（期间全部取自 DeadlineRule，不硬编码天数） */
export function parallelDomesticRuleCode(
  foreignRuleCode: string,
  matterCategory: MatterCategory,
  docType?: string | null
): string | null {
  if (foreignRuleCode === "FOREIGN_APPEAL") {
    const isAdmin = matterCategory === "ADMINISTRATIVE";
    const isRuling = docType === "RULING";
    if (isAdmin) return isRuling ? "ADMIN_APPEAL_RULING" : "ADMIN_APPEAL_JUDGMENT";
    return isRuling ? "CIVIL_APPEAL_RULING" : "CIVIL_APPEAL_JUDGMENT";
  }
  if (foreignRuleCode === "FOREIGN_DEFENSE_FIRST") return "CIVIL_DEFENSE_FIRST";
  if (foreignRuleCode === "FOREIGN_DEFENSE_SECOND") return "CIVIL_DEFENSE_SECOND";
  return null;
}

/** 普通规则在住所未知时并列核对的涉外规则 code（期间全部取自 DeadlineRule，不硬编码天数） */
export function parallelForeignRuleCode(domesticRuleCode: string): string | null {
  switch (domesticRuleCode) {
    case "CIVIL_APPEAL_JUDGMENT":
    case "CIVIL_APPEAL_RULING":
    case "ADMIN_APPEAL_JUDGMENT":
    case "ADMIN_APPEAL_RULING":
      return "FOREIGN_APPEAL";
    case "CIVIL_DEFENSE_FIRST":
      return "FOREIGN_DEFENSE_FIRST";
    case "CIVIL_DEFENSE_SECOND":
      return "FOREIGN_DEFENSE_SECOND";
    default:
      return null;
  }
}

/**
 * 计算一条规则的期限草稿：原算日（起算日 + 期间）→ 顺延策略 → 建议日。
 * overrideDueKey：继承期间（管辖异议沿用答辩草稿的到期日，不独算 15 日）。
 * parallelDueKey / parallelRuleName：住所未知时并列的境内普通规则届满日（按较早日预警）。
 */
export function computeDeadlineDraft(input: {
  rule: RuleRow;
  triggerDateKey: string;
  subject: ServiceEventSubject;
  holidayMap: HolidayMap;
  overrideDueKey?: string | null;
  overrideNote?: string | null;
  parallelDueKey?: string | null;
  parallelRuleName?: string | null;
}): DraftComputation {
  const { rule, subject } = input;
  const cond = ruleConditionOf(rule.code);
  const rawDueKey = computeDeadlineKey(input.triggerDateKey, rule.periodValue, rule.periodUnit);
  const roll = applyRollPolicy(rawDueKey, rule.roll, subject.custody as CustodyStatus, input.holidayMap);
  const dueKey = input.overrideDueKey ?? roll.key;
  const inherited = Boolean(input.overrideDueKey);
  const warnings = [...roll.warnings];
  if (inherited) warnings.push(input.overrideNote ?? "继承答辩期间，不独算 15 日");

  let parallelDueAt: string | null = null;
  let earlyWarnDueAt: string | null = null;
  if (roll.warnOriginalDate && !inherited && rawDueKey < dueKey) {
    earlyWarnDueAt = rawDueKey;
  }
  if (cond?.domicile === "FOREIGN" && subject.domicile === "UNKNOWN" && input.parallelDueKey) {
    parallelDueAt = input.parallelDueKey;
    const earlier = input.parallelDueKey < dueKey ? input.parallelDueKey : dueKey;
    if (!earlyWarnDueAt || earlier < earlyWarnDueAt) {
      if (earlier < dueKey) earlyWarnDueAt = earlier;
    }
    warnings.push(
      `住所未知：并列境内有住所（${input.parallelRuleName ?? "普通规则"}）${input.parallelDueKey} 与境内无住所 ${dueKey}，按较早日 ${earlier} 预警，请核清住所证明再确认`
    );
  } else if (cond?.domicile === "DOMESTIC_DEFAULT" && subject.domicile === "UNKNOWN" && input.parallelDueKey) {
    parallelDueAt = input.parallelDueKey;
    const earlier = dueKey < input.parallelDueKey ? dueKey : input.parallelDueKey;
    if (!earlyWarnDueAt || earlier < earlyWarnDueAt) {
      earlyWarnDueAt = earlier;
    }
    warnings.push(
      `住所未知：并列境内有住所 ${dueKey} 与境内无住所（${input.parallelRuleName ?? "涉外规则"}）${input.parallelDueKey}，按较早日 ${earlier} 预警，请核清住所证明再确认`
    );
  }

  const factLabel = cond?.factLabel ?? rule.triggerLabel;
  const startFact = `${factLabel}（${input.triggerDateKey}）`;
  const parts = [
    rule.legalBasis,
    `自${rule.triggerLabel}（${input.triggerDateKey}）起 ${periodLabel(rule.periodValue, rule.periodUnit)}` +
      (cond?.basisSuffix ? `（${cond.basisSuffix}）` : ""),
    `原算日 ${rawDueKey}`
  ];
  if (inherited) {
    parts.push(`沿用答辩期间到期日 ${dueKey}，不独算 15 日`);
  } else if (roll.rolled) {
    parts.push(`${roll.reason}，建议顺延至 ${dueKey}，请核对后确认`);
  }
  parts.push("如届满日为法定休假日，以其后第一个工作日为届满日；请核对");
  if (warnings.length) parts.push(warnings.join("；"));

  const calc: DeadlineCalc = {
    originalDueAt: rawDueKey,
    suggestedDueAt: dueKey,
    triggerDate: input.triggerDateKey,
    ...(parallelDueAt ? { parallelDueAt } : {}),
    ...(earlyWarnDueAt ? { earlyWarnDueAt } : {}),
    ruleVersion: {
      code: rule.code,
      periodValue: rule.periodValue,
      periodUnit: rule.periodUnit,
      verifiedAt: isoOrNull(rule.verifiedAt),
      updatedAt: isoOrNull(rule.updatedAt),
      triggerKey: rule.triggerKey,
      roll: rule.roll
    },
    roll: {
      policy: roll.policy,
      applied: roll.rolled && !inherited,
      reason: roll.reason,
      calendarConfigured: roll.calendarConfigured,
      custody: subject.custody
    },
    warnings,
    warnOriginalDate: roll.warnOriginalDate && !inherited,
    corrections: []
  };

  return {
    ruleId: rule.id,
    ruleCode: rule.code,
    title: `${rule.name}（${subject.name}）`.slice(0, 100),
    startFact: startFact.slice(0, 200),
    basis: parts.join("；").slice(0, 1000),
    category: rule.category,
    remindDays: rule.remindDays,
    triggerDateKey: input.triggerDateKey,
    rawDueKey,
    dueKey,
    dueAt: dueAtFromKey(dueKey),
    rolled: roll.rolled && !inherited,
    warnings,
    calc
  };
}

/** 预览用：候选规则的起算日提示（事件类型+文种对应的起算事实文案） */
export function triggerFactLabel(kind: string, docType: string): string {
  return `${serviceEventDocTypeLabel[docType as keyof typeof serviceEventDocTypeLabel] ?? docType}（${kind}）`;
}
