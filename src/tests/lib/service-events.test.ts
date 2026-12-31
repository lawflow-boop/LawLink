// @vitest-environment node
/**
 * 第4步（阶段一）：送达事件 → 规则匹配与期限草稿计算（纯函数）。
 *
 * 覆盖设计稿要求的「独立库测 28 项、住所、在押、月末」中的纯逻辑部分：
 * 候选规则按程序与类别匹配、涉外住所分流、在押顺延例外、月末取末日、
 * 管辖异议继承答辩期间、v49 规则缺起算键不自动生成、v50 种子只新增不回写。
 * 期间、起算、依据全部来自规则种子，本测试不写入任何法条内容。
 */
import { describe, expect, it, vi } from "vitest";
import type { MatterCategory, ProcedureType } from "@prisma/client";
import { applyRollPolicy, type HolidayMap } from "@/lib/calendar/holidays";
import { computeDeadlineKey } from "@/lib/deadline-rules";
import {
  buildExpressSourceKey,
  buildManualSourceKey,
  buildSmsSourceKey,
  dateColumnFromKey,
  dateColumnKey,
  deriveTriggerKeys,
  instantDayKey,
  triggerDateKeyOf,
  type ServiceEventSubject
} from "@/lib/service-events/vocab";
import {
  computeDeadlineDraft,
  evaluateRuleCandidates,
  parallelDomesticRuleCode,
  parallelForeignRuleCode,
  ruleConditionOf,
  type RuleRow
} from "@/lib/service-events/rule-match";
import {
  backfillV49TriggerMappings,
  deadlineRuleSeeds as v49Seeds,
  seedV49DeadlineRules
} from "../../../prisma/seeds/v49-deadline-rules";
import { deadlineRuleSeedsV50, seedV50DeadlineRules, V49_RULE_CODES, V50_RULE_CODES } from "../../../prisma/seeds/v50-deadline-rules";

type Seed = {
  code: string;
  name: string;
  description?: string | null;
  triggerLabel: string;
  periodValue: number;
  periodUnit: RuleRow["periodUnit"];
  category: RuleRow["category"];
  legalBasis: string;
  legalBasisUrl?: string | null;
  applicableProcedures: ProcedureType[];
  applicableCategories: MatterCategory[];
  remindDays: number;
  triggerKey?: string | null;
  roll?: string | null;
};

function toRule(seed: Seed): RuleRow {
  return {
    id: `rule_${seed.code}`,
    code: seed.code,
    name: seed.name,
    description: seed.description ?? null,
    triggerLabel: seed.triggerLabel,
    periodValue: seed.periodValue,
    periodUnit: seed.periodUnit,
    category: seed.category,
    legalBasis: seed.legalBasis,
    legalBasisUrl: seed.legalBasisUrl ?? null,
    verifiedAt: new Date("2026-12-25"),
    applicableProcedures: seed.applicableProcedures,
    applicableCategories: seed.applicableCategories,
    remindDays: seed.remindDays,
    enabled: true,
    triggerKey: seed.triggerKey ?? null,
    roll: seed.roll ?? null,
    updatedAt: new Date("2026-12-25")
  };
}

const V50 = (deadlineRuleSeedsV50 as Seed[]).map(toRule);
const V49 = (v49Seeds as Seed[]).map(toRule);
const ALL = [...V50, ...V49];
const rule = (code: string): RuleRow => {
  const found = ALL.find((r) => r.code === code);
  if (!found) throw new Error(`测试规则缺失：${code}`);
  return found;
};

const subject = (overrides: Partial<ServiceEventSubject> = {}): ServiceEventSubject => ({
  name: "甲公司",
  side: "OUR",
  domicile: "UNKNOWN",
  custody: "UNKNOWN",
  awardType: "UNKNOWN",
  unrelatedToOriginalJudgment: "UNKNOWN",
  ...overrides
});

const EMPTY_MAP: HolidayMap = new Map();
const HOLIDAY_MAP: HolidayMap = new Map([
  ["2026-10-01", { name: "国庆节", kind: "HOLIDAY" }],
  ["2026-10-02", { name: "国庆节", kind: "HOLIDAY" }],
  ["2026-10-05", { name: "国庆节", kind: "HOLIDAY" }],
  ["2026-10-06", { name: "国庆节", kind: "HOLIDAY" }],
  ["2026-10-07", { name: "国庆节", kind: "HOLIDAY" }]
]);

function candidates(input: {
  kind: string;
  docType: string;
  subject: ServiceEventSubject;
  procedureType: ProcedureType;
  matterCategory: MatterCategory;
}) {
  return evaluateRuleCandidates({ ...input, rules: ALL });
}
const statusOf = (list: ReturnType<typeof candidates>, code: string) => list.find((c) => c.rule.code === code);

