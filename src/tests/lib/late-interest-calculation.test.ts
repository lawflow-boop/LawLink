// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calculateLateInterest, lateInterestInputSchema, type LateInterestInputDraft } from "@/lib/calculations/late-interest";

const base: LateInterestInputDraft = { principal: "100000", startDate: "2026-01-01", endDate: "2026-04-10" };

describe("法释〔2014〕8号计算底稿", () => {
  it("十万元、含首末日100天，加倍部分精确为1750元，一般利息未核定时不虚构总额", () => {
    const result = calculateLateInterest(base);
    expect(result.calendarDays).toBe(100);
    expect(result.doubledInterest).toBe("1750.00");
    expect(result.ordinaryInterest).toBeNull();
    expect(result.remainingPrincipalAndInterest).toBeNull();
    expect(result.rule.dailyRate).toBe("0.000175");
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it("分次履行与重叠排除期间相交切段，同一天不会重复计息或扣除", () => {
    const result = calculateLateInterest({ ...base, endDate: "2026-01-10", baseChanges: [
      { effectiveDate: "2026-01-06", remainingPrincipal: "50000", reason: "付款五万元，确认六日起采用新基数" },
    ], exclusions: [
      { startDate: "2026-01-03", endDate: "2026-01-05", reason: "中止执行文书一" },
      { startDate: "2026-01-05", endDate: "2026-01-07", reason: "中止执行文书二" },
    ], ordinaryInterest: { amount: "123.45", basis: "按生效判决另附利息表核定" } });
    expect(result.excludedDays).toBe(5);
    expect(result.interestDays).toBe(5);
    expect(result.doubledInterest).toBe("61.25"); // 100000×2×.000175 + 50000×3×.000175
    expect(result.totalInterest).toBe("184.70");
    expect(result.remainingPrincipalAndInterest).toBe("50184.70");
    expect(result.segments.reduce((sum, row) => sum + row.calendarDays, 0)).toBe(10);
  });

  it("仅合计时舍入，不因多切一段而损失分位", () => {
    const result = calculateLateInterest({ principal: "1", startDate: "2026-01-01", endDate: "2026-01-29",
      baseChanges: [{ effectiveDate: "2026-01-15", remainingPrincipal: "1", reason: "同额基数核对" }] });
    expect(result.segments.map(r => r.interestExact)).toEqual(["0.00245000", "0.00262500"]);
    expect(result.doubledInterest).toBe("0.01");
  });

  it("闰日按日历日计数，不受夏令时和时区影响", () => {
    expect(calculateLateInterest({ ...base, startDate: "2024-02-28", endDate: "2024-03-01" }).interestDays).toBe(3);
    expect(calculateLateInterest({ ...base, startDate: "2026-03-08", endDate: "2026-03-09" }).interestDays).toBe(2);
    expect(calculateLateInterest({ ...base, endDate: "2026-01-01" }).doubledInterest).toBe("17.50");
  });

  it("大额及分角金额保持精度，零基数区间仍保留明细", () => {
    expect(calculateLateInterest({ ...base, principal: "999999999999.99", endDate: "2026-01-01" }).doubledInterest).toBe("175000000.00");
    const result = calculateLateInterest({ ...base, endDate: "2026-01-03", baseChanges: [{ effectiveDate: "2026-01-02", remainingPrincipal: "0", reason: "基数清偿完毕" }] });
    expect(result.doubledInterest).toBe("17.50");
    expect(result.remainingPrincipal).toBe("0.00");
    expect(result.segments[1].principal).toBe("0.00");
  });

  it.each([
    { principal: "-1" }, { principal: "NaN" }, { principal: "1.001" }, { principal: "1000000000000" },
    { startDate: "2014-07-31" }, { endDate: "2026-02-30" }, { endDate: "2025-12-31" },
    { ordinaryInterest: { amount: "0", basis: "" } },
    { baseChanges: [{ effectiveDate: "2026-01-05", remainingPrincipal: "500", reason: "" }] },
    { baseChanges: [{ effectiveDate: "2026-01-05", remainingPrincipal: "500", reason: "一" }, { effectiveDate: "2026-01-05", remainingPrincipal: "400", reason: "二" }] },
    { exclusions: [{ startDate: "2025-12-30", endDate: "2026-01-01", reason: "超范围" }] },
    { lprPercent: 3.45 },
  ])("拒绝不完整或不适用输入 %j", override => {
    expect(lateInterestInputSchema.safeParse({ ...base, ...override }).success).toBe(false);
  });
});
