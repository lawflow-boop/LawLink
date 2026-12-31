import { LATE_INTEREST_RULE, calculateLateInterest, calculationDayNumber, calculationDayKey } from "@/lib/calculations/late-interest";
import { shDayKey } from "@/lib/ui/sh-time";

/** 民事一审案件受理费估算。《诉讼费用交纳办法》第十三、十六条。 */
export type CourtFeeCaseType = "PROPERTY" | "DIVORCE" | "PERSONALITY" | "LABOR" | "IP" | "OTHER";

// 上限（元）、本档千分率、速算调整额（元）。第一万元固定收 50 元。
const propertyTiers = [
  [100_000, 25, -200],
  [200_000, 20, 300],
  [500_000, 15, 1_300],
  [1_000_000, 10, 3_800],
  [2_000_000, 9, 4_800],
  [5_000_000, 8, 6_800],
  [10_000_000, 7, 11_800],
  [20_000_000, 6, 21_800],
  [Infinity, 5, 41_800]
] as const;

export interface CourtFeeResult {
  caseType: CourtFeeCaseType;
  amount: number;
  /** 幅度收费时，fee 和 feeMax 分别为下限和上限。 */
  fee: number;
  feeMax: number;
  feeSimplified: number;
  feeSimplifiedMax: number;
  note: string;
}

export function calcCourtFee(input: { caseType: CourtFeeCaseType; amount?: number }): CourtFeeResult {
  const { caseType, amount = 0 } = input;
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount < 0 || amount >= 1e12 || cents / 100 !== amount) {
    throw new Error("金额须为非负数，最多十二位整数、两位小数");
  }
  // 千分之一分为单位。十二位整数的输入在各档内均不超过安全整数范围。
  const unit = 100_000;
  function result(min: number, max: number, note: string, extra = 0): CourtFeeResult {
    const round = (base: number, divisor: number) =>
      Math.round((base * unit + extra) / divisor) / 100;
    return { caseType, amount, note, fee: round(min, 1000), feeMax: round(max, 1000),
      feeSimplified: round(min, 2000), feeSimplifiedMax: round(max, 2000) };
  }
  switch (caseType) {
    case "IP":
    case "PROPERTY": {
      if (caseType === "IP" && !amount) return result(500, 1000, "知识产权民事案件无争议金额或价额，每件 500 至 1,000 元。");
      if (!amount) throw new Error("财产案件的诉讼请求金额须大于零");
      const note = caseType === "IP" ? "知识产权民事案件有争议金额或价额，按财产案件标准分段累计。" : "按诉讼请求金额或价额分段累计。";
      if (amount <= 10_000) return result(50, 50, note);
      const [, rate, adjustment] = propertyTiers.find(([limit]) => amount <= limit)!;
      return result(adjustment, adjustment, note, cents * rate);
    }
    case "DIVORCE":
      return result(50, 300, "每件 50 至 300 元，分割财产总额超过 20 万元的部分加收 0.5%。",
        Math.max(0, cents - 20_000_000) * 5);
    case "PERSONALITY":
      return result(100, 500, "每件 100 至 500 元，赔偿金额超过 5 万至 10 万元的部分加收 1%，超过 10 万元的部分加收 0.5%。",
        Math.max(0, Math.min(cents, 10_000_000) - 5_000_000) * 10 + Math.max(0, cents - 10_000_000) * 5);
    case "LABOR":
      return result(10, 10, "劳动争议案件每件 10 元。");
    case "OTHER":
      return result(50, 100, "其他非财产案件每件 50 至 100 元，不包括离婚和人格权案件。");
    default:
      throw new Error("请选择支持的案件类型");
  }
}

export interface LateInterestResult {
  principal: number;
  daysLate: number;
  dailyRate: number;
  interest: number;
  /** 此兼容入口只合计所填基数和加倍部分，不含另行核定的一般债务利息。 */
  totalToPay: number;
}

/**
 * 简单日期差入口：dueDate 为不计息的边界日，paidDate 计入。
 * 日期按真实时刻的上海日历日解释。须人工确认首个计息日时，请使用
 * calculateLateInterest({ startDate, endDate, ... })，两端均明确计入。
 * 旧的 LPR + 5% 算法已删除，不再接受利率覆盖。
 */
