/**
 * v0.50 法定期限规则库增补 seed（第4步：送达事件与期限生成）。
 *
 * 12 条规则均已经北大法宝核验原文（2026-12-25，单源；元典余额不足），
 * 期间、起算、依据照录设计稿《第4步-送达事件与期限生成设计》「规则落库与挂接」
 * 与「法条核验」两节，落库 enabled=true、verifiedAt=2026-12-25。
 *
 * 铁律：
 * - 只新增本文件列出的 12 条；v49 的 16 条（含 verifiedAt）一律不回写——
 *   v49 的 upsert 每次重写 verifiedAt，v50 不得触碰 v49 的 code。
 * - 本 seed 为「只新增」：已存在的 code 不更新任何字段（update: {}）。
 * - triggerKey 为结构化起算键（缺值不自动生成）；roll 为顺延策略
 *   （YES 顺延 / NO 不顺延 / CUSTODY 在押期间不顺延）。
 */
import type {
  DeadlineCategory,
  DeadlinePeriodUnit,
  MatterCategory,
  PrismaClient,
  ProcedureType
} from "@prisma/client";
import { deadlineRuleSeeds as v49RuleSeeds } from "./v49-deadline-rules";

const VERIFIED_AT = new Date("2026-12-25");

// 北大法宝原文链接（设计稿「法条核验」节，2026-12-25）
const CPL_URL = "https://www.pkulaw.com/chl/55ada7bc4fc9d8ccbdfb.html";
const LABOR_ARBITRATION_LAW_URL = "https://www.pkulaw.com/chl/d257b3027949da71bdfb.html";
const ADMIN_LITIGATION_LAW_URL = "https://www.pkulaw.com/chl/76c54b08f88ee7efbdfb.html";
const CRIMINAL_PROCEDURE_LAW_URL = "https://www.pkulaw.com/chl/5a06769be1274052bdfb.html";
const CPL_INTERPRETATION_URL = "https://www.pkulaw.com/chl/641e63ec6a640828bdfb.html";

/** 行政案件适用民诉法期间、送达规定的衔接条（设计稿：行政诉讼法(2017修正) 101） */
const ADMIN_ARTICLE_101_NOTE = "行政案件依《中华人民共和国行政诉讼法（2017修正）》第一百零一条适用民诉法关于期间、送达的规定";

export type RuleRoll = "YES" | "NO" | "CUSTODY";

type RuleSeed = {
  code: string;
  name: string;
  description: string;
  triggerLabel: string;
  periodValue: number;
  periodUnit: DeadlinePeriodUnit;
  category: DeadlineCategory;
  legalBasis: string;
  legalBasisUrl: string;
  applicableProcedures: ProcedureType[];
  applicableCategories: MatterCategory[];
  remindDays: number;
  sortOrder: number;
  triggerKey: string;
  roll: RuleRoll;
};

