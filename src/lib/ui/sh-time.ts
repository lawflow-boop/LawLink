/**
 * 上海时区的日期 / 时刻展示工具。
 *
 * 客户端组件会先在服务端渲染再在浏览器水合：若直接用 getHours()/getDate() 等本地时区方法，
 * 服务器（常为 UTC 或其他时区）与浏览器所在时区不同就会得到不同文本，导致水合失败、时间显示错位。
 * 业务时间一律按 Asia/Shanghai 解释，与 AGENTS「日期统一上海时区」约定一致。
 *
 * 「日历日」用本地正午的 Date 表示（new Date(y, m-1, d, 12)），只读取其年月日字段，
 * 这样在 UTC±12 以内的任意运行时区里做加减天数与取月份都不会跨日。
 */
export const SH_TZ = "Asia/Shanghai";

const partsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: SH_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  weekday: "short"
});

const WEEK_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const SHANGHAI_DATETIME_LOCAL =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** 星期中文（0=周日）：与 shParts().w 配套 */
export const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"] as const;

export type ShParts = { y: number; m: number; d: number; hh: number; mm: number; w: number };

/** 某一时刻在上海时区的年、月（1-12）、日、时、分、星期（0=周日） */
export function shParts(value: Date | string | number): ShParts {
  const map: Record<string, string> = {};
  for (const p of partsFmt.formatToParts(new Date(value))) map[p.type] = p.value;
  return { y: Number(map.year), m: Number(map.month), d: Number(map.day), hh: Number(map.hour) % 24, mm: Number(map.minute), w: WEEK_INDEX[map.weekday] ?? 0 };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 上海日历日键 YYYY-MM-DD */
export function shDayKey(value: Date | string | number): string {
  const p = shParts(value);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** 上海时刻 HH:mm */
export function shTime(value: Date | string | number): string {
  const p = shParts(value);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

/** 上海 MM-DD */
export function shMonthDay(value: Date | string | number): string {
  const p = shParts(value);
  return `${pad(p.m)}-${pad(p.d)}`;
}

/** 上海 MM-DD HH:mm */
export function shMonthDayTime(value: Date | string | number): string {
  return `${shMonthDay(value)} ${shTime(value)}`;
}

/** 由日历日键得到本地正午 Date（仅用于日历计算） */
export function civilFromKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

/** 上海「今天」的日历日（本地正午 Date） */
export function shTodayCivil(): Date {
  return civilFromKey(shDayKey(new Date()));
}

/** 本地正午日历日 → 键 */
export function civilKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 某时刻相对上海今天相差的日历天数（今天 0，明天 1，昨天 -1） */
export function shDaysFromToday(value: Date | string | number): number {
  return Math.round((civilFromKey(shDayKey(value)).getTime() - shTodayCivil().getTime()) / 86_400_000);
}

/**
 * 将 HTML datetime-local 的上海墙上时间严格解析为真实时刻。
 * 不依赖运行时区，无效日历日或时间返回 null。
 */
export function parseShanghaiDateTimeLocal(
  value: string,
): Date | null {
  const match = value.trim().match(SHANGHAI_DATETIME_LOCAL);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? "0");
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, 0);
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }

  return new Date(
    `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${pad(second)}+08:00`,
  );
}
