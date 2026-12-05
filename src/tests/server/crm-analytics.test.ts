// @vitest-environment node
import { describe, expect, it } from "vitest";
import { rate } from "@/server/crm/analytics";

describe("CRM 指标", () => {
  it("分母为零返回 null", () => {
    expect(rate(0, 0)).toBeNull();
  });

  it("按百分比保留一位小数", () => {
    expect(rate(1, 3)).toBe(33.3);
  });
});
