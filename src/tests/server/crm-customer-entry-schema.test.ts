import { describe, expect, it } from "vitest";
import {
  enterpriseCustomerCreateSchema,
  individualCustomerCreateSchema,
  salesCustomerSearchSchema,
} from "@/server/crm/customer-entry/schemas";

const lead = {
  title: "法律咨询",
  intentLevel: "A",
};

describe("销售快捷建档输入", () => {
  it("企业输入只信任 enterpriseArchiveId，不接受客户端企业字段", () => {
    const parsed = enterpriseCustomerCreateSchema.parse({
      kind: "ENTERPRISE",
      enterpriseArchiveId: "cmcrmcustomer000000000001",
      contactName: "王经理",
      contactPhone: "13800000000",
      operationId: "11111111-1111-4111-8111-111111111111",
      lead,
    });
    expect(parsed.enterpriseArchiveId).toBe(
      "cmcrmcustomer000000000001",
    );
    expect(parsed).not.toHaveProperty("name");
  });

  it("个人输入必须有姓名和手机号", () => {
    expect(
      individualCustomerCreateSchema.safeParse({
        kind: "INDIVIDUAL",
        name: "张三",
        phone: "13800000000",
        operationId: "22222222-2222-4222-8222-222222222222",
        lead,
      }).success,
    ).toBe(true);
    expect(
      individualCustomerCreateSchema.safeParse({
        kind: "INDIVIDUAL",
        name: "",
        phone: "",
        operationId: "22222222-2222-4222-8222-222222222222",
        lead,
      }).success,
    ).toBe(false);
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
});