describe("v50 种子：12 条只新增，不回写 v49", () => {
  it("12 条，code 与 v49 的 16 条无重叠", () => {
    expect(deadlineRuleSeedsV50).toHaveLength(12);
    expect(v49Seeds).toHaveLength(16);
    for (const seed of deadlineRuleSeedsV50) expect(V49_RULE_CODES.has(seed.code)).toBe(false);
    expect(V50_RULE_CODES.size).toBe(12);
  });

  it("每条均有结构化起算键、顺延策略、核验日期与北大法宝链接", () => {
    for (const seed of deadlineRuleSeedsV50) {
      expect(seed.triggerKey, seed.code).toBeTruthy();
      expect(["YES", "NO", "CUSTODY"]).toContain(seed.roll);
      expect(seed.legalBasisUrl, seed.code).toMatch(/^https:\/\/www\.pkulaw\.com\/chl\//);
      expect(seed.description, seed.code).toContain("北大法宝核验 2026-12-25");
    }
  });

  it("落库为只新增：upsert 的 update 为空，从不触碰 v49 的 code", async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const prisma = { deadlineRule: { upsert } } as never;
    await seedV50DeadlineRules(prisma);
    expect(upsert).toHaveBeenCalledTimes(12);
    for (const call of upsert.mock.calls) {
      const arg = call[0] as { where: { code: string }; create: Record<string, unknown>; update: Record<string, unknown> };
      expect(V49_RULE_CODES.has(arg.where.code)).toBe(false);
      expect(arg.update).toEqual({});
      expect(arg.create.enabled).toBe(true);
      expect(arg.create.verifiedAt).toEqual(new Date("2026-12-25"));
      expect(arg.create.triggerKey).toBeTruthy();
    }
  });

  it("一旦 code 与 v49 重叠即抛错（硬防线）", async () => {
    const original = deadlineRuleSeedsV50.slice();
    const target = deadlineRuleSeedsV50[0] as { code: string };
    const saved = target.code;
    target.code = [...V49_RULE_CODES][0];
    try {
      await expect(seedV50DeadlineRules({ deadlineRule: { upsert: vi.fn() } } as never)).rejects.toThrow(/重叠/);
    } finally {
      target.code = saved;
      deadlineRuleSeedsV50.length = 0;
      deadlineRuleSeedsV50.push(...original);
    }
  });

  it("v49 种子与定向补标：9 条送达事件触发规则补齐起算键、7 条非送达起算/个案指定规则保持 null，update 不覆盖原有业务字段与 verifiedAt/enabled", async () => {
    const autoTriggerCodes = [
      "CIVIL_APPEAL_JUDGMENT",
      "CIVIL_APPEAL_RULING",
      "CIVIL_DEFENSE_FIRST",
      "CIVIL_DEFENSE_SECOND",
      "CIVIL_JURISDICTION_OBJECTION",
      "ARBITRATION_SET_ASIDE_APPLY",
      "LABOR_ARBITRATION_SUE",
      "ADMIN_APPEAL_JUDGMENT",
      "ADMIN_APPEAL_RULING"
    ];
    const manualOnlyCodes = [
      "CIVIL_RETRIAL_APPLY",
      "CIVIL_ENFORCEMENT_APPLY",
      "PRE_LITIGATION_PRESERVATION_SUE",
      "CIVIL_LIMITATION_GENERAL",
      "CIVIL_LIMITATION_MAX",
      "EVIDENCE_DEADLINE_FIRST",
      "EVIDENCE_DEADLINE_SECOND"
    ];
    expect(autoTriggerCodes.length + manualOnlyCodes.length).toBe(16);
    for (const seed of v49Seeds) {
      expect(seed.roll, seed.code).toBe("YES");
      if (autoTriggerCodes.includes(seed.code)) {
        expect(seed.triggerKey, seed.code).toBeTruthy();
      } else {
        expect(manualOnlyCodes).toContain(seed.code);
        expect(seed.triggerKey, seed.code).toBeNull();
      }
    }

    const upsert = vi.fn().mockResolvedValue({});
    await seedV49DeadlineRules({ deadlineRule: { upsert } } as never);
    expect(upsert).toHaveBeenCalledTimes(16);
    for (const call of upsert.mock.calls) {
      const arg = call[0] as { where: { code: string }; create: Record<string, unknown>; update: Record<string, unknown> };
      expect(Object.keys(arg.update).sort()).toEqual(["roll", "triggerKey"]);
      expect(arg.update).not.toHaveProperty("verifiedAt");
      expect(arg.update).not.toHaveProperty("enabled");
      expect(arg.update).not.toHaveProperty("periodValue");
      expect(arg.update).not.toHaveProperty("legalBasis");
    }

    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    await backfillV49TriggerMappings({ deadlineRule: { updateMany } } as never);
    expect(updateMany).toHaveBeenCalledTimes(16);
    for (const call of updateMany.mock.calls) {
      const arg = call[0] as { where: { code: string }; data: Record<string, unknown> };
      expect(Object.keys(arg.data).sort()).toEqual(["roll", "triggerKey"]);
    }
  });
});

