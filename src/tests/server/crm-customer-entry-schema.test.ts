import { describe, expect, it } from "vitest";
import {
  customerEntryLeadSchema,
  enterpriseCustomerCreateSchema,
  individualCustomerCreateSchema,
  salesIndividualDuplicateSearchSchema,
  salesCustomerSearchSchema,
} from "@/server/crm/customer-entry/schemas";
import {
  createSalesLeadSchema,
  salesLeadFieldsSchema,
} from "@/server/crm/schemas";
import type {
  CustomerEntryLeadInput,
  EnterpriseCustomerCreateInput,
  EnterpriseCustomerCreateParsed,
  IndividualCustomerCreateInput,
  IndividualCustomerCreateParsed,
  SalesIndividualDuplicateSearchInput,
  SalesIndividualDuplicateSearchParsed,
  SalesCustomerSearchInput,
  SalesCustomerSearchParsed,
} from "@/server/crm/customer-entry/schemas";

const lead: CustomerEntryLeadInput = {
  title: "法律咨询",
  intentLevel: "A",
};

const enterpriseInput = {
  kind: "ENTERPRISE",
  enterpriseArchiveId: "cmcrmcustomer000000000001",
  contactName: "王经理",
  contactPhone: "13800000000",
  operationId: "11111111-1111-4111-8111-111111111111",
  lead,
} satisfies EnterpriseCustomerCreateInput;

const individualInput = {
  kind: "INDIVIDUAL",
  name: "张三",
  phone: "13800000000",
  operationId: "22222222-2222-4222-8222-222222222222",
  lead,
} satisfies IndividualCustomerCreateInput;

type IssueResult = {
  success: boolean;
  error?: {
    issues: Array<{
      path: Array<string | number>;
      message: string;
    }>;
  };
};

function expectIssue(
  result: IssueResult,
  path: Array<string | number>,
  message: string,
) {
  expect(result.success).toBe(false);
  if (!result.success) {
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path, message }),
    );
  }
}

