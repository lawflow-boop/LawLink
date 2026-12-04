import { createSalesLeadSchema } from "@/server/crm/schemas";
import { z } from "zod";

function requiredText(label: string, maxLength: number) {
  return z
    .string({
      required_error: `请填写${label}`,
      invalid_type_error: `${label}格式不正确`,
    })
    .trim()
    .min(1, `请填写${label}`)
    .max(maxLength, `${label}最多 ${maxLength} 个字符`);
}

function optionalText(label: string, maxLength: number) {
  return z
    .string({ invalid_type_error: `${label}格式不正确` })
    .trim()
    .max(maxLength, `${label}最多 ${maxLength} 个字符`)
    .optional();
}

const operationIdSchema = z
  .string({
    required_error: "请提供操作标识",
    invalid_type_error: "操作标识格式不正确",
  })
  .uuid("操作标识格式不正确");

const customerKindErrorMap: z.ZodErrorMap = () => ({
  message: "请选择有效的客户类型",
});

const sharedLeadFields = createSalesLeadSchema.pick({
  title: true,
  summary: true,
  sourceName: true,
  intentLevel: true,
  nextFollowUpAt: true,
}).shape;

export const customerEntryLeadSchema = z
  .object(sharedLeadFields, {
    required_error: "请填写销售机会信息",
    invalid_type_error: "销售机会信息格式不正确",
  })
  .extend({
    title: requiredText("咨询事项", 160),
    summary: optionalText("摘要", 2000),
    sourceName: optionalText("来源名称", 80),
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
  })
  .strict("销售机会包含不支持的字段");

export const enterpriseCustomerCreateSchema = z
  .object(
    {
      kind: z.literal("ENTERPRISE", { errorMap: customerKindErrorMap }),
      enterpriseArchiveId: z
        .string({
          required_error: "请选择企业档案",
          invalid_type_error: "企业档案标识格式不正确",
        })
        .cuid("企业档案标识格式不正确"),
      contactName: optionalText("联系人姓名", 40),
      contactPhone: optionalText("联系人电话", 30),
      operationId: operationIdSchema,
      lead: customerEntryLeadSchema,
    },
    { invalid_type_error: "企业客户信息格式不正确" },
  )
  .strict("企业输入包含不支持的字段");

export const individualCustomerCreateSchema = z
  .object(
    {
      kind: z.literal("INDIVIDUAL", { errorMap: customerKindErrorMap }),
      name: requiredText("客户姓名", 120),
      phone: requiredText("手机号", 30),
      address: optionalText("地址", 200),
      gender: z
        .enum(["MALE", "FEMALE", ""], {
          errorMap: () => ({ message: "请选择有效的性别" }),
        })
        .optional(),
      notes: optionalText("备注", 1000),
      existingClientId: z
        .string({ invalid_type_error: "已有客户标识格式不正确" })
        .cuid("已有客户标识格式不正确")
        .optional(),
      confirmPossibleDuplicate: z
        .boolean({ invalid_type_error: "请选择是否确认可能重复" })
        .default(false),
      operationId: operationIdSchema,
      lead: customerEntryLeadSchema,
    },
    { invalid_type_error: "个人客户信息格式不正确" },
  )
  .strict("个人输入包含不支持的字段");

export const salesCustomerCreateSchema = z.discriminatedUnion(
  "kind",
  [enterpriseCustomerCreateSchema, individualCustomerCreateSchema],
  { errorMap: customerKindErrorMap },
);

export const salesCustomerSearchSchema = z
  .object(
    {
      type: z.enum(["ENTERPRISE", "INDIVIDUAL"], {
        errorMap: () => ({ message: "请选择有效的检索类型" }),
      }),
      query: z
        .string({ invalid_type_error: "检索关键词格式不正确" })
        .trim()
        .max(100, "检索关键词最多 100 个字符")
        .default(""),
      name: optionalText("客户姓名", 120),
      phone: optionalText("手机号", 30),
    },
    { invalid_type_error: "检索条件格式不正确" },
  )
  .strict("检索条件包含不支持的字段");

export type CustomerEntryLeadInput = z.input<
  typeof customerEntryLeadSchema
>;
export type CustomerEntryLeadParsed = z.output<
  typeof customerEntryLeadSchema
>;
export type EnterpriseCustomerCreateInput = z.input<
  typeof enterpriseCustomerCreateSchema
>;
export type EnterpriseCustomerCreateParsed = z.output<
  typeof enterpriseCustomerCreateSchema
>;
export type IndividualCustomerCreateInput = z.input<
  typeof individualCustomerCreateSchema
>;
export type IndividualCustomerCreateParsed = z.output<
  typeof individualCustomerCreateSchema
>;
export type SalesCustomerCreateInput = z.input<
  typeof salesCustomerCreateSchema
>;
export type SalesCustomerCreateParsed = z.output<
  typeof salesCustomerCreateSchema
>;
export type SalesCustomerSearchInput = z.input<
  typeof salesCustomerSearchSchema
>;
export type SalesCustomerSearchParsed = z.output<
  typeof salesCustomerSearchSchema
>;