export function calcLateInterest(input: {
  principal: number;
  dueDate: Date;
  paidDate: Date;
}): LateInterestResult {
  if ("lprPercent" in input || "extraPercent" in input) throw new Error("加倍部分不接受利率覆盖");
  if (!Number.isFinite(input.principal) || input.principal < 0 || input.principal > 999_999_999_999.99 || Math.round(input.principal * 100) / 100 !== input.principal) {
    throw new Error("计息基数须为非负金额，最多两位小数");
  }
  if (!Number.isFinite(input.dueDate.getTime()) || !Number.isFinite(input.paidDate.getTime())) throw new Error("请输入有效日期");
  const due = calculationDayNumber(shDayKey(input.dueDate));
  const paid = calculationDayNumber(shDayKey(input.paidDate));
  const daysLate = Math.max(0, paid - due);
  const dailyRate = Number(LATE_INTEREST_RULE.dailyRate);
  if (!daysLate) return { principal: input.principal, daysLate: 0, dailyRate, interest: 0, totalToPay: input.principal };
  const result = calculateLateInterest({
    principal: input.principal.toFixed(2),
    startDate: calculationDayKey(due + 1),
    endDate: calculationDayKey(paid)
  });
  const interest = Number(result.doubledInterest);
  return { principal: input.principal, daysLate, dailyRate, interest,
    totalToPay: (Math.round(input.principal * 100) + Math.round(interest * 100)) / 100 };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 3. 天数计算
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export function daysBetween(a: Date, b: Date, excludeWeekend = false): number {
  if (![a, b].every(d => Number.isFinite(d.getTime()))) throw new Error("日期无效");
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  const delta = day(b) - day(a);
  if (!excludeWeekend || !delta) return delta;
  // 以较早日为界，算后不算前。反向仅改符号，避免跨周末时不对称。
  const first = delta > 0 ? a : b;
  const span = Math.abs(delta);
  let count = Math.floor(span / 7) * 5;
  for (let i = 1; i <= span % 7; i++) {
    const weekday = (first.getDay() + i) % 7;
    if (weekday !== 0 && weekday !== 6) count++;
  }
  return count ? Math.sign(delta) * count : 0;
}

export function addDays(base: Date, days: number): Date {
  if (!Number.isSafeInteger(days)) throw new Error("加减天数须为整数");
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  if (!Number.isFinite(d.getTime()) || d.getFullYear() < 1000 || d.getFullYear() > 9999) {
    throw new Error("目标日期超出支持范围");
  }
  return d;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 4. 大写金额（取自旧系统 numToCn，整理后）
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const CN_DIGIT = "零壹贰叁肆伍陆柒捌玖";
const CN_UNIT_LO = ["仟", "佰", "拾", ""];
const CN_UNIT_HI = ["", "万", "亿", "万亿"];

function chineseGroup4(s: string): string {
  const padded = s.padStart(4, "0");
  let r = "";
  let needZero = false;
  for (let i = 0; i < 4; i++) {
    const d = +padded[i];
    if (d === 0) {
      if (r) needZero = true;
    } else {
      if (needZero) {
        r += "零";
        needZero = false;
      }
      r += CN_DIGIT[d] + CN_UNIT_LO[i];
    }
  }
  return r;
}

export function numberToChinese(n: number | string): string {
  if (typeof n === "number" && Math.abs(n) < 0.005) return "零元整";
  const value = String(n);
  if (!/^-?\d{1,16}(?:\.\d+)?$/.test(value)) throw new Error("金额超出大写转换范围");
  const neg = value.startsWith("-");
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  const rounded = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0").slice(0, 2))
    + BigInt(Number(fraction[2] ?? 0) >= 5 ? 1 : 0);
  if (rounded === BigInt(0)) return "零元整";
  const intStr = String(rounded / BigInt(100));
  if (intStr.length > 16) throw new Error("金额超出大写转换范围");
  const decStr = String(rounded % BigInt(100)).padStart(2, "0");

  // 整数部分：按 4 位分段
  const segs: string[] = [];
  let t = intStr;
  while (t.length > 0) {
    segs.unshift(t.slice(-4));
    t = t.slice(0, -4);
  }

  let r = "";
  let lastHadValue = false;
  for (let i = 0; i < segs.length; i++) {
    const s = chineseGroup4(segs[i]);
    const ui = segs.length - 1 - i;
    if (s) {
      if (r && (!lastHadValue || Number(segs[i]) < 1000)) r += "零";
      r += s + CN_UNIT_HI[ui];
      lastHadValue = true;
    } else {
      if (r) lastHadValue = false;
    }
  }
  if (!r) r = "零";
  r += "元";

  const j = +decStr[0];
  const f = +decStr[1];
  if (j === 0 && f === 0) {
    r += "整";
  } else {
    if (j > 0) r += CN_DIGIT[j] + "角";
    else if (f > 0) r += "零";
    if (f > 0) r += CN_DIGIT[f] + "分";
  }
  return (neg ? "负" : "") + r;
}