export const deadlineRuleSeedsV50: RuleSeed[] = [
  {
    code: "CRIMINAL_APPEAL_JUDGMENT",
    name: "刑事上诉/抗诉期（不服一审判决）",
    description:
      "刑事上诉与抗诉（判决）10 日，自接到判决书的第二日起算。一审刑事判决书送达；按被告人、自诉人、附带民事诉讼当事人分别登记收件日；在押状态记入事件备注（roll=CUSTODY）。北大法宝核验 2026-12-25",
    triggerLabel: "接到判决书的第二日",
    periodValue: 10,
    periodUnit: "DAYS",
    category: "APPEAL",
    legalBasis: "《中华人民共和国刑事诉讼法（2018修正）》第二百三十条",
    legalBasisUrl: `${CRIMINAL_PROCEDURE_LAW_URL}#tiao_230`,
    applicableProcedures: ["FIRST_INSTANCE"],
    applicableCategories: ["CRIMINAL"],
    remindDays: 5,
    sortOrder: 170,
    triggerKey: "JUDGMENT_SERVED",
    roll: "CUSTODY"
  },
  {
    code: "CRIMINAL_APPEAL_RULING",
    name: "刑事上诉/抗诉期（不服一审裁定）",
    description:
      "刑事上诉与抗诉（裁定）5 日，自接到裁定书的第二日起算。一审刑事裁定书送达；按被告人、自诉人、附带民事诉讼当事人分别登记收件日；在押状态记入事件备注（roll=CUSTODY）。北大法宝核验 2026-12-25",
    triggerLabel: "接到裁定书的第二日",
    periodValue: 5,
    periodUnit: "DAYS",
    category: "APPEAL",
    legalBasis: "《中华人民共和国刑事诉讼法（2018修正）》第二百三十条",
    legalBasisUrl: `${CRIMINAL_PROCEDURE_LAW_URL}#tiao_230`,
    applicableProcedures: ["FIRST_INSTANCE"],
    applicableCategories: ["CRIMINAL"],
    remindDays: 3,
    sortOrder: 180,
    triggerKey: "RULING_SERVED",
    roll: "CUSTODY"
  },
  {
    code: "CRIMINAL_VICTIM_PROTEST",
    name: "被害人请求抗诉期限",
    description:
      "被害人请求抗诉 5 日，自收到判决书后起算。被害人及其法定代理人收到一审刑事判决书。北大法宝核验 2026-12-25",
    triggerLabel: "收到判决书后",
    periodValue: 5,
    periodUnit: "DAYS",
    category: "APPEAL",
    legalBasis: "《中华人民共和国刑事诉讼法（2018修正）》第二百二十九条",
    legalBasisUrl: `${CRIMINAL_PROCEDURE_LAW_URL}#tiao_229`,
    applicableProcedures: ["FIRST_INSTANCE"],
    applicableCategories: ["CRIMINAL"],
    remindDays: 3,
    sortOrder: 190,
    triggerKey: "JUDGMENT_SERVED",
    roll: "YES"
  },
  {
    code: "PAYMENT_ORDER_OBJECTION",
    name: "支付令异议期限",
    description:
      "支付令异议 15 日，自收到支付令之日起算。程序缺口按 B：挂 CUSTOM 程序、meta 记「督促程序」，不按程序自动匹配，由律师在规则列表中选用。北大法宝核验 2026-12-25",
    triggerLabel: "收到支付令之日",
    periodValue: 15,
    periodUnit: "DAYS",
    category: "RESPONSE",
    legalBasis: "《中华人民共和国民事诉讼法（2023修正）》第二百二十七条",
    legalBasisUrl: `${CPL_URL}#tiao_227`,
    applicableProcedures: ["CUSTOM"],
    applicableCategories: ["CIVIL_COMMERCIAL"],
    remindDays: 7,
    sortOrder: 200,
    triggerKey: "PAYMENT_ORDER_RECEIVED",
    roll: "YES"
  },
  {
    code: "ENFORCEMENT_RECONSIDERATION",
    name: "执行异议复议期限",
    description:
      "执行异议复议 10 日，自裁定送达之日起算。执行异议裁定送达；主体为当事人或利害关系人。北大法宝核验 2026-12-25",
    triggerLabel: "裁定送达之日",
    periodValue: 10,
    periodUnit: "DAYS",
    category: "ENFORCEMENT",
    legalBasis: "《中华人民共和国民事诉讼法（2023修正）》第二百三十六条",
    legalBasisUrl: `${CPL_URL}#tiao_236`,
    applicableProcedures: ["ENFORCEMENT_OBJECTION"],
    applicableCategories: ["CIVIL_COMMERCIAL"],
    remindDays: 5,
    sortOrder: 210,
    triggerKey: "ENFORCEMENT_OBJECTION_RULING_SERVED",
    roll: "YES"
  },
  {
    code: "ENFORCEMENT_OBJECTION_SUIT",
    name: "执行异议之诉起诉期限",
    description:
      "执行异议之诉 15 日，自执行异议裁定送达之日起算。执行异议裁定送达；主体为案外人或申请执行人，且与原判决、裁定无关。北大法宝核验 2026-12-25",
    triggerLabel: "执行异议裁定送达之日",
    periodValue: 15,
    periodUnit: "DAYS",
    category: "ENFORCEMENT",
    legalBasis: "《民诉法解释（2022修正）》第三百零三条、第三百零四条",
    legalBasisUrl: `${CPL_INTERPRETATION_URL}#tiao_303`,
    applicableProcedures: ["ENFORCEMENT_OBJECTION"],
    applicableCategories: ["CIVIL_COMMERCIAL"],
    remindDays: 7,
    sortOrder: 220,
    triggerKey: "ENFORCEMENT_OBJECTION_RULING_SERVED",
    roll: "YES"
  },
  {
    code: "FOREIGN_APPEAL",
    name: "涉外当事人上诉期限",
    description:
      "涉外当事人上诉 30 日，自判决书、裁定书送达之日起算；主体在中华人民共和国领域内没有住所。" +
      ADMIN_ARTICLE_101_NOTE +
      "。北大法宝核验 2026-12-25",
    triggerLabel: "判决书、裁定书送达之日",
    periodValue: 30,
    periodUnit: "DAYS",
    category: "APPEAL",
    legalBasis: "《中华人民共和国民事诉讼法（2023修正）》第二百八十六条",
    legalBasisUrl: `${CPL_URL}#tiao_286`,
    applicableProcedures: ["FIRST_INSTANCE"],
    applicableCategories: ["CIVIL_COMMERCIAL", "ADMINISTRATIVE"],
    remindDays: 10,
    sortOrder: 230,
    triggerKey: "DECISION_SERVED",
    roll: "YES"
  },
  {
    code: "FOREIGN_DEFENSE_SECOND",
    name: "涉外被上诉人答辩期限",
    description:
      "涉外被上诉人答辩 30 日，自收到上诉状副本后起算；主体在中华人民共和国领域内没有住所。" +
      ADMIN_ARTICLE_101_NOTE +
      "。北大法宝核验 2026-12-25",
    triggerLabel: "收到上诉状副本后",
    periodValue: 30,
    periodUnit: "DAYS",
    category: "RESPONSE",
    legalBasis: "《中华人民共和国民事诉讼法（2023修正）》第二百八十六条",
    legalBasisUrl: `${CPL_URL}#tiao_286`,
    applicableProcedures: ["SECOND_INSTANCE"],
    applicableCategories: ["CIVIL_COMMERCIAL", "ADMINISTRATIVE"],
    remindDays: 7,
    sortOrder: 240,
    triggerKey: "APPEAL_COPY_RECEIVED",
    roll: "YES"
  },
  {
    code: "FOREIGN_DEFENSE_FIRST",
    name: "涉外一审答辩期限",
    description:
      "涉外一审答辩 30 日，自收到起诉状副本之日起算；被告在中华人民共和国领域内没有住所；管辖异议联动改期。" +
      ADMIN_ARTICLE_101_NOTE +
      "。北大法宝核验 2026-12-25",
    triggerLabel: "收到起诉状副本之日",
    periodValue: 30,
    periodUnit: "DAYS",
    category: "RESPONSE",
    legalBasis: "《中华人民共和国民事诉讼法（2023修正）》第二百八十五条",
    legalBasisUrl: `${CPL_URL}#tiao_285`,
    applicableProcedures: ["FIRST_INSTANCE"],
    applicableCategories: ["CIVIL_COMMERCIAL", "ADMINISTRATIVE"],
    remindDays: 7,
    sortOrder: 250,
    triggerKey: "COMPLAINT_COPY_RECEIVED",
    roll: "YES"
  },
  {
    code: "LABOR_ARBITRATION_SUE_WORKER",
    name: "劳动者不服一裁终局裁决起诉期限",
    description:
      "劳动者不服一裁终局裁决起诉 15 日，自收到仲裁裁决书之日起算；主体为劳动者，裁决属第 47 条一裁终局。北大法宝核验 2026-12-25",
    triggerLabel: "收到仲裁裁决书之日",
    periodValue: 15,
    periodUnit: "DAYS",
    category: "APPEAL",
    legalBasis: "《中华人民共和国劳动争议调解仲裁法》第四十八条",
    legalBasisUrl: `${LABOR_ARBITRATION_LAW_URL}#tiao_48`,
    applicableProcedures: ["LABOR_ARBITRATION"],
    applicableCategories: ["CIVIL_COMMERCIAL", "LABOR_ARBITRATION"],
    remindDays: 7,
    sortOrder: 260,
    triggerKey: "AWARD_RECEIVED",
    roll: "YES"
  },
  {
    code: "LABOR_ARBITRATION_SET_ASIDE_EMPLOYER",
    name: "用人单位申请撤销一裁终局裁决期限",
    description:
      "用人单位申请撤销一裁终局裁决 30 日，自收到仲裁裁决书之日起算；主体为用人单位，裁决属第 47 条一裁终局。北大法宝核验 2026-12-25",
    triggerLabel: "收到仲裁裁决书之日",
    periodValue: 30,
    periodUnit: "DAYS",
    category: "ARBITRATION_SET_ASIDE",
    legalBasis: "《中华人民共和国劳动争议调解仲裁法》第四十九条",
    legalBasisUrl: `${LABOR_ARBITRATION_LAW_URL}#tiao_49`,
    applicableProcedures: ["LABOR_ARBITRATION"],
    applicableCategories: ["CIVIL_COMMERCIAL", "LABOR_ARBITRATION"],
    remindDays: 10,
    sortOrder: 270,
    triggerKey: "AWARD_RECEIVED",
    roll: "YES"
  },
  {
    code: "LABOR_ARBITRATION_SUE_AFTER_SET_ASIDE",
    name: "劳动仲裁裁决被撤销后起诉期限",
    description:
      "劳动仲裁裁决被撤销后起诉 15 日，自收到裁定书之日起算。北大法宝核验 2026-12-25",
    triggerLabel: "收到裁定书之日",
    periodValue: 15,
    periodUnit: "DAYS",
    category: "APPEAL",
    legalBasis: "《中华人民共和国劳动争议调解仲裁法》第四十九条",
    legalBasisUrl: `${LABOR_ARBITRATION_LAW_URL}#tiao_49`,
    applicableProcedures: ["ARBITRATION_SET_ASIDE"],
    applicableCategories: ["CIVIL_COMMERCIAL", "LABOR_ARBITRATION"],
    remindDays: 7,
    sortOrder: 280,
    triggerKey: "SET_ASIDE_RULING_RECEIVED",
    roll: "YES"
  }
];

