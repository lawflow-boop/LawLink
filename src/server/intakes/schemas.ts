import { needsOpponent } from "@/lib/matters/summary-fields";
import { ALL_CLIENT_ID_TYPES } from "@/lib/clients/person-id";
import { z } from "zod";
import { matterCategorySchema, partyInputSchema, procedureTypeSchema } from "@/server/matters/schemas";

export const intakeStatusSchema = z.enum([
  "INTAKE",
  "PENDING_CONFIRMATION",
  "CONVERTED",
  "DECLINED",
  "NEEDS_REVISION"
]);

export const feeTypeSchema = z.enum(["FIXED", "CONTINGENCY", "TIMED"]);

export const clientTypeSchema = z.enum(["INDIVIDUAL", "COMPANY", "ORGANIZATION"]);

export const litigationStandingSchema = z.enum([
  "PLAINTIFF",
  "JOINT_PLAINTIFF",
  "DEFENDANT",
  "JOINT_DEFENDANT",
  "THIRD_PARTY",
  "COUNTERCLAIM_PLAINTIFF",
  "COUNTERCLAIM_DEFENDANT",
  "APPELLANT",
  "APPELLEE",
  "RETRIAL_APPLICANT",
  "RETRIAL_RESPONDENT",
  "ENFORCEMENT_APPLICANT",
  "EXECUTED_PERSON",
  "CRIMINAL_DEFENDANT",
  "CRIMINAL_VICTIM",
  "PRIVATE_PROSECUTOR",
  "CRIMINAL_INCIDENTAL_PLAINTIFF",
  "ARBITRATION_CLAIMANT",
  "ARBITRATION_RESPONDENT",
  "ADMIN_PLAINTIFF",
  "ADMIN_DEFENDANT",
  "ADMIN_RECONSIDERATION_APPLICANT",
  "ADMIN_RECONSIDERATION_RESPONDENT",
  "NON_LITIGATION_PARTY"
]);

const litigationIntakeCategories = new Set([
  "CIVIL_COMMERCIAL",
  "LABOR_ARBITRATION",
  "COMMERCIAL_ARBITRATION",
  "CRIMINAL",
  "ADMINISTRATIVE"
]);

// HTML number 输入框留空时，react-hook-form 的 valueAsNumber 会产生 NaN。
// 可选金额应将其视为“未填写”，否则 resolver 会在用户看不到的字段上阻断提交。
const optionalNonnegativeNumberSchema = z.preprocess(
  (value) => (typeof value === "number" && Number.isNaN(value) ? undefined : value),
  z.coerce.number().nonnegative("金额不能为负数").optional()
);

const intakeCreateBaseSchema = z.object({
  // 基础
  // 案件名称去除所有空白字符（产品要求，避免列表/详情显示空格）
  title: z.preprocess(
    (v) => (typeof v === "string" ? v.replace(/\s+/g, "") : v),
    z.string().max(200).optional().or(z.literal(""))
  ),
  category: matterCategorySchema,
  firmCaseNo: z.string().trim().max(100, "所案号不能超过100字").optional(),
  causeId: z.string().cuid().optional().or(z.literal("")),
  causeFreeText: z.string().max(200).optional().or(z.literal("")),
  description: z.string().max(2000).optional().or(z.literal("")),
  receivedAt: z.preprocess(v => v === null || v === "" ? undefined : v, z.coerce.date({ message: "请填写有效收案日" }).optional()),

  // 程序 + 诉讼地位 + 机构 + 标的
  firstProcedureType: procedureTypeSchema.optional(),
  firstAgency: z.string().max(120).optional().or(z.literal("")),
  jurisdiction: z.string().max(120).optional().or(z.literal("")),
  ourStanding: litigationStandingSchema.optional(),
  claimAmount: optionalNonnegativeNumberSchema,
  claimDescription: z.string().max(500).optional().or(z.literal("")),

  // v0.30: 律协备案 + 是否反诉
  barFiling: z.enum(["NONE", "COLLECTIVE", "SENSITIVE", "MAJOR", "OTHER"]).optional(),
  counterclaim: z.boolean().default(false),

  // v0.31: 非诉 / 顾问 / 专项 专属
  businessType: z.string().max(60).optional().or(z.literal("")),
  serviceScope: z.string().max(1000).optional().or(z.literal("")),
  deliverables: z.string().max(500).optional().or(z.literal("")),
  counselType: z.string().max(40).optional().or(z.literal("")),
  serviceStart: z.coerce.date().optional(),
  serviceEnd: z.coerce.date().optional(),

  // 委托方 + 联系人
  clientId: z.string().cuid().optional().or(z.literal("")),
  clientName: z.string().max(120).optional().or(z.literal("")),
  clientType: clientTypeSchema.optional(),
  contactName: z.string().max(40).optional().or(z.literal("")),
  contactPhone: z.string().max(30).optional().or(z.literal("")),

  // 企业自动填充（元典查询结果，透传到 Client 创建）
  clientIdType: z.enum(ALL_CLIENT_ID_TYPES).optional().or(z.literal("")),
  clientIdNumber: z.string().max(50).optional().or(z.literal("")),
  clientAddress: z.string().max(200).optional().or(z.literal("")),
  clientLegalRep: z.string().max(40).optional().or(z.literal("")),
  clientFormerNames: z.array(z.string().max(120)).max(30).optional(),

  // 律师费
  feeType: feeTypeSchema.optional(),
  feeAmount: optionalNonnegativeNumberSchema, // FIXED: 总金额；CONTINGENCY: 基础办案费
  contingencyTerms: z.string().max(1000).optional().or(z.literal("")), // CONTINGENCY 收费方式
  feeSchedule: z.string().max(500).optional().or(z.literal("")),
  feeNote: z.string().max(500).optional().or(z.literal("")),

  // 团队
  ownerUserId: z.string().cuid().optional().or(z.literal("")),
  coUserIds: z.array(z.string().cuid()).default([]),

  // 对方 / 第三人（其中可能有 standing）
  parties: z.array(partyInputSchema).default([])
});

