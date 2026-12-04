/**
 * 企业档案导入字段的纯归一化函数。
 *
 * 所有函数无副作用；无效输入返回 null（多值字段返回空数组），由导入层
 * 决定是否记录行级警告。金额只做字符串归一，不经过 Number 或浮点运算。
 */

import { parsePhoneNumberFromString } from "libphonenumber-js";

const EMPTY_PLACEHOLDERS = new Set(["-", "--", "---", "暂无", "无", "/"]);
const PURE_INVISIBLE = /^[\s\p{M}\u200C\u200D]+$/u;
const WHITESPACE = /\s+/g;

function normalizeUnicodeText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(/\p{Cf}/gu, (character) =>
      character === "\u200C" || character === "\u200D" ? character : "",
    )
    .replace(/\p{Cc}/gu, (character) => {
      if (character === "\n") return "\n";
      if (
        character === "\t" ||
        character === "\u000B" ||
        character === "\u000C"
      ) {
        return " ";
      }
      return "";
    });
}

export function cleanEnterpriseText(
  value: string | null | undefined,
): string | null {
  const cleaned = normalizeUnicodeText(value ?? "").trim();
  return cleaned &&
    !PURE_INVISIBLE.test(cleaned) &&
    !EMPTY_PLACEHOLDERS.has(cleaned)
    ? cleaned
    : null;
}

/**
 * 企业名称只做兼容性归一：保留中文、字母、数字及原名称中的合法标点，
 * 仅移除全部空白和不可见控制字符。
 */
export function normalizeEnterpriseName(
  value: string | null | undefined,
): string | null {
  const cleaned = cleanEnterpriseText(value);
  if (!cleaned) return null;

  const normalized = cleaned.replace(WHITESPACE, "");
  return normalized || null;
}

function isValidChinaNumber(
  digits: string,
  allowAreaCodeWithoutZero: boolean,
  allowBareLocal: boolean,
): boolean {
  if (/^1[3-9]\d{9}$/.test(digits)) return true;
  if (/^(?:400|800)\d{7}$/.test(digits)) return true;
  if (/^010\d{7,8}$/.test(digits)) return true;
  if (/^02\d\d{7,8}$/.test(digits)) return true;
  if (/^0[3-9]\d{2}\d{7,8}$/.test(digits)) return true;
  if (allowBareLocal && /^\d{7,8}$/.test(digits)) return true;
  return (
    allowAreaCodeWithoutZero &&
    (/^10\d{7,8}$/.test(digits) ||
      /^2\d\d{7,8}$/.test(digits) ||
      /^[3-9]\d{2}\d{7,8}$/.test(digits))
  );
}

function normalizeChinaDigits(
  digits: string,
  international: boolean,
): string {
  return international ? digits.replace(/^0+/, "") : digits;
}

function isCompleteGroupedChinaNumber(digits: string): boolean {
  return /^1[3-9]\d{9}$/.test(digits) || /^(?:400|800)\d{7}$/.test(digits);
}

function splitPhoneSegments(value: string): string[] {
  return value
    .replace(/[()]/g, " ")
    .split(/[\s\-－—–]+/)
    .filter(Boolean);
}

function chinaNationalSegments(
  value: string,
  compact: string,
): string[] | null {
  const groups = splitPhoneSegments(value);
  const prefix = compact.startsWith("+86") ? "+86" : "0086";
  if (!compact.startsWith(prefix)) return null;

  if (groups[0] === prefix) {
    groups.shift();
  } else if (groups[0]?.startsWith(prefix)) {
    groups[0] = groups[0].slice(prefix.length);
  }

  const nationalGroups = groups.filter(Boolean);
  return nationalGroups.every((group) => /^\d+$/.test(group))
    ? nationalGroups
    : null;
}

function stripChinaExtension(
  groups: string[],
  international: boolean,
): string[] {
  const fullDigits = normalizeChinaDigits(groups.join(""), international);

  // 手机号/服务号本身常以 3-4-4、3-3-4 等分段展示，不能把末段误当分机。
  if (isCompleteGroupedChinaNumber(fullDigits) || groups.length === 1) {
    return groups;
  }

  const extension = groups[groups.length - 1];
  if (!/^\d{1,6}$/.test(extension)) return groups;

  const baseGroups = groups.slice(0, -1);
  const baseDigits = normalizeChinaDigits(
    baseGroups.join(""),
    international,
  );
  return isValidChinaNumber(
    baseDigits,
    international,
    baseGroups.length === 1,
  )
    ? baseGroups
    : groups;
}

function normalizeChinaNumber(
  value: string,
  compact: string,
  international: boolean,
): string | null {
  const groups = international
    ? chinaNationalSegments(value, compact)
    : splitPhoneSegments(value);
  if (!groups || groups.length === 0) return null;
  if (!groups.every((group) => /^\d+$/.test(group))) return null;

  const mainDigits = normalizeChinaDigits(
    stripChinaExtension(groups, international).join(""),
    international,
  );
  return isValidChinaNumber(mainDigits, international, true)
    ? international
      ? `+86${mainDigits}`
      : mainDigits
    : null;
}

function normalizeInternationalPhone(value: string): string | null {
  const parsed = parsePhoneNumberFromString(value);
  if (parsed?.isValid()) return parsed.number;

  const hyphenExtension = value.match(/-\s*\d{1,6}\s*$/);
  if (!hyphenExtension || hyphenExtension.index === undefined) return null;

  const mainNumber = value.slice(0, hyphenExtension.index).trimEnd();
  const parsedMain = parsePhoneNumberFromString(mainNumber);
  return parsedMain?.isValid() ? parsedMain.number : null;
}