/** 行政诉讼法第 101 条原文链接（设计稿「法条核验」节；供涉外规则在行政案件中的衔接依据回看） */
export const ADMIN_ARTICLE_101_URL = `${ADMIN_LITIGATION_LAW_URL}#tiao_101`;

export const V49_RULE_CODES: ReadonlySet<string> = new Set(v49RuleSeeds.map((r) => r.code));
export const V50_RULE_CODES: ReadonlySet<string> = new Set(deadlineRuleSeedsV50.map((r) => r.code));

export async function seedV50DeadlineRules(prisma: PrismaClient) {
  for (const rule of deadlineRuleSeedsV50) {
    // 硬防线：v50 不得回写 v49 的 code（v49 的 upsert 会重写 verifiedAt）
    if (V49_RULE_CODES.has(rule.code)) {
      throw new Error(`v50 规则 code 与 v49 重叠，禁止回写：${rule.code}`);
    }
    await prisma.deadlineRule.upsert({
      where: { code: rule.code },
      create: {
        code: rule.code,
        name: rule.name,
        description: rule.description,
        triggerLabel: rule.triggerLabel,
        periodValue: rule.periodValue,
        periodUnit: rule.periodUnit,
        category: rule.category,
        legalBasis: rule.legalBasis,
        legalBasisUrl: rule.legalBasisUrl,
        verifiedAt: VERIFIED_AT,
        applicableProcedures: rule.applicableProcedures,
        applicableCategories: rule.applicableCategories,
        remindDays: rule.remindDays,
        enabled: true,
        isBuiltIn: true,
        sortOrder: rule.sortOrder,
        triggerKey: rule.triggerKey,
        roll: rule.roll
      },
      // 只新增：已存在同 code 的规则不更新任何字段
      update: {}
    });
  }
  console.log(`✓ v0.50 法定期限规则 ${deadlineRuleSeedsV50.length} 条（北大法宝核验 ${VERIFIED_AT.toISOString().slice(0, 10)}）`);
}