function requireLitigationStandings(
  data: z.infer<typeof intakeCreateBaseSchema>,
  ctx: z.RefinementCtx
) {
  if (!litigationIntakeCategories.has(data.category)) return;

  if (!data.ourStanding) {
    ctx.addIssue({
      path: ["ourStanding"],
      code: z.ZodIssueCode.custom,
      message: "请选择委托方诉讼地位"
    });
  }

  data.parties.forEach((party, index) => {
    // 委托方的诉讼地位保存在 ourStanding；表单内委托方占 parties[0]，不能再要求它单独填写 standing，
    // 否则已选「我方诉讼地位」仍提示未选择、无法进入下一步（2026-09-14 用户反馈）
    if (party.role === "CLIENT_PARTY") return;
    if (!party.standing) {
      ctx.addIssue({
        path: ["parties", index, "standing"],
        code: z.ZodIssueCode.custom,
        message: "请选择诉讼地位"
      });
    }
  });
}

// HTML 空输入与数据库空值表示相同。补正无实质变化时保留原始值，避免旧检索无故失效。
export function intakeScopeFields(
  input: { businessType?: string; serviceScope?: string },
  previous?: { businessType: string | null; serviceScope: string | null }
) {
  function normalize(value?: string, prior?: string | null) {
    const next = value?.trim() || null;
    return prior !== undefined && (prior?.trim() || null) === next ? prior : next;
  }
  return {
    businessType: normalize(input.businessType, previous?.businessType),
    serviceScope: normalize(input.serviceScope, previous?.serviceScope)
  };
}

export const intakeCreateSchema = intakeCreateBaseSchema.superRefine(requireLitigationStandings);

// 保存补正沿用基础校验，送审另验概要。表单内客户在 parties，提交时已拆到顶层。
export function intakeGaps(data: {
  category: IntakeCreateInput["category"];
  firstProcedureType?: IntakeCreateInput["firstProcedureType"] | null;
  firmCaseNo?: string;
  causeId?: string | null;
  causeFreeText?: string | null;
  receivedAt?: Date;
  clientName?: string | null;
  clientId?: string | null;
  parties: { role: string; name: string }[];
}) {
  const gaps: Record<string, string> = {};
  if (!data.firmCaseNo?.trim()) gaps.firmCaseNo = "请填写所案号";
  if (!data.causeId && !data.causeFreeText?.trim()) gaps.causeFreeText = "请选择或填写案由";
  if (!data.receivedAt || !Number.isFinite(data.receivedAt.getTime())) gaps.receivedAt = "请填写收案日";
  if (!data.clientId && !data.clientName?.trim()) gaps.clientName = "请选择或填写客户";
  if (needsOpponent(data.category, data.firstProcedureType) && !data.parties.some(p => p.role === "OPPOSING_PARTY" && p.name.trim())) {
    gaps.parties = "请至少填写一名对方当事人";
  }
  return gaps;
}

export const intakeSubmitSchema = intakeCreateSchema.superRefine((data, ctx) => {
  const client = data.parties.find(p => p.role === "CLIENT_PARTY");
  const gaps = intakeGaps({ ...data, clientName: client?.name ?? data.clientName });
  for (const [key, message] of Object.entries(gaps)) {
    ctx.addIssue({ code: "custom", path: key === "parties" ? ["parties", "root"] : [key], message });
  }
});

export const intakeUpdateSchema = intakeCreateBaseSchema.extend({
  id: z.string().cuid()
}).superRefine(requireLitigationStandings);

export const intakeListQuerySchema = z.object({
  scope: z.enum(["all", "mine", "team"]).default("all"),
  teamId: z.string().cuid().optional(),
  ownerId: z.string().cuid().optional(),
  search: z.string().optional(),
  category: matterCategorySchema.optional(),
  status: intakeStatusSchema.optional(),
  statusIn: z.array(intakeStatusSchema).optional(),
  receivedAtFrom: z.coerce.date().optional(),
  receivedAtTo: z.coerce.date().optional(),
  sortBy: z.enum(["intakeDate", "claimAmount"]).default("intakeDate"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20)
});

export const declineIntakeSchema = z.object({
  id: z.string().cuid(),
  reason: z.string().min(1, "请填写不接案原因").max(500)
});

export type IntakeCreateInput = z.infer<typeof intakeCreateSchema>;
export type IntakeListQuery = z.infer<typeof intakeListQuerySchema>;
export type DeclineIntakeInput = z.infer<typeof declineIntakeSchema>;
