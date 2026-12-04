import { parsePhoneNumberFromString } from "libphonenumber-js";
import { normalizeEnterprisePhone } from "./normalize";

type ParsedContactPhone = {
  main: string;
  extension?: string;
};

const EXTENSION_LENGTH = /^\d{1,6}$/;
const CANONICAL_EXTENSION = /^(.*?);ext=(\d{1,6})$/iu;
const LABELLED_EXTENSION =
  /^(.*?)(?:\s*(?:转|分机|ext\.?|x)\s*[:：]?\s*)(\d{1,6})$/iu;
const PARENTHESIZED_EXTENSION = /^(.*?)\s*\((\d{1,6})\)\s*$/u;
const HYPHEN_EXTENSION = /^(.*?)-\s*(\d{1,6})$/u;
const WHITESPACE_EXTENSION = /^(.*?)\s+(\d{1,6})$/u;
const CONTROL_OR_LINE_SEPARATOR = /[\p{Cc}\p{Zl}\p{Zp}]/u;

function normalizedMain(value: string) {
  return normalizeEnterprisePhone(value.trim());
}

function parsedWithMain(
  mainValue: string,
  extension?: string,
): ParsedContactPhone | null {
  if (extension && !EXTENSION_LENGTH.test(extension)) return null;
  const mainText = mainValue.trim();
  if (!mainText || !isCompleteMain(mainText)) return null;
  const main = normalizedMain(mainText);
  if (!main) return null;
  return {
    main,
    ...(extension ? { extension } : {}),
  };
}

function isCompleteMain(value: string) {
  return (
    parsePhoneNumberFromString(value, "CN")?.isValid() === true
  );
}

function parseContactPhone(
  value: string | null | undefined,
): ParsedContactPhone | null {
  const text = value?.normalize("NFKC").trim();
  if (!text || CONTROL_OR_LINE_SEPARATOR.test(text)) return null;

  const canonical = text.match(CANONICAL_EXTENSION);
  if (canonical) {
    return parsedWithMain(canonical[1], canonical[2]);
  }

  const labelled = text.match(LABELLED_EXTENSION);
  if (labelled) {
    return parsedWithMain(labelled[1], labelled[2]);
  }

  const parenthesized = text.match(PARENTHESIZED_EXTENSION);
  if (parenthesized) {
    return parsedWithMain(
      parenthesized[1],
      parenthesized[2],
    );
  }

  if (isCompleteMain(text)) {
    return parsedWithMain(text);
  }

  const hyphenated = text.match(HYPHEN_EXTENSION);
  if (hyphenated) {
    const withExtension = parsedWithMain(
      hyphenated[1],
      hyphenated[2],
    );
    if (withExtension) return withExtension;
  }

  const whitespaceSeparated = text.match(
    WHITESPACE_EXTENSION,
  );
  if (whitespaceSeparated) {
    return parsedWithMain(
      whitespaceSeparated[1],
      whitespaceSeparated[2],
    );
  }

  return null;
}

/**
 * 个人客户新输入：只接受完整主号码，任何扩展形式都 fail closed。
 */
export function normalizeIndividualInputPhone(
  value: string | null | undefined,
): string | null {
  const parsed = parseContactPhone(value);
  return parsed && !parsed.extension ? parsed.main : null;
}

/**
 * 联系人电话的规范存储格式。扩展号保留为 `;ext=<digits>`，不进入搜索归一化。
 */
export function normalizeDialableContactPhone(
  value: string | null | undefined,
): string | null {
  const parsed = parseContactPhone(value);
  if (!parsed) return null;
  return parsed.extension
    ? `${parsed.main};ext=${parsed.extension}`
    : parsed.main;
}

/**
 * 只把可校验的主号码放入 tel:，并原样保留规范扩展号。
 */
export function toTelHref(
  value: string | null | undefined,
): string | null {
  const parsed = parseContactPhone(value);
  if (!parsed) return null;
  return `tel:${parsed.main}${
    parsed.extension ? `;ext=${parsed.extension}` : ""
  }`;
}
