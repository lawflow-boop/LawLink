import { describe, expect, it } from "vitest";
import {
  planLegacyClientLead,
  resolveLegacyOwner,
  sourceFromLegacyValue,
} from "@/lib/crm/backfill";

describe("CRM 历史回填", () => {
  it("相同自由文本生成相同标准来源", () => {
    expect(sourceFromLegacyValue(" 老客户介绍 ")).toEqual(
      sourceFromLegacyValue("老客户介绍"),
    );
  });

  it("空来源不生成字典项", () => {
    expect(sourceFromLegacyValue("  ")).toBeNull();
  });

  it("最近未结收案的主办优先于案件主办", () => {
    expect(
      resolveLegacyOwner({
        intakeOwnerId: "intake-owner",
        matterOwnerId: "matter-owner",
      }),
    ).toBe("intake-owner");
  });

  it("没有历史负责人时进入公海", () => {
    expect(
      resolveLegacyOwner({ intakeOwnerId: null, matterOwnerId: null }),
    ).toBeNull();
  });

  it("已有开放销售机会或活动收案时跳过", () => {
    expect(
      planLegacyClientLead({
        deletedAt: null,
        cooperationStatus: "POTENTIAL",
        hasOpenSalesLead: false,
        hasActiveIntake: true,
      }).shouldCreate,
    ).toBe(false);
    expect(
      planLegacyClientLead({
        deletedAt: null,
        cooperationStatus: "NEGOTIATING",
        hasOpenSalesLead: true,
        hasActiveIntake: false,
      }).shouldCreate,
    ).toBe(false);
  });
});
