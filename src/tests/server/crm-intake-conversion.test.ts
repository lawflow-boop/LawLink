// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ActionError } from "@/lib/action-error";
import {
  assertCanCreateIntakeFromSalesLead,
  assertCanHandOffSalesLead,
  assertSalesLeadReadyForIntake,
} from "@/server/crm/conversion";

describe("销售机会转收案", () => {
  it("只有已移交律师的销售机会可创建收案", () => {
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "HANDED_TO_LAWYER",
        closedAt: null,
        intakeId: null,
      }),
    ).not.toThrow();
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "CONTACTED",
        closedAt: null,
        intakeId: null,
      }),
    ).toThrow(ActionError);
  });

  it("已有关联收案时不可重复创建", () => {
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "HANDED_TO_LAWYER",
        closedAt: null,
        intakeId: "intake1",
      }),
    ).toThrow("该销售机会已创建收案");
  });

  it("客户顾问不能把销售机会转为收案", () => {
    expect(() =>
      assertCanCreateIntakeFromSalesLead({ role: "CLIENT_ADVISOR" }),
    ).toThrow("仅律师或业务管理员");
  });

  it("律师和获业务管理权的岗位可以发起收案", () => {
    expect(() =>
      assertCanCreateIntakeFromSalesLead({ role: "LAWYER" }),
    ).not.toThrow();
    expect(() =>
      assertCanCreateIntakeFromSalesLead({
        role: "ASSISTANT",
        managerAuthorized: true,
      }),
    ).not.toThrow();
  });

  it("已联系客户可移交律师，已关闭或已转案机会不可重复移交", () => {
    expect(() =>
      assertCanHandOffSalesLead({ stage: "CONTACTED", closedAt: null }),
    ).not.toThrow();
    expect(() =>
      assertCanHandOffSalesLead({
        stage: "CONVERTED",
        closedAt: new Date(),
      }),
    ).toThrow("销售机会已关闭");
  });
});
