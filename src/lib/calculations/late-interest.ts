import { z } from "zod";

export const LATE_INTEREST_RULE = {
  version: "CN-SPC-2014-8:v1",
  title: "法释〔2014〕8号",
  url: "https://www.court.gov.cn/fabu/xiangqing/6628.html",
  effectiveDate: "2014-08-01",
  dailyRate: "0.000175",
  dayConvention: "首末计息日均计入。新基数自所填日期生效。不计息期间含首尾两天。",
  rounding: "分段明细保留八位小数，合计后统一四舍五入至分。",
} as const;

const DAY = 86_400_000;
// 日万分之一点七五 = 7 / 40000。基数按分存储，最后统一舍入。
const RATE_NUMERATOR = BigInt(7);
const RATE_DENOMINATOR = BigInt(40_000);

/** 纯日历日，不经过运行机器时区或夏令时。 */
export function calculationDayNumber(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("日期须为 YYYY-MM-DD");
  const [y, m, d] = value.split("-").map(Number);
  const time = Date.UTC(y, m - 1, d);
  const parsed = new Date(time);
  if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() !== m - 1 || parsed.getUTCDate() !== d) {
    throw new Error("日期不存在");
  }
  return time / DAY;
}

export function calculationDayKey(day: number): string {
  return new Date(day * DAY).toISOString().slice(0, 10);
}

const dateSchema = z.string().refine((v) => {
  try { calculationDayNumber(v); return true; } catch { return false; }
}, "请输入有效日期（YYYY-MM-DD）");
const moneySchema = z.string().trim().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, "金额须为非负数，最多十二位整数、两位小数");

export const lateInterestInputSchema = z.object({
  principal: moneySchema,
  startDate: dateSchema,
  endDate: dateSchema,
  baseChanges: z.array(z.object({
    effectiveDate: dateSchema,
    remainingPrincipal: moneySchema,
    reason: z.string().trim().min(1, "请填写基数变更依据").max(1000),
  }).strict()).max(100).default([]),
  exclusions: z.array(z.object({
    startDate: dateSchema,
    endDate: dateSchema,
    reason: z.string().trim().min(1, "请填写不计息期间依据").max(1000),
  }).strict()).max(100).default([]),
  ordinaryInterest: z.object({
    amount: moneySchema,
    basis: z.string().trim().min(1, "请填写一般债务利息的文书依据及计算口径").max(3000),
  }).strict().nullable().default(null),
}).strict().superRefine((v, ctx) => {
  if (v.startDate < LATE_INTEREST_RULE.effectiveDate) {
    ctx.addIssue({ code: "custom", path: ["startDate"], message: "2014-08-01 前的期间适用旧规则，请另行计算" });
  }
  if (v.endDate < v.startDate) ctx.addIssue({ code: "custom", path: ["endDate"], message: "最后计息日不得早于首个计息日" });
  const used = new Set<string>();
  v.baseChanges.forEach((row, i) => {
    if (row.effectiveDate < v.startDate || row.effectiveDate > v.endDate || used.has(row.effectiveDate)) {
      ctx.addIssue({ code: "custom", path: ["baseChanges", i, "effectiveDate"], message: "变更日期须在计息期间内且不能重复" });
    }
    used.add(row.effectiveDate);
  });
  v.exclusions.forEach((row, i) => {
    if (row.startDate < v.startDate || row.endDate > v.endDate || row.endDate < row.startDate) {
      ctx.addIssue({ code: "custom", path: ["exclusions", i], message: "不计息期间须在计息期间内，且起止顺序正确" });
    }
  });
});