/**
 * 返回可检索的电话字符串：国内号码保留数字，国际号码保留前导 "+"。
 * 公共契约不携带分机；只有前段能形成合法中国主号时才剥离 1-6 位尾部分机，
 * 否则返回 null。原始显示值由导入解析层保留。
 */
export function normalizeEnterprisePhone(
  value: string | null | undefined,
): string | null {
  const cleaned = cleanEnterpriseText(value);
  if (!cleaned) return null;

  const compact = cleaned.replace(/[\s()\-－—–]/g, "");

  if (compact.startsWith("+86") || compact.startsWith("0086")) {
    return normalizeChinaNumber(cleaned, compact, true);
  }

  if (cleaned.startsWith("+")) {
    return normalizeInternationalPhone(cleaned);
  }

  if (!/^\+?\d+$/.test(compact)) return null;

  return normalizeChinaNumber(cleaned, compact, false);
}

/** 严格面向用户输入/拨号的安全电话归一化；拒绝控制字符。 */
export function normalizeDialablePhone(
  value: string | null | undefined,
): string | null {
  const text = value?.trim();
  if (!text || /\p{Cc}/u.test(text)) return null;
  return normalizeEnterprisePhone(text);
}

export function splitEnterpriseMultiValue(
  value: string | null | undefined,
): string[] {
  const values: string[] = [];
  const seen = new Set<string>();
  const normalized = normalizeUnicodeText(value ?? "");

  for (const part of normalized.split(/[,，;；、|｜\n]+/u)) {
    const cleaned = cleanEnterpriseText(part);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    values.push(cleaned);
  }

  return values;
}

/**
 * 仅接受 ISO 扩展格式 YYYY-MM-DD（全角字符先经 NFKC 归一）。
 * 返回值固定为 UTC 零点，避免服务器时区改变数据库 DATE 的日历日。
 */
export function parseEnterpriseDate(
  value: string | null | undefined,
): Date | null {
  const cleaned = cleanEnterpriseText(value);
  const match = cleaned?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1) return null;

  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);

  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

export type EnterpriseCurrency = "CNY" | "USD" | "OTHER";
export type CapitalUnit = "元" | "万";

export interface ParsedCapital {
  /** 导入源中的原始文本，便于审计和重新解析。 */
  raw: string;
  /** 未按“万”换算的十进制数字字符串，供 Prisma.Decimal 精确转换。 */
  amount: string;
  unit: CapitalUnit;
  currency: EnterpriseCurrency;
}

const CURRENCY_ALIASES = new Map<string, EnterpriseCurrency>([
  ["元", "CNY"],
  ["人民币", "CNY"],
  ["人民币元", "CNY"],
  ["RMB", "CNY"],
  ["CNY", "CNY"],
  ["美元", "USD"],
  ["USD", "USD"],
  ["欧元", "OTHER"],
  ["EUR", "OTHER"],
  ["港币", "OTHER"],
  ["港元", "OTHER"],
  ["HKD", "OTHER"],
  ["日元", "OTHER"],
  ["JPY", "OTHER"],
  ["英镑", "OTHER"],
  ["GBP", "OTHER"],
  ["加元", "OTHER"],
  ["CAD", "OTHER"],
  ["澳元", "OTHER"],
  ["AUD", "OTHER"],
  ["新加坡元", "OTHER"],
  ["SGD", "OTHER"],
  ["韩元", "OTHER"],
  ["KRW", "OTHER"],
  ["瑞士法郎", "OTHER"],
  ["CHF", "OTHER"],
]);

function parseCapitalSuffix(
  suffix: string,
): Pick<ParsedCapital, "unit" | "currency"> | null {
  let unit: CapitalUnit = "元";
  let currencyToken = suffix;

  if (currencyToken.startsWith("万")) {
    unit = "万";
    currencyToken = currencyToken.slice(1);
  }

  if (!currencyToken) return { unit, currency: "CNY" };

  if (currencyToken.startsWith("(") && currencyToken.endsWith(")")) {
    currencyToken = currencyToken.slice(1, -1);
  }

  const currency = CURRENCY_ALIASES.get(currencyToken.toUpperCase());
  return currency ? { unit, currency } : null;
}

function normalizeAmountString(numeric: string): string {
  const unsigned = numeric.startsWith("+") ? numeric.slice(1) : numeric;
  const compact = unsigned.replace(/,/g, "");
  const [integer, fraction] = compact.split(".");
  const normalizedInteger = integer.replace(/^0+(?=\d)/, "");
  return fraction === undefined ? normalizedInteger : `${normalizedInteger}.${fraction}`;
}

/**
 * 注册资本/实缴资本归一。支持 1000万(元)、500万(美元)、万元和普通元；
 * 无单位金额按人民币元处理。负数属于业务非法值，统一返回 null。
 */
export function parseCapital(
  value: string | null | undefined,
): ParsedCapital | null {
  if (typeof value !== "string") return null;

  const cleaned = cleanEnterpriseText(value);
  if (!cleaned) return null;

  const compact = cleaned.replace(/\s+/g, "");
  const match = compact.match(
    /^(\+?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(.*)$/,
  );
  if (!match) return null;

  const suffix = parseCapitalSuffix(match[2]);
  if (!suffix) return null;

  return {
    raw: value,
    amount: normalizeAmountString(match[1]),
    ...suffix,
  };
}
