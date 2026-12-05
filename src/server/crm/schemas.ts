import { z } from "zod/v3";

const EFFECTIVE_SUMMARY_OUTCOMES = new Set([
  "CONNECTED",
  "VISIT_BOOKED",
  "DEFERRED",
  "NO_INTENT",
]);

export const salesLeadStageSchema = z.enum([
  "NEW",
  "CONTACTED",
  "NEED_CONFIRMED",
  "VISIT_BOOKED",
  "VISITED",
  "HANDED_TO_LAWYER",
  "CONVERTED",
  "NURTURING",
  "LOST",
]);

export const salesLeadFieldsSchema = z.object(
  {
    title: z
      .string({
        required_error: "请填写咨询事项",
        invalid_type_error: "咨询事项格式不正确",
      })
      .trim()
      .min(1, "请填写咨询事项")
      .max(160, "咨询事项最多 160 个字符"),
    summary: z
      .string({ invalid_type_error: "摘要格式不正确" })
      .trim()
      .max(2000, "摘要最多 2000 个字符")
      .optional(),
    sourceName: z
      .string({ invalid_type_error: "来源名称格式不正确" })
      .trim()
      .max(80, "来源名称最多 80 个字符")
      .optional(),
    intentLevel: z
      .enum(["A", "B", "C"], {
        errorMap: () => ({ message: "请选择有效的意向等级" }),
      })
      .optional()
      .nullable(),
    nextFollowUpAt: z.coerce
      .date({
        errorMap: () => ({ message: "请选择有效的下次跟进日期" }),
      })
      .optional()
      .nullable(),
  },
  {
    required_error: "请填写销售机会信息",
    invalid_type_error: "销售机会信息格式不正确",
  },
);

export const createSalesLeadSchema = salesLeadFieldsSchema.extend({
  clientId: z.string().cuid(),
  ownerId: z.string().cuid().optional().or(z.literal("")),
  stage: salesLeadStageSchema.default("NEW"),
});

export const salesLeadListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  scope: z.enum(["mine", "all", "pool"]).default("mine"),
  stage: salesLeadStageSchema.optional(),
  intentLevel: z.enum(["A", "B", "C"]).optional(),
  ownerId: z.string().cuid().optional(),
  poolStatus: z.enum(["OWNED", "WARNING", "POOL", "CLOSED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

export type CreateSalesLeadInput = z.infer<typeof createSalesLeadSchema>;
export type SalesLeadListQuery = z.infer<typeof salesLeadListQuerySchema>;

export const recordActivitySchema = z
  .object({
    salesLeadId: z.string().cuid(),
    channel: z.enum(["PHONE", "WECHAT", "EMAIL", "MEETING", "OTHER"]),
    direction: z
      .enum(["OUTBOUND", "INBOUND", "INTERNAL"])
      .default("OUTBOUND"),
    outcome: z.enum([
      "NO_ANSWER",
      "CONNECTED",
      "VISIT_BOOKED",
      "DEFERRED",
      "NO_INTENT",
      "OTHER",
    ]),
    summary: z.string().trim().max(3000),
    intentLevel: z.enum(["A", "B", "C"]).optional().nullable(),
    occurredAt: z.coerce.date().default(() => new Date()),
    visitAt: z.coerce.date().optional().nullable(),
    nextAction: z.string().trim().max(500).optional().or(z.literal("")),
    nextFollowUpAt: z.coerce.date().optional().nullable(),
    followUpId: z.string().cuid().optional().nullable(),
    operationId: z.string().uuid(),
  })
  .superRefine((value, context) => {
    if (EFFECTIVE_SUMMARY_OUTCOMES.has(value.outcome) && !value.summary) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["summary"],
        message: "有效沟通必须填写摘要",
      });
    }
    if (value.outcome === "VISIT_BOOKED" && !value.visitAt) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["visitAt"],
        message: "预约到所必须填写到所时间",
      });
    }
  });

export type RecordActivityInput = z.infer<typeof recordActivitySchema>;

export const createFollowUpSchema = z.object({
  salesLeadId: z.string().cuid(),
  type: z.enum([
    "CALL",
    "WECHAT",
    "MEETING",
    "OFFICE_VISIT",
    "MATERIAL",
    "OTHER",
  ]),
  title: z.string().trim().min(1, "请填写跟进事项").max(200),
  dueAt: z.coerce.date(),
  assigneeId: z.string().cuid().optional(),
  priority: z.coerce.number().int().min(0).max(2).default(0),
});

export const completeFollowUpSchema = z.object({
  followUpId: z.string().cuid(),
  result: z.string().trim().min(1, "请填写跟进结果").max(3000),
});

export type CreateFollowUpInput = z.infer<typeof createFollowUpSchema>;
export type CompleteFollowUpInput = z.infer<typeof completeFollowUpSchema>;

export const leadPoolRuleSchema = z.object({
  version: z.number().int().min(1),
  enabled: z.boolean(),
  warningDays: z.number().int().min(1).max(365),
  graceDays: z.number().int().min(1).max(90),
  firstFollowUpHours: z.number().int().min(1).max(720),
  maxActiveLeads: z.number().int().min(1).max(1000).nullable().optional(),
});

export type LeadPoolRuleInput = z.infer<typeof leadPoolRuleSchema>;
