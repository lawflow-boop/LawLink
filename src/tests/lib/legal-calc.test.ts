import { describe, it, expect } from "vitest";
import { addDays, calcCourtFee, calcLateInterest, daysBetween, numberToChinese } from "@/lib/legal-calc";

describe("calcCourtFee — 财产案件分段累进", () => {
  it("≤1万：固定50元", () => {
    expect(calcCourtFee({ caseType: "PROPERTY", amount: 5000 }).fee).toBe(50);
  });

  it("10万：×2.5%-200 = 2300", () => {
    expect(calcCourtFee({ caseType: "PROPERTY", amount: 100_000 }).fee).toBe(2300);
  });

  it("100万：×1%+3800 = 13800", () => {
    expect(calcCourtFee({ caseType: "PROPERTY", amount: 1_000_000 }).fee).toBe(13800);
  });

  it("简易程序减半", () => {
    const r = calcCourtFee({ caseType: "PROPERTY", amount: 100_000 });
    expect(r.feeSimplified).toBe(1150);
  });
});

describe("calcCourtFee — 其他案件类型", () => {
  it("劳动争议固定10元", () => {
    const r = calcCourtFee({ caseType: "LABOR" });
    expect(r.fee).toBe(10);
    expect(r.feeSimplified).toBe(5);
  });
});

describe("calcLateInterest", () => {
  it("逾期30天计算", () => {
    const r = calcLateInterest({
      principal: 100_000,
      dueDate: new Date("2025-01-01"),
      paidDate: new Date("2025-01-31"),
    });
    expect(r.daysLate).toBe(30);
    expect(r.interest).toBe(525);
    expect(r.dailyRate).toBe(0.000175);
    expect(r.totalToPay).toBe(100_000 + r.interest);
  });

  it("未逾期：0天、0利息", () => {
    const r = calcLateInterest({
      principal: 100_000,
      dueDate: new Date("2025-01-31"),
      paidDate: new Date("2025-01-01"),
    });
    expect(r.daysLate).toBe(0);
    expect(r.interest).toBe(0);
  });
});

describe("daysBetween", () => {
  it("基本天数差", () => {
    expect(daysBetween(new Date("2025-01-01"), new Date("2025-01-11"))).toBe(10);
  });

  it("排除周末", () => {
    // 2025-01-06 (Mon) → 2025-01-10 (Fri) = 4 工作日
    expect(daysBetween(new Date(2025, 0, 6, 12), new Date(2025, 0, 10, 12), true)).toBe(4);
  });
});

describe("numberToChinese", () => {
  it("整数", () => {
    expect(numberToChinese(10000)).toBe("壹万元整");
  });

  it("带角分", () => {
    const result = numberToChinese(123.45);
    expect(result).toContain("壹佰贰拾叁元");
    expect(result).toContain("肆角伍分");
  });

  it("零元", () => {
    expect(numberToChinese(0)).toBe("零元整");
  });
});

describe("民事一审受理费", () => {
  it.each([
    [10_000, 50], [10_020, 50.50], [100_000, 2300], [200_000, 4300],
    [500_000, 8800], [1_000_000, 13800], [2_000_000, 22800],
    [5_000_000, 46800], [10_000_000, 81800], [20_000_000, 141800],
    [21_000_000, 146800]
  ])("财产标的 %s 元，各档衔接且全额减半均保留分位", (amount, fee) => {
    expect(calcCourtFee({ caseType: "PROPERTY", amount })).toMatchObject({
      fee, feeMax: fee, feeSimplified: fee / 2, feeSimplifiedMax: fee / 2
    });
  });

  it("先减半后舍入，不用全额的舍入结果再减半", () => {
    expect(calcCourtFee({ caseType: "PROPERTY", amount: 10000.20 }))
      .toMatchObject({ fee: 50.01, feeSimplified: 25 });
  });

  it.each([
    ["DIVORCE", 200000, 50, 300], ["DIVORCE", 300000, 550, 800],
    ["PERSONALITY", 50000, 100, 500], ["PERSONALITY", 100000, 600, 1000],
    ["PERSONALITY", 110000, 650, 1050], ["IP", 0, 500, 1000],
    ["IP", 100000, 2300, 2300], ["OTHER", 0, 50, 100]
  ] as const)("收费幅度 %s / %s", (caseType, amount, fee, feeMax) => {
    expect(calcCourtFee({ caseType, amount })).toMatchObject({
      fee, feeMax, feeSimplified: fee / 2, feeSimplifiedMax: feeMax / 2
    });
  });

  it.each([-1, 0, NaN, Infinity, 0.001, 1e12])("拒绝无效财产金额 %s", amount => {
    expect(() => calcCourtFee({ caseType: "PROPERTY", amount })).toThrow();
  });
});

it("百万元全年计息及跨上海零点的兼容入口", () => {
  const principal = 1_000_000;
  const dueDate = new Date("2025-12-31T15:59:59Z");
  expect(calcLateInterest({ principal, dueDate, paidDate: new Date("2026-12-31T00:00:00Z") }))
    .toMatchObject({ daysLate: 365, interest: 63875, totalToPay: 1063875 });
  expect(calcLateInterest({ principal, dueDate, paidDate: new Date("2025-12-31T16:00:00Z") }))
    .toMatchObject({ daysLate: 1, interest: 175 });
  const legacy = { principal, dueDate, paidDate: dueDate, extraPercent: 5 };
  expect(() => calcLateInterest(legacy)).toThrow("利率覆盖");
});

it("大写跨组补零，保留角分与大额精度", () => {
  expect(numberToChinese(10001)).toBe("壹万零壹元整");
  expect(numberToChinese(100010001.05)).toBe("壹亿零壹万零壹元零伍分");
  expect(numberToChinese("100000000000001.01")).toBe("壹佰万亿零壹元零壹分");
  expect(numberToChinese(1.005)).toBe("壹元零壹分");
});

it("按日历日计算，排周末时逆向取相反数，拒绝无效输入", () => {
  const fri = new Date(2026, 2, 6, 12);
  const sun = addDays(fri, 2);
  const mon = addDays(sun, 1);
  expect(daysBetween(fri, mon)).toBe(3);
  expect(daysBetween(fri, sun, true)).toBe(0);
  expect(daysBetween(sun, mon, true)).toBe(1);
  expect(daysBetween(mon, sun, true)).toBe(-1);
  expect(daysBetween(fri, addDays(fri, 14), true)).toBe(10);
  expect(() => daysBetween(fri, new Date(NaN), true)).toThrow();
  expect(() => addDays(fri, 1.5)).toThrow();
  expect(() => addDays(fri, 1e9)).toThrow();
});