describe("销售快捷建档输入", () => {
  it("客户入口与销售线索复用同一组销售机会字段", () => {
    for (const field of [
      "title",
      "summary",
      "sourceName",
      "intentLevel",
      "nextFollowUpAt",
    ] as const) {
      expect(customerEntryLeadSchema.shape[field]).toBe(
        salesLeadFieldsSchema.shape[field],
      );
      expect(createSalesLeadSchema.shape[field]).toBe(
        salesLeadFieldsSchema.shape[field],
      );
    }
  });

  it("企业输入只信任 enterpriseArchiveId，并拒绝顶层企业字段", () => {
    const parsed: EnterpriseCustomerCreateParsed =
      enterpriseCustomerCreateSchema.parse(enterpriseInput);
    expect(parsed.enterpriseArchiveId).toBe(
      "cmcrmcustomer000000000001",
    );
    expect(parsed).not.toHaveProperty("name");
    const strictResult = enterpriseCustomerCreateSchema.safeParse({
      ...enterpriseInput,
      name: "客户端伪造企业名称",
    });
    expect(strictResult.success).toBe(false);
    if (!strictResult.success) {
      expect(strictResult.error.issues.map((issue) => issue.message)).toContain(
        "企业输入包含不支持的字段",
      );
    }
  });

  it("企业联系人电话在 schema 输出中归一化并保留 +86", () => {
    const parsed = enterpriseCustomerCreateSchema.parse({
      ...enterpriseInput,
      contactPhone: "  +86 138 0000 0000  ",
    });

    expect(parsed.contactPhone).toBe("+8613800000000");
  });

  it.each([
    ["138 0000 (0000)", "13800000000"],
    ["010 1234 (5678)", "01012345678"],
    ["010 12345678", "01012345678"],
    ["400 123 4567", "4001234567"],
    ["800 123 4567", "8001234567"],
    ["+1 415 555 2671", "+14155552671"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("企业联系人按项目语义接受合法主号码：%s", (contactPhone, expected) => {
    const parsed = enterpriseCustomerCreateSchema.parse({
      ...enterpriseInput,
      contactPhone,
    });

    expect(parsed.contactPhone).toBe(expected);
  });

  it.each([
    [
      "010-12345678-123",
      "01012345678;ext=123",
    ],
    [
      "010 12345678 转123",
      "01012345678;ext=123",
    ],
    [
      "+86 (010) 1234-5678 ext 123",
      "+861012345678;ext=123",
    ],
    [
      "010 12345678 123",
      "01012345678;ext=123",
    ],
    [
      "010 12345678 (123)",
      "01012345678;ext=123",
    ],
    [
      "13800000000 (123)",
      "13800000000;ext=123",
    ],
    [
      "138 0000 0000 123",
      "13800000000;ext=123",
    ],
    [
      "+86 138 0000 0000 ext 123",
      "+8613800000000;ext=123",
    ],
  ])(
    "企业联系人扩展号不被静默丢弃：%s",
    (contactPhone, expected) => {
      const parsed = enterpriseCustomerCreateSchema.parse({
        ...enterpriseInput,
        contactPhone,
      });

      expect(parsed.contactPhone).toBe(expected);
    },
  );

  it("企业联系人电话为空时输出 undefined", () => {
    const parsed = enterpriseCustomerCreateSchema.parse({
      ...enterpriseInput,
      contactPhone: "   ",
    });

    expect(parsed.contactPhone).toBeUndefined();
  });

  it.each([
    "待确认",
    "138000",
    "1380000000",
    "138 000 0000",
    "138-000-0000",
    "138 000 0000 123",
    "138-000-0000-123",
    "+86 138 000 0000",
    "+86 138 000 0000 ext 123",
    "138000000000",
    "141555526710",
    "+141555526710",
    "123-45 ext 123",
    "138\u0000 0000 0000",
  ])("企业联系人非法电话被拒绝：%s", (contactPhone) => {
    const result = enterpriseCustomerCreateSchema.safeParse({
      ...enterpriseInput,
      contactPhone,
    });

    expectIssue(result, ["contactPhone"], "联系人电话格式不正确");
  });

  it("销售机会拒绝嵌套的未知字段", () => {
    const result = enterpriseCustomerCreateSchema.safeParse({
      ...enterpriseInput,
      lead: {
        ...lead,
        phone: "13800000000",
      },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        "销售机会包含不支持的字段",
      );
    }
  });

  it("个人输入必须有姓名和手机号", () => {
    expect(
      individualCustomerCreateSchema.safeParse(individualInput).success,
    ).toBe(true);
    expectIssue(
      individualCustomerCreateSchema.safeParse({
        ...individualInput,
        name: "",
        phone: "",
      }),
      ["name"],
      "请填写客户姓名",
    );
  });

  it.each([
    {
      name: "企业档案",
      result: enterpriseCustomerCreateSchema.safeParse({
        ...enterpriseInput,
        enterpriseArchiveId: undefined,
      }),
      path: ["enterpriseArchiveId"],
      message: "请选择企业档案",
    },
    {
      name: "操作标识",
      result: enterpriseCustomerCreateSchema.safeParse({
        ...enterpriseInput,
        operationId: undefined,
      }),
      path: ["operationId"],
      message: "请提供操作标识",
    },
    {
      name: "销售机会",
      result: enterpriseCustomerCreateSchema.safeParse({
        ...enterpriseInput,
        lead: undefined,
      }),
      path: ["lead"],
      message: "请填写销售机会信息",
    },
  ])("$name 缺失时返回中文必填提示", ({ result, path, message }) => {
    expectIssue(result, path, message);
  });

  it.each([
    {
      name: "客户姓名",
      result: individualCustomerCreateSchema.safeParse({
        ...individualInput,
        name: "张".repeat(121),
      }),
      path: ["name"],
      message: "客户姓名最多 120 个字符",
    },
    {
      name: "手机号",
      result: individualCustomerCreateSchema.safeParse({
        ...individualInput,
        phone: "1".repeat(31),
      }),
      path: ["phone"],
      message: "手机号最多 30 个字符",
    },
    {
      name: "销售机会标题",
      result: enterpriseCustomerCreateSchema.safeParse({
        ...enterpriseInput,
        lead: {
          ...lead,
          title: "法".repeat(161),
        },
      }),
      path: ["lead", "title"],
      message: "咨询事项最多 160 个字符",
    },
    {
      name: "检索关键词",
      result: salesCustomerSearchSchema.safeParse({
        type: "ENTERPRISE",
        query: "企".repeat(101),
      }),
      path: ["query"],
      message: "检索关键词最多 100 个字符",
    },
  ])("$name 超长时返回中文长度提示", ({ result, path, message }) => {
    expectIssue(result, path, message);
  });

  it.each([
    {
      name: "企业档案标识",
      result: enterpriseCustomerCreateSchema.safeParse({
        ...enterpriseInput,
        enterpriseArchiveId: "invalid",
      }),
      path: ["enterpriseArchiveId"],
      message: "企业档案标识格式不正确",
    },
    {
      name: "已有客户标识",
      result: individualCustomerCreateSchema.safeParse({
        ...individualInput,
        existingClientId: "invalid",
      }),
      path: ["existingClientId"],
      message: "已有客户标识格式不正确",
    },
  ])("$name 错误时返回中文 CUID 提示", ({ result, path, message }) => {
    expectIssue(result, path, message);
  });

  it("操作标识错误时返回中文 UUID 提示", () => {
    expectIssue(
      individualCustomerCreateSchema.safeParse({
        ...individualInput,
        operationId: "invalid",
      }),
      ["operationId"],
      "操作标识格式不正确",
    );
  });

  it.each([
    {
      name: "检索类型",
      result: salesCustomerSearchSchema.safeParse({
        type: "OTHER",
        query: "测试企业",
      }),
      path: ["type"],
      message: "请选择有效的检索类型",
    },
    {
      name: "意向等级",
      result: individualCustomerCreateSchema.safeParse({
        ...individualInput,
        lead: {
          ...lead,
          intentLevel: "D",
        },
      }),
      path: ["lead", "intentLevel"],
      message: "请选择有效的意向等级",
    },
    {
      name: "性别",
      result: individualCustomerCreateSchema.safeParse({
        ...individualInput,
        gender: "OTHER",
      }),
      path: ["gender"],
      message: "请选择有效的性别",
    },
  ])("$name 错误时返回中文枚举提示", ({ result, path, message }) => {
    expectIssue(result, path, message);
  });

  it("跟进日期错误时返回中文日期提示", () => {
    expectIssue(
      individualCustomerCreateSchema.safeParse({
        ...individualInput,
        lead: {
          ...lead,
          nextFollowUpAt: "not-a-date",
        },
      }),
      ["lead", "nextFollowUpAt"],
      "请选择有效的下次跟进日期",
    );
  });

  it("检索类型限定为企业或个人", () => {
    expect(
      salesCustomerSearchSchema.safeParse({
        type: "ENTERPRISE",
        query: "测试企业",
      }).success,
    ).toBe(true);
    expect(
      salesCustomerSearchSchema.safeParse({
        type: "OTHER",
        query: "测试企业",
      }).success,
    ).toBe(false);
  });

  it("个人查重 schema 只接受安全的可选姓名或手机号", () => {
    const nameInput: SalesIndividualDuplicateSearchInput = {
      name: "张三",
    };
    const phoneInput: SalesIndividualDuplicateSearchInput = {
      phone: "+86 (138) 0000-0000",
    };

    const parsedName: SalesIndividualDuplicateSearchParsed =
      salesIndividualDuplicateSearchSchema.parse(nameInput);
    const parsedPhone: SalesIndividualDuplicateSearchParsed =
      salesIndividualDuplicateSearchSchema.parse(phoneInput);

    expect(parsedName).toEqual({ name: "张三" });
    expect(parsedPhone).toEqual({
      phone: "+8613800000000",
    });
    expect(
      salesIndividualDuplicateSearchSchema.parse({
        phone: "138 0000 0000",
      }),
    ).toEqual({ phone: "13800000000" });

    expect(
      salesIndividualDuplicateSearchSchema.parse({
        name: "ﬃ",
      }),
    ).toEqual({ name: "ffi" });
    expect(
      salesIndividualDuplicateSearchSchema.parse({
        name: "\u200B",
        phone: "13800000000",
      }),
    ).toEqual({ phone: "13800000000" });
  });

  it.each([
    { label: "null", input: null },
    { label: "undefined", input: undefined },
    { label: "空对象", input: {} },
    {
      label: "未知字段",
      input: { name: "张三", role: "SUPER_ADMIN" },
    },
    {
      label: "121 字符姓名",
      input: { name: "张".repeat(121) },
    },
    {
      label: "超长手机号",
      input: { phone: "1".repeat(31) },
    },
    {
      label: "非法手机号",
      input: { name: "张三", phone: "not-a-phone" },
    },
    {
      label: "10 位中国手机号",
      input: { name: "张三", phone: "1380000000" },
    },
    {
      label: "3-3-4 分组 10 位号码",
      input: { name: "张三", phone: "138 000 0000" },
    },
    {
      label: "+86 10 位中国手机号",
      input: { name: "张三", phone: "+86 138 000 0000" },
    },
    {
      label: "12 位中国手机号",
      input: { name: "张三", phone: "138000000000" },
    },
    {
      label: "无国际上下文的美国号码",
      input: { name: "张三", phone: "141555526710" },
    },
    {
      label: "无效 E.164",
      input: { name: "张三", phone: "+141555526710" },
    },
    {
      label: "ext 扩展号",
      input: { name: "张三", phone: "13800000000 ext123" },
    },
    {
      label: "转扩展号",
      input: { name: "张三", phone: "13800000000 转123" },
    },
    {
      label: "括号扩展号",
      input: { name: "张三", phone: "13800000000 (123)" },
    },
    {
      label: "空格扩展号",
      input: { name: "张三", phone: "13800000000 123" },
    },
    {
      label: "连字符扩展号",
      input: { name: "张三", phone: "13800000000-123" },
    },
    {
      label: "不可见姓名",
      input: { name: "\u200B\u2066" },
    },
    {
      label: "NFKC 扩张后超长姓名",
      input: { name: "ﬃ".repeat(60) },
    },
    {
      label: "NFKC 扩张后超长姓名和有效手机",
      input: {
        name: "ﬃ".repeat(60),
        phone: "13800000000",
      },
    },
  ])("个人查重 schema 拒绝 $label", ({ input }) => {
    expect(
      salesIndividualDuplicateSearchSchema.safeParse(input).success,
    ).toBe(false);
  });

  it("输入类型允许省略默认字段，解析类型包含补齐后的字段", () => {
    const searchInput: SalesCustomerSearchInput = {
      type: "ENTERPRISE",
    };
    const parsedSearch: SalesCustomerSearchParsed =
      salesCustomerSearchSchema.parse(searchInput);
    expect(parsedSearch.query).toBe("");

    const individual: IndividualCustomerCreateInput = individualInput;
    const parsedIndividual: IndividualCustomerCreateParsed =
      individualCustomerCreateSchema.parse(individual);
    expect(parsedIndividual.confirmPossibleDuplicate).toBe(false);
  });
});