export type LateInterestInput = z.infer<typeof lateInterestInputSchema>;
export type LateInterestInputDraft = z.input<typeof lateInterestInputSchema>;
export interface LateInterestSegment {
  startDate: string;
  endDate: string;
  calendarDays: number;
  interestDays: number;
  principal: string;
  excluded: boolean;
  reasons: string[];
  /** 精确值（元）在最多八位小数内可以有限表示，未分段舍入。 */
  interestExact: string;
}
export interface LateInterestCalculation {
  rule: typeof LATE_INTEREST_RULE;
  input: LateInterestInput;
  calendarDays: number;
  excludedDays: number;
  interestDays: number;
  segments: LateInterestSegment[];
  doubledInterest: string;
  ordinaryInterest: string | null;
  totalInterest: string | null;
  remainingPrincipal: string;
  remainingPrincipalAndInterest: string | null;
}

function cents(value: string): bigint {
  const [yuan, fen = ""] = value.split(".");
  return BigInt(yuan) * BigInt(100) + BigInt(fen.padEnd(2, "0"));
}
function money(value: bigint): string {
  return `${value / BigInt(100)}.${String(value % BigInt(100)).padStart(2, "0")}`;
}
function exactYuan(numerator: bigint): string {
  // numerator / 40,000 是分；换算为元，乘 25 得到 1e8 单位的整数。
  const scaled = numerator * BigInt(25);
  return `${scaled / BigInt(100_000_000)}.${String(scaled % BigInt(100_000_000)).padStart(8, "0")}`;
}

export function calculateLateInterest(raw: LateInterestInputDraft): LateInterestCalculation {
  const input = lateInterestInputSchema.parse(raw);
  const start = calculationDayNumber(input.startDate);
  const afterEnd = calculationDayNumber(input.endDate) + 1;
  const changes = input.baseChanges.map((r) => ({ ...r, day: calculationDayNumber(r.effectiveDate) }))
    .sort((a, b) => a.day - b.day);
  const excluded = input.exclusions.map((r) => ({ ...r, first: calculationDayNumber(r.startDate), after: calculationDayNumber(r.endDate) + 1 }));
  const boundaries = [...new Set([start, afterEnd, ...changes.map((r) => r.day), ...excluded.flatMap((r) => [r.first, r.after])])].sort((a, b) => a - b);
  const segments: LateInterestSegment[] = [];
  let totalNumerator = BigInt(0);
  let excludedDays = 0;
  for (let i = 0; i < boundaries.length - 1; i++) {
    const first = boundaries[i];
    const after = boundaries[i + 1];
    const change = changes.filter((r) => r.day <= first).at(-1);
    const base = cents(change?.remainingPrincipal ?? input.principal);
    const exclusions = excluded.filter((r) => r.first <= first && r.after >= after);
    const days = after - first;
    const interestDays = exclusions.length ? 0 : days;
    excludedDays += exclusions.length ? days : 0;
    const numerator = base * RATE_NUMERATOR * BigInt(interestDays);
    totalNumerator += numerator;
    segments.push({ startDate: calculationDayKey(first), endDate: calculationDayKey(after - 1), calendarDays: days, interestDays,
      principal: money(base), excluded: exclusions.length > 0,
      reasons: [...(change ? [change.reason] : []), ...exclusions.map((r) => r.reason)], interestExact: exactYuan(numerator) });
  }
  const doubled = (totalNumerator + RATE_DENOMINATOR / BigInt(2)) / RATE_DENOMINATOR;
  const ordinary = input.ordinaryInterest ? cents(input.ordinaryInterest.amount) : null;
  const remaining = cents(changes.at(-1)?.remainingPrincipal ?? input.principal);
  return { rule: LATE_INTEREST_RULE, input, calendarDays: afterEnd - start, excludedDays,
    interestDays: afterEnd - start - excludedDays, segments, doubledInterest: money(doubled),
    ordinaryInterest: ordinary === null ? null : money(ordinary), totalInterest: ordinary === null ? null : money(doubled + ordinary),
    remainingPrincipal: money(remaining), remainingPrincipalAndInterest: ordinary === null ? null : money(remaining + doubled + ordinary) };
}