describe("候选规则：按案件类别、程序、文种、主体匹配", () => {
  it("刑事一审判决书送达：只出刑事上诉（判决），被告人在押为系统建议", () => {
    const list = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "JUDGMENT",
      subject: subject({ name: "张某", standing: "DEFENDANT", custody: "YES" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CRIMINAL"
    });
    expect(statusOf(list, "CRIMINAL_APPEAL_JUDGMENT")?.status).toBe("AUTO");
    // 裁定类规则同程序同类别可由律师选用，但文种不命中起算键，不自动生成
    expect(statusOf(list, "CRIMINAL_APPEAL_RULING")).toMatchObject({ status: "MANUAL", triggerMatched: false });
    // 角色未填：被害人请求抗诉列为待核，不预勾选；角色明确非被害人则不可选
    expect(statusOf(list, "CRIMINAL_VICTIM_PROTEST")?.status).toBe("NEEDS_INFO");
    const nonVictim = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "JUDGMENT",
      subject: subject({ name: "张某", standing: "DEFENDANT", role: "OTHER" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CRIMINAL"
    });
    expect(statusOf(nonVictim, "CRIMINAL_VICTIM_PROTEST")?.selectable).toBe(false);
    expect(statusOf(list, "FOREIGN_APPEAL")).toBeUndefined();
    // 民事上诉规则不适用于刑事案件
    expect(statusOf(list, "CIVIL_APPEAL_JUDGMENT")).toBeUndefined();
  });

  it("被害人收到一审刑事判决书：被害人请求抗诉为系统建议", () => {
    const list = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "JUDGMENT",
      subject: subject({ name: "李某", role: "VICTIM" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CRIMINAL"
    });
    expect(statusOf(list, "CRIMINAL_VICTIM_PROTEST")?.status).toBe("AUTO");
    expect(statusOf(list, "CRIMINAL_APPEAL_JUDGMENT")?.status).toBe("AUTO");
  });

  it("住所：境内有住所预勾选普通规则、境内无住所预勾选涉外规则（互斥），住所未知默认预勾选较早普通规则并将涉外列为待核", () => {
    const base = { kind: "INSTITUTION_SERVICE", docType: "JUDGMENT", procedureType: "FIRST_INSTANCE" as ProcedureType, matterCategory: "CIVIL_COMMERCIAL" as MatterCategory };
    const foreign = candidates({ ...base, subject: subject({ domicile: "FOREIGN" }) });
    expect(statusOf(foreign, "FOREIGN_APPEAL")?.status).toBe("AUTO");
    expect(statusOf(foreign, "CIVIL_APPEAL_JUDGMENT")?.selectable).toBe(false);
    expect(statusOf(foreign, "CIVIL_APPEAL_JUDGMENT")?.blockedReason).toContain("涉外");

    const unknown = candidates({ ...base, subject: subject({ domicile: "UNKNOWN" }) });
    expect(statusOf(unknown, "CIVIL_APPEAL_JUDGMENT")?.status).toBe("AUTO");
    expect(statusOf(unknown, "FOREIGN_APPEAL")?.status).toBe("NEEDS_INFO");
    expect(statusOf(unknown, "FOREIGN_APPEAL")?.selectable).toBe(true);

    const domestic = candidates({ ...base, subject: subject({ domicile: "DOMESTIC" }) });
    expect(statusOf(domestic, "CIVIL_APPEAL_JUDGMENT")?.status).toBe("AUTO");
    expect(statusOf(domestic, "FOREIGN_APPEAL")?.selectable).toBe(false);
    expect(statusOf(domestic, "FOREIGN_APPEAL")?.blockedReason).toContain("境内无住所");
  });

  it("劳动仲裁：按主体与裁决类型（一裁终局 vs 第 50 条其他裁决）分流，缺项待核", () => {
    const base = { kind: "INSTITUTION_SERVICE", docType: "AWARD", procedureType: "LABOR_ARBITRATION" as ProcedureType, matterCategory: "LABOR_ARBITRATION" as MatterCategory };
    const worker = candidates({ ...base, subject: subject({ name: "王某", role: "WORKER", awardType: "FINAL_47" }) });
    expect(statusOf(worker, "LABOR_ARBITRATION_SUE_WORKER")?.status).toBe("AUTO");
    expect(statusOf(worker, "LABOR_ARBITRATION_SET_ASIDE_EMPLOYER")?.selectable).toBe(false);
    expect(statusOf(worker, "LABOR_ARBITRATION_SUE")?.selectable).toBe(false);

    const employer = candidates({ ...base, subject: subject({ name: "某公司", role: "EMPLOYER", awardType: "FINAL_47" }) });
    expect(statusOf(employer, "LABOR_ARBITRATION_SET_ASIDE_EMPLOYER")?.status).toBe("AUTO");
    expect(statusOf(employer, "LABOR_ARBITRATION_SUE")?.selectable).toBe(false);

    const nonFinal = candidates({ ...base, subject: subject({ name: "某公司", role: "EMPLOYER", awardType: "OTHER" }) });
    expect(statusOf(nonFinal, "LABOR_ARBITRATION_SUE")?.status).toBe("AUTO");
    expect(statusOf(nonFinal, "LABOR_ARBITRATION_SUE_WORKER")?.selectable).toBe(false);
    expect(statusOf(nonFinal, "LABOR_ARBITRATION_SET_ASIDE_EMPLOYER")?.selectable).toBe(false);

    const unknown = candidates({ ...base, subject: subject({ name: "王某", role: "WORKER", awardType: "UNKNOWN" }) });
    expect(statusOf(unknown, "LABOR_ARBITRATION_SUE_WORKER")?.status).toBe("NEEDS_INFO");
    expect(statusOf(unknown, "LABOR_ARBITRATION_SUE")?.status).toBe("NEEDS_INFO");
    expect(statusOf(unknown, "LABOR_ARBITRATION_SUE_WORKER")?.condition.missing.join()).toContain("裁决类型");
  });

  it("执行异议裁定：当事人走复议，案外人且与原裁判无关才提示诉讼", () => {
    const base = { kind: "INSTITUTION_SERVICE", docType: "ENFORCEMENT_OBJECTION_RULING", procedureType: "ENFORCEMENT_OBJECTION" as ProcedureType, matterCategory: "CIVIL_COMMERCIAL" as MatterCategory };
    const party = candidates({ ...base, subject: subject({ standing: "EXECUTED_PERSON" }) });
    expect(statusOf(party, "ENFORCEMENT_RECONSIDERATION")?.status).toBe("AUTO");
    // 被执行人非申请执行人、角色未填：不自动提示诉讼，仅列为待核
    expect(statusOf(party, "ENFORCEMENT_OBJECTION_SUIT")?.status).toBe("NEEDS_INFO");
    const outsider = candidates({ ...base, subject: subject({ role: "OUTSIDER", unrelatedToOriginalJudgment: "YES" }) });
    expect(statusOf(outsider, "ENFORCEMENT_OBJECTION_SUIT")?.status).toBe("AUTO");
    const unverified = candidates({ ...base, subject: subject({ role: "OUTSIDER", unrelatedToOriginalJudgment: "UNKNOWN" }) });
    expect(statusOf(unverified, "ENFORCEMENT_OBJECTION_SUIT")?.status).toBe("NEEDS_INFO");
  });

  it("支付令异议挂 CUSTOM 程序：不按程序自动匹配，由律师选用", () => {
    const list = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "PAYMENT_ORDER",
      subject: subject(),
      procedureType: "CUSTOM",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    const c = statusOf(list, "PAYMENT_ORDER_OBJECTION");
    expect(c?.status).toBe("MANUAL");
    expect(c?.triggerMatched).toBe(true);
    expect(c?.selectable).toBe(true);
  });

  it("常用民事、行政、商事仲裁送达自动预勾选，且 7 条非送达起算/个案指定规则绝不误触发", () => {
    // 1. 民事一审裁定送达 → 预勾选民事裁定上诉 10 日，不误触发诉前保全、再审、执行或诉讼时效
    const civilRuling = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "RULING",
      subject: subject({ domicile: "DOMESTIC" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(civilRuling.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual(["CIVIL_APPEAL_RULING"]);
    for (const manualCode of [
      "CIVIL_RETRIAL_APPLY",
      "CIVIL_ENFORCEMENT_APPLY",
      "PRE_LITIGATION_PRESERVATION_SUE",
      "CIVIL_LIMITATION_GENERAL",
      "CIVIL_LIMITATION_MAX",
      "EVIDENCE_DEADLINE_FIRST"
    ]) {
      expect(statusOf(civilRuling, manualCode), manualCode).toMatchObject({ status: "MANUAL", triggerMatched: false });
    }

    // 2. 民事一审收到起诉状副本 → 同步预勾选一审答辩 + 管辖权异议（含继承关系）；涉外被告同步预勾选涉外一审答辩 + 管辖权异议
    const civilComplaint = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "COMPLAINT_COPY",
      subject: subject({ standing: "DEFENDANT", domicile: "DOMESTIC" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(civilComplaint.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual([
      "CIVIL_DEFENSE_FIRST",
      "CIVIL_JURISDICTION_OBJECTION"
    ]);
    expect(statusOf(civilComplaint, "CIVIL_JURISDICTION_OBJECTION")?.inheritsFrom).toEqual([
      "CIVIL_DEFENSE_FIRST",
      "FOREIGN_DEFENSE_FIRST"
    ]);

    const foreignComplaint = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "COMPLAINT_COPY",
      subject: subject({ standing: "DEFENDANT", domicile: "FOREIGN" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(foreignComplaint.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual([
      "CIVIL_JURISDICTION_OBJECTION",
      "FOREIGN_DEFENSE_FIRST"
    ]);

    // 涉外但未填被告诉讼地位：涉外答辩待核，管辖异议同步降为待核，不产生孤立预勾选
    const foreignUnverifiedStanding = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "COMPLAINT_COPY",
      subject: subject({ domicile: "FOREIGN" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(foreignUnverifiedStanding.filter((c) => c.status === "AUTO")).toEqual([]);
    expect(statusOf(foreignUnverifiedStanding, "FOREIGN_DEFENSE_FIRST")?.status).toBe("NEEDS_INFO");
    expect(statusOf(foreignUnverifiedStanding, "CIVIL_JURISDICTION_OBJECTION")?.status).toBe("NEEDS_INFO");

    // 3. 民事二审收到上诉状副本 → 预勾选二审答辩 15 日；二审举证通知书 → 举证期保持人工选用
    const secondAppealCopy = candidates({
      kind: "PARTY_DELIVERY",
      docType: "APPEAL_COPY",
      subject: subject({ domicile: "DOMESTIC" }),
      procedureType: "SECOND_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(secondAppealCopy.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual(["CIVIL_DEFENSE_SECOND"]);

    const evidenceNotice = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "EVIDENCE_NOTICE",
      subject: subject({ domicile: "DOMESTIC" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(evidenceNotice.filter((c) => c.status === "AUTO")).toEqual([]);
    expect(statusOf(evidenceNotice, "EVIDENCE_DEADLINE_FIRST")?.status).toBe("MANUAL");

    // 4. 行政一审判决与裁定送达 → 预勾选行政上诉 15 日 / 10 日
    const adminJudgment = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "JUDGMENT",
      subject: subject({ domicile: "DOMESTIC" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "ADMINISTRATIVE"
    });
    expect(adminJudgment.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual(["ADMIN_APPEAL_JUDGMENT"]);
    const adminRuling = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "RULING",
      subject: subject({ domicile: "DOMESTIC" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "ADMINISTRATIVE"
    });
    expect(adminRuling.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual(["ADMIN_APPEAL_RULING"]);

    // 5. 商事仲裁收到裁决书 → 预勾选申请撤销仲裁裁决 3 个月，不误触发申请执行
    const commercialAward = candidates({
      kind: "INSTITUTION_SERVICE",
      docType: "AWARD",
      subject: subject(),
      procedureType: "COMMERCIAL_ARBITRATION",
      matterCategory: "COMMERCIAL_ARBITRATION"
    });
    expect(commercialAward.filter((c) => c.status === "AUTO").map((c) => c.rule.code)).toEqual([
      "ARBITRATION_SET_ASIDE_APPLY"
    ]);
    expect(statusOf(commercialAward, "CIVIL_ENFORCEMENT_APPLY")?.status).toBe("MANUAL");
  });

  it("我方提交、对方递交非副本文种、补录：不派生起算键，无系统建议", () => {
    expect(deriveTriggerKeys("OUR_SUBMISSION", "JUDGMENT")).toEqual([]);
    expect(deriveTriggerKeys("PARTY_DELIVERY", "JUDGMENT")).toEqual([]);
    expect(deriveTriggerKeys("BACKFILL", "JUDGMENT")).toEqual([]);
    expect(deriveTriggerKeys("PARTY_DELIVERY", "COMPLAINT_COPY")).toEqual(["COMPLAINT_COPY_RECEIVED"]);
    expect(deriveTriggerKeys("INSTITUTION_SERVICE", "RULING")).toEqual(["RULING_SERVED", "DECISION_SERVED"]);
    const list = candidates({
      kind: "OUR_SUBMISSION",
      docType: "JUDGMENT",
      subject: subject({ domicile: "FOREIGN" }),
      procedureType: "FIRST_INSTANCE",
      matterCategory: "CIVIL_COMMERCIAL"
    });
    expect(list.every((c) => c.status === "MANUAL")).toBe(true);
  });
});

describe("期间计算：上海日历、月末取末日", () => {
  it("按日：起算日不计入，到期日 = 起算日 + N 日", () => {
    expect(computeDeadlineKey("2026-03-02", 10, "DAYS")).toBe("2026-03-12");
    expect(computeDeadlineKey("2026-12-25", 15, "DAYS")).toBe("2027-01-09");
  });

  it("按月 / 按年：无对应日取该月最后一日", () => {
    expect(computeDeadlineKey("2026-01-31", 1, "MONTHS")).toBe("2026-02-28");
    expect(computeDeadlineKey("2024-02-29", 2, "YEARS")).toBe("2026-02-28");
    expect(computeDeadlineKey("2026-01-15", 3, "MONTHS")).toBe("2026-04-15");
  });

  it("非法期间值被拒绝", () => {
    expect(() => computeDeadlineKey("2026-03-02", 0, "DAYS")).toThrow();
    expect(() => computeDeadlineKey("2026-03-02", 1.5, "DAYS")).toThrow();
  });
});

describe("顺延策略（DeadlineRule.roll）", () => {
  it("YES：届满日为周末顺延到其后第一个工作日", () => {
    // 2026-03-15 周日
    const out = applyRollPolicy("2026-03-15", "YES", "UNKNOWN", EMPTY_MAP);
    expect(out.key).toBe("2026-03-16");
    expect(out.rolled).toBe(true);
    expect(out.warnings.join()).toContain("未配置 2026 年放假安排");
  });

  it("CUSTODY：在押不顺延并提示但书；未知默认顺延且原日仍预警", () => {
    const inCustody = applyRollPolicy("2026-03-15", "CUSTODY", "YES", EMPTY_MAP);
    expect(inCustody.key).toBe("2026-03-15");
    expect(inCustody.rolled).toBe(false);
    expect(inCustody.warnings.join()).toContain("在押");
    const unknown = applyRollPolicy("2026-03-15", "CUSTODY", "UNKNOWN", EMPTY_MAP);
    expect(unknown.key).toBe("2026-03-16");
    expect(unknown.warnOriginalDate).toBe(true);
    expect(unknown.warnings.join()).toContain("在押状态未知");
  });

  it("NO：不顺延", () => {
    expect(applyRollPolicy("2026-03-15", "NO", "YES", EMPTY_MAP).key).toBe("2026-03-15");
  });

  it("放假安排：法定休假日顺延，调休上班日不视为休假日", () => {
    expect(applyRollPolicy("2026-10-01", "YES", "NO", HOLIDAY_MAP).key).toBe("2026-10-08");
    expect(applyRollPolicy("2026-10-01", "YES", "NO", HOLIDAY_MAP).reason).toContain("国庆节");
    const workday = new Map([["2026-09-27", { name: "调休上班", kind: "WORKDAY" as const }]]);
    const out = applyRollPolicy("2026-09-27", "YES", "NO", workday);
    expect(out.key).toBe("2026-09-27");
    expect(out.rolled).toBe(false);
  });
});

describe("期限草稿", () => {
  it("刑事上诉（判决）：按收件日加 10 日、不重复加一天；计算留痕完整", () => {
    const draft = computeDeadlineDraft({
      rule: rule("CRIMINAL_APPEAL_JUDGMENT"),
      triggerDateKey: "2026-03-02",
      subject: subject({ name: "张某", standing: "DEFENDANT", custody: "NO" }),
      holidayMap: EMPTY_MAP
    });
    expect(draft.rawDueKey).toBe("2026-03-12");
    expect(draft.dueKey).toBe("2026-03-12");
    expect(draft.dueAt).toEqual(new Date("2026-03-12T00:00:00+08:00"));
    expect(draft.title).toBe("刑事上诉/抗诉期（不服一审判决）（张某）");
    expect(draft.startFact).toBe("接到判决书之日（2026-03-02）");
    expect(draft.basis).toContain("按收件日加期间，不重复加一天");
    expect(draft.calc.originalDueAt).toBe("2026-03-12");
    expect(draft.calc.suggestedDueAt).toBe("2026-03-12");
    expect(draft.calc.triggerDate).toBe("2026-03-02");
    expect(draft.calc.ruleVersion).toMatchObject({ code: "CRIMINAL_APPEAL_JUDGMENT", periodValue: 10, periodUnit: "DAYS", triggerKey: "JUDGMENT_SERVED", roll: "CUSTODY" });
    expect(draft.calc.ruleVersion.verifiedAt).toBe(new Date("2026-12-25").toISOString());
    expect(draft.calc.corrections).toEqual([]);
  });

  it("在押：届满日为休假日时不顺延，依据栏写明但书", () => {
    const draft = computeDeadlineDraft({
      rule: rule("CRIMINAL_APPEAL_JUDGMENT"),
      triggerDateKey: "2026-03-05",
      subject: subject({ name: "张某", custody: "YES" }),
      holidayMap: EMPTY_MAP
    });
    expect(draft.rawDueKey).toBe("2026-03-15");
    expect(draft.dueKey).toBe("2026-03-15");
    expect(draft.rolled).toBe(false);
    expect(draft.basis).toContain("不因节假日延长");
    expect(draft.calc.roll).toMatchObject({ policy: "CUSTODY", applied: false, custody: "YES" });
  });

  it("在押未知：默认顺延并保留原届满日预警", () => {
    const draft = computeDeadlineDraft({
      rule: rule("CRIMINAL_APPEAL_RULING"),
      triggerDateKey: "2026-03-10",
      subject: subject({ name: "张某", custody: "UNKNOWN" }),
      holidayMap: EMPTY_MAP
    });
    expect(draft.rawDueKey).toBe("2026-03-15");
    expect(draft.dueKey).toBe("2026-03-16");
    expect(draft.calc.warnOriginalDate).toBe(true);
    expect(draft.calc.earlyWarnDueAt).toBe("2026-03-15");
    expect(draft.warnings.join()).toContain("原届满日仍预警");
  });

  it("住所未知：普通规则与涉外规则双向并列境内与涉外两日期，按较早日预警", () => {
    expect(parallelDomesticRuleCode("FOREIGN_APPEAL", "CIVIL_COMMERCIAL", "JUDGMENT")).toBe("CIVIL_APPEAL_JUDGMENT");
    expect(parallelDomesticRuleCode("FOREIGN_APPEAL", "CIVIL_COMMERCIAL", "RULING")).toBe("CIVIL_APPEAL_RULING");
    expect(parallelDomesticRuleCode("FOREIGN_APPEAL", "ADMINISTRATIVE", "RULING")).toBe("ADMIN_APPEAL_RULING");
    expect(parallelForeignRuleCode("CIVIL_APPEAL_JUDGMENT")).toBe("FOREIGN_APPEAL");
    expect(parallelForeignRuleCode("CIVIL_DEFENSE_FIRST")).toBe("FOREIGN_DEFENSE_FIRST");
    expect(parallelForeignRuleCode("CIVIL_DEFENSE_SECOND")).toBe("FOREIGN_DEFENSE_SECOND");
    expect(parallelForeignRuleCode("ADMIN_APPEAL_RULING")).toBe("FOREIGN_APPEAL");

    const domestic = computeDeadlineDraft({
      rule: rule("CIVIL_APPEAL_JUDGMENT"),
      triggerDateKey: "2026-04-01",
      subject: subject({ domicile: "DOMESTIC" }),
      holidayMap: EMPTY_MAP
    });
    const foreign = computeDeadlineDraft({
      rule: rule("FOREIGN_APPEAL"),
      triggerDateKey: "2026-04-01",
      subject: subject({ domicile: "FOREIGN" }),
      holidayMap: EMPTY_MAP
    });
    const unknownOnDomestic = computeDeadlineDraft({
      rule: rule("CIVIL_APPEAL_JUDGMENT"),
      triggerDateKey: "2026-04-01",
      subject: subject({ domicile: "UNKNOWN" }),
      holidayMap: EMPTY_MAP,
      parallelDueKey: foreign.dueKey,
      parallelRuleName: rule("FOREIGN_APPEAL").name
    });
    expect(unknownOnDomestic.dueKey).toBe("2026-04-16");
    expect(unknownOnDomestic.calc.parallelDueAt).toBe("2026-05-01");
    expect(unknownOnDomestic.calc.earlyWarnDueAt).toBe("2026-04-16");
    expect(unknownOnDomestic.warnings.join()).toContain("并列境内有住所 2026-04-16");
    expect(unknownOnDomestic.warnings.join()).toContain("按较早日 2026-04-16 预警");

    const draft = computeDeadlineDraft({
      rule: rule("FOREIGN_APPEAL"),
      triggerDateKey: "2026-04-01",
      subject: subject({ domicile: "UNKNOWN" }),
      holidayMap: EMPTY_MAP,
      parallelDueKey: domestic.dueKey,
      parallelRuleName: rule("CIVIL_APPEAL_JUDGMENT").name
    });
    expect(draft.dueKey).toBe("2026-05-01");
    expect(draft.calc.parallelDueAt).toBe("2026-04-16");
    expect(draft.calc.earlyWarnDueAt).toBe("2026-04-16");
    expect(draft.warnings.join()).toContain("并列境内有住所");
    expect(draft.warnings.join()).toContain("按较早日 2026-04-16 预警");
  });

  it("涉外上诉：30 日", () => {
    const draft = computeDeadlineDraft({
      rule: rule("FOREIGN_APPEAL"),
      triggerDateKey: "2026-04-01",
      subject: subject({ domicile: "FOREIGN" }),
      holidayMap: EMPTY_MAP
    });
    expect(draft.rawDueKey).toBe("2026-05-01");
  });

  it("管辖异议：沿用答辩草稿到期日，不独算 15 日", () => {
    expect(ruleConditionOf("CIVIL_JURISDICTION_OBJECTION")?.inheritsFrom).toEqual(["CIVIL_DEFENSE_FIRST", "FOREIGN_DEFENSE_FIRST"]);
    const draft = computeDeadlineDraft({
      rule: rule("CIVIL_JURISDICTION_OBJECTION"),
      triggerDateKey: "2026-04-01",
      subject: subject(),
      holidayMap: EMPTY_MAP,
      overrideDueKey: "2026-05-06"
    });
    expect(draft.dueKey).toBe("2026-05-06");
    expect(draft.rawDueKey).toBe("2026-04-16");
    expect(draft.calc.originalDueAt).toBe("2026-04-16");
    expect(draft.calc.suggestedDueAt).toBe("2026-05-06");
    expect(draft.basis).toContain("不独算 15 日");
    expect(draft.rolled).toBe(false);
  });
});

describe("来源明细键与日期列", () => {
  it("手工来源键：同程序、事件、文种、主体、文书标识、日期相同即同一事件", () => {
    const base = { procedureId: "p1", kind: "INSTITUTION_SERVICE", docType: "JUDGMENT", subject: { name: "甲 公司" }, dateKey: "2026-03-02" };
    const a = buildManualSourceKey(base);
    expect(buildManualSourceKey({ ...base, subject: { name: " 甲公司 " } })).toBe(a);
    expect(buildManualSourceKey({ ...base, dateKey: "2026-03-03" })).not.toBe(a);
    expect(buildManualSourceKey({ ...base, receiptRef: "回执 12" })).not.toBe(a);
    expect(buildManualSourceKey({ ...base, subject: { name: "甲公司", partyId: "party1" } })).not.toBe(a);
    expect(buildManualSourceKey({ ...base, procedureId: "p2" })).not.toBe(a);
  });

  it("快递 / 短信来源键以来源记录 id 为准", () => {
    expect(buildExpressSourceKey("e1")).toBe("express:e1");
    expect(buildSmsSourceKey("s1", "f1")).toBe("sms:s1:f1");
    expect(buildSmsSourceKey("s1")).toBe("sms:s1:");
  });

  it("DATE 列往返不受时区影响；时刻按上海日历取日", () => {
    expect(dateColumnKey(dateColumnFromKey("2026-03-02"))).toBe("2026-03-02");
    // 2026-03-01T18:00Z = 上海 2026-03-02 02:00
    expect(instantDayKey(new Date("2026-03-01T18:00:00Z"))).toBe("2026-03-02");
    expect(instantDayKey(new Date("2026-03-01T15:59:00Z"))).toBe("2026-03-01");
  });

  it("起算事实日优先级：补录事实日 > 送达日 > 签收时刻", () => {
    expect(triggerDateKeyOf({ factDate: dateColumnFromKey("2026-01-01"), servedAt: dateColumnFromKey("2026-02-01"), signedAt: new Date("2026-03-01T00:00:00Z") })).toBe("2026-01-01");
    expect(triggerDateKeyOf({ servedAt: dateColumnFromKey("2026-02-01"), signedAt: new Date("2026-03-01T00:00:00Z") })).toBe("2026-02-01");
    expect(triggerDateKeyOf({ signedAt: new Date("2026-03-01T00:00:00Z") })).toBe("2026-03-01");
    expect(triggerDateKeyOf({})).toBeNull();
  });
});
