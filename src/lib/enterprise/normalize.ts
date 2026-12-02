/**
 * 企业档案导入字段的纯归一化函数。
 *
 * 所有函数无副作用；无效输入返回 null（多值字段返回空数组），由导入层
 * 决定是否记录行级警告。金额只做字符串归一，不经过 Number 或浮点运算。
 */

const EMPTY_PLACEHOLDERS = new Set(["-", "--", "---", "暂无", "无", "/"]);
const DANGEROUS_FORMAT =
  /[\u00AD\u061C\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uFFF9-\uFFFB]/g;
const WHITESPACE = /\s+/g;

function normalizeUnicodeText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(DANGEROUS_FORMAT, "")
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
  return cleaned && !EMPTY_PLACEHOLDERS.has(cleaned) ? cleaned : null;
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

function isValidChinaNationalNumber(
  digits: string,
  allowAreaCodeWithoutZero: boolean,
): boolean {
  if (digits.length >= 12) return false;
  if (/^1\d{10}$/.test(digits)) return true;
  if (/^(?:400|800)\d{7}$/.test(digits)) return true;
  if (/^0\d{9,10}$/.test(digits)) return true;
  if (/^\d{7,8}$/.test(digits)) return true;
  return (
    allowAreaCodeWithoutZero &&
    digits.length >= 9 &&
    digits.length <= 11
  );
}

/**
 * 返回可检索的电话字符串：国内号码保留数字，国际号码保留前导 "+"。
 * 公共契约不携带分机；去掉国家码后的号码达到 12 位即返回 null，避免把分机
 * 拼入主号。由导入解析层保留原始值和警告。
 */
export function normalizeEnterprisePhone(
  value: string | null | undefined,
): string | null {
  const cleaned = cleanEnterpriseText(value);
  if (!cleaned) return null;

  const compact = cleaned.replace(/[\s()\-－—–]/g, "");
  if (!/^\+?\d+$/.test(compact)) return null;

  let international = compact.startsWith("+");
  let digits = international ? compact.slice(1) : compact;

  if (digits.startsWith("0086")) {
    international = true;
    digits = digits.slice(2);
  }

  if (international) {
    if (digits.startsWith("86")) {
      const national = digits.slice(2).replace(/^0/, "");
      return isValidChinaNationalNumber(national, true)
        ? `+86${national}`
        : null;
    }
    return digits.length >= 7 && digits.length <= 11 ? `+${digits}` : null;
  }

  return isValidChinaNationalNumber(digits, false) ? digits : null;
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
