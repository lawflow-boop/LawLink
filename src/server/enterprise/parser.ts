import { createReadStream, type ReadStream } from "node:fs";
import { finished } from "node:stream/promises";
import ExcelJS, { type Cell } from "exceljs";
import {
  cleanEnterpriseText,
  normalizeEnterpriseName,
  normalizeEnterprisePhone,
  parseCapital,
  parseEnterpriseDate,
  splitEnterpriseMultiValue,
} from "@/lib/enterprise/normalize";
import {
  AiqichaImportError,
  openAiqichaWorkbook,
  resolveAiqichaLimits,
  workbookLimitError,
  type AiqichaImportLimits,
  type AiqichaWorkbookInput,
  type AiqichaWorkbookSecurityOptions,
} from "@/server/enterprise/import-security";
import {
  AIQICHA_COLUMN_COUNT,
  AIQICHA_COLUMNS,
  AIQICHA_HEADER_ROW,
  validateAiqichaHeaders,
  type AiqichaColumnKey,
} from "@/server/enterprise/import-schema";

export {
  AiqichaImportError,
  DEFAULT_AIQICHA_LIMITS,
} from "@/server/enterprise/import-security";
export type {
  AiqichaImportErrorCode,
  AiqichaImportLimits,
  AiqichaWorkbookInput,
  AiqichaWorkbookSession,
} from "@/server/enterprise/import-security";

const DEFAULT_BATCH_SIZE = 500;
const USCC_PATTERN = /^[0-9A-HJ-NPQRTUWXY]{18}$/;
const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CHINESE_SMALL_UNITS: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
};

export interface AiqichaParseOptions extends AiqichaWorkbookSecurityOptions {
  batchSize?: number;
}

export type AiqichaErrorReason =
  | "MISSING_NAME"
  | "INVALID_USCC"
  | "INVALID_DATE"
  | "INVALID_CAPITAL"
  | "INVALID_INSURED_COUNT"
  | "INVALID_PHONE"
  | "INVALID_EMAIL"
  | "UNEXPECTED_COLUMN_DATA";

/**
 * 行级错误只允许出现结构定位和安全原因。企业名称、法人、地址、
 * 电话、邮箱及其他原始单元格内容不得进入错误对象或日志。
 */
export interface AiqichaRowError {
  row: number;
  column: number;
  header: string | null;
  reason: AiqichaErrorReason;
}

export interface AiqichaParsedRow {
  sourceRow: number;
  name: string | null;
  normalizedName: string | null;
  registrationStatus: string | null;
  legalRepresentative: string | null;
  normalizedLegalRepresentative: string | null;
  registeredCapitalRaw: string | null;
  registeredCapitalAmount: string | null;
  registeredCapitalUnit: string | null;
  registeredCapitalCurrency: string | null;
  paidCapitalRaw: string | null;
  paidCapitalAmount: string | null;
  paidCapitalUnit: string | null;
  paidCapitalCurrency: string | null;
  establishedAt: Date | null;
  approvedAt: Date | null;
  businessTermRaw: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  phones: string[];
  primaryPhone: string | null;
  morePhones: string[];
  emails: string[];
  primaryEmail: string | null;
  moreEmails: string[];
  /** 仅返回通过格式校验并规范化为大写、无空白的 18 位 USCC。 */
  unifiedSocialCreditCode: string | null;
  taxpayerId: string | null;
  registrationNumber: string | null;
  organizationCode: string | null;
  insuredCount: number | null;
  enterpriseType: string | null;
  industry: string | null;
  formerNames: string[];
  registeredAddress: string | null;
  annualReportAddress: string | null;
  website: string | null;
  businessScope: string | null;
}

export interface AiqichaParseBatch {
  rows: AiqichaParsedRow[];
  errors: AiqichaRowError[];
  duplicateUsccRows: number[];
  unexpectedColumnErrorCount: number;
}

export interface AiqichaParseResult extends AiqichaParseBatch {
  totalRows: number;
  failedRows: number;
  validUsccRows: number;
  invalidUsccRows: number;
  missingPhoneRows: number;
  validDateValues: number;
}

interface ParsedCapitalFields {
  raw: string | null;
  amount: string | null;
  unit: string | null;
  currency: string | null;
}

interface ActualRowValues {
  values: (string | null)[];
  extraColumns: number[];
  hasContent: boolean;
}

interface ParsedDataRow {
  parsed: AiqichaParsedRow;
  errors: AiqichaRowError[];
  unexpectedColumnErrorCount: number;
}

function normalizedBatchSize(batchSize: number | undefined): number {
  if (batchSize === undefined) return DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new AiqichaImportError(
      "INVALID_BATCH_SIZE",
      "批量读取大小必须是正整数",
    );
  }
  return batchSize;
}

function utcDateText(value: Date): string {
  const year = String(value.getUTCFullYear()).padStart(4, "0");
  const month = String(value.getUTCMonth() + 1).padStart(2, "0");
  const day = String(value.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formulaResultText(value: unknown): string {
  if (!value || typeof value !== "object" || !("result" in value)) return "";
  return cellValueText((value as { result?: unknown }).result);
}

function richTextValue(value: unknown): string {
  if (!value || typeof value !== "object" || !("richText" in value)) return "";
  const richText = (value as { richText?: unknown }).richText;
  if (!Array.isArray(richText)) return "";

  return richText
    .map((part) => {
      if (!part || typeof part !== "object" || !("text" in part)) return "";
      return String((part as { text?: unknown }).text ?? "");
    })
    .join("");
}

function hyperlinkValue(value: unknown): string {
  if (!value || typeof value !== "object" || !("text" in value)) return "";
  return String((value as { text?: unknown }).text ?? "");
}

function cellValueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return utcDateText(value);
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }

  return (
    formulaResultText(value) ||
    richTextValue(value) ||
    hyperlinkValue(value)
  );
}

function cellText(cell: Cell): string {
  const direct = cellValueText(cell.value);
  return direct || (typeof cell.text === "string" ? cell.text : "");
}

function readActualRow(
  row: ExcelJS.Row,
  limits: AiqichaImportLimits,
): ActualRowValues {
  const values = Array<string | null>(AIQICHA_COLUMN_COUNT).fill(null);
  const extraColumns: number[] = [];
  let hasContent = false;

  row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
    if (columnNumber > limits.maxColumns) {
      throw workbookLimitError();
    }

    const rawText = cellText(cell);
    if (rawText.length > limits.maxCellCharacters) {
      throw workbookLimitError();
    }
    const cleaned = cleanEnterpriseText(rawText);
    if (!cleaned) return;

    if (columnNumber <= AIQICHA_COLUMN_COUNT) {
      values[columnNumber - 1] = cleaned;
      hasContent = true;
    } else {
      extraColumns.push(columnNumber);
    }
  });

  return {
    values,
    extraColumns,
    hasContent: hasContent || extraColumns.length > 0,
  };
}

function rowError(
  row: number,
  column: number,
  header: string | null,
  reason: AiqichaErrorReason,
): AiqichaRowError {
  return { row, column, header, reason };
}

function fieldError(
  errors: AiqichaRowError[],
  sourceRow: number,
  key: AiqichaColumnKey,
  reason: AiqichaErrorReason,
): void {
  const columnIndex = AIQICHA_COLUMNS.findIndex((column) => column.key === key);
  errors.push(
    rowError(
      sourceRow,
      columnIndex + 1,
      AIQICHA_COLUMNS[columnIndex].header,
      reason,
    ),
  );
}

function parsedCapital(
  raw: string | null,
  errors: AiqichaRowError[],
  sourceRow: number,
  key: "registeredCapital" | "paidCapital",
): ParsedCapitalFields {
  if (!raw) {
    return { raw: null, amount: null, unit: null, currency: null };
  }

  const parsed = parseCapital(raw);
  if (!parsed) {
    fieldError(errors, sourceRow, key, "INVALID_CAPITAL");
    return { raw, amount: null, unit: null, currency: null };
  }

  return {
    raw,
    amount: parsed.amount,
    unit: parsed.unit,
    currency: parsed.currency,
  };
}

function parsedDate(
  value: string | null,
  errors: AiqichaRowError[],
  sourceRow: number,
  key: "establishedAt" | "approvedAt",
): Date | null {
  if (!value) return null;
  const date = parseEnterpriseDate(value);
  if (!date) {
    fieldError(errors, sourceRow, key, "INVALID_DATE");
  }
  return date;
}

function parseChineseInteger(value: string): number | null {
  if (!/^[零〇一二两三四五六七八九十百千万]+$/.test(value)) {
    return null;
  }

  let total = 0;
  let section = 0;
  let number = 0;

  for (const character of value) {
    const digit = CHINESE_DIGITS[character];
    if (digit !== undefined) {
      number = digit;
      continue;
    }

    const smallUnit = CHINESE_SMALL_UNITS[character];
    if (smallUnit !== undefined) {
      section += (number || 1) * smallUnit;
      number = 0;
      continue;
    }

    if (character === "万") {
      section += number;
      total += (section || 1) * 10_000;
      section = 0;
      number = 0;
      continue;
    }
    return null;
  }

  const result = total + section + number;
  return Number.isSafeInteger(result) ? result : null;
}

function parsedInsuredCount(
  value: string | null,
  errors: AiqichaRowError[],
  sourceRow: number,
): number | null {
  if (!value) return null;
  const compact = value.replace(/[,\s]/g, "");
  const numericText = compact.endsWith("人")
    ? compact.slice(0, -1)
    : compact;
  const parsed = /^\d+$/.test(numericText)
    ? Number(numericText)
    : parseChineseInteger(numericText);
  if (
    parsed === null ||
    !Number.isSafeInteger(parsed) ||
    parsed < 0 ||
    parsed > 2_147_483_647
  ) {
    fieldError(errors, sourceRow, "insuredCount", "INVALID_INSURED_COUNT");
    return null;
  }
  return parsed;
}

function normalizedUscc(value: string | null): string | null {
  const normalized = value?.replace(/[\s-]+/g, "").toUpperCase() ?? "";
  return USCC_PATTERN.test(normalized) ? normalized : null;
}

function uniquePush(values: string[], seen: Set<string>, value: string): void {
  if (seen.has(value)) return;
  seen.add(value);
  values.push(value);
}

function parsedPhones(
  value: string | null,
  errors: AiqichaRowError[],
  sourceRow: number,
  key: "phone" | "morePhones",
): string[] {
  const phones: string[] = [];
  const seen = new Set<string>();
  let invalid = false;

  for (const part of splitEnterpriseMultiValue(value)) {
    const phone = normalizeEnterprisePhone(part);
    if (!phone) {
      invalid = true;
      continue;
    }
    uniquePush(phones, seen, phone);
  }

  if (invalid) fieldError(errors, sourceRow, key, "INVALID_PHONE");
  return phones;
}

function normalizedEmail(value: string): string | null {
  const normalized = cleanEnterpriseText(value)?.toLowerCase() ?? "";
  if (!normalized || /\s/.test(normalized)) return null;
  const at = normalized.indexOf("@");
  if (
    at <= 0 ||
    at !== normalized.lastIndexOf("@") ||
    at === normalized.length - 1
  ) {
    return null;
  }
  return normalized;
}

function parsedEmails(
  value: string | null,
  errors: AiqichaRowError[],
  sourceRow: number,
  key: "email" | "moreEmails",
): string[] {
  const emails: string[] = [];
  const seen = new Set<string>();
  let invalid = false;

  for (const part of splitEnterpriseMultiValue(value)) {
    const email = normalizedEmail(part);
    if (!email) {
      invalid = true;
      continue;
    }
    uniquePush(emails, seen, email);
  }

  if (invalid) fieldError(errors, sourceRow, key, "INVALID_EMAIL");
  return emails;
}

function combinedValues(
  primary: readonly string[],
  extra: readonly string[],
): string[] {
  const combined: string[] = [];
  const seen = new Set<string>();
  for (const value of [...primary, ...extra]) uniquePush(combined, seen, value);
  return combined;
}

function parseDataRow(
  sourceRow: number,
  values: readonly (string | null)[],
  extraColumns: readonly number[],
  limits: AiqichaImportLimits,
): ParsedDataRow {
  const errors: AiqichaRowError[] = [];
  const raw = (key: AiqichaColumnKey): string | null => {
    const index = AIQICHA_COLUMNS.findIndex((column) => column.key === key);
    return values[index] ?? null;
  };

  const name = raw("name");
  const normalizedName = normalizeEnterpriseName(name);
  if (!normalizedName) fieldError(errors, sourceRow, "name", "MISSING_NAME");

  const legalRepresentative = raw("legalRepresentative");
  const registeredCapital = parsedCapital(
    raw("registeredCapital"),
    errors,
    sourceRow,
    "registeredCapital",
  );
  const paidCapital = parsedCapital(
    raw("paidCapital"),
    errors,
    sourceRow,
    "paidCapital",
  );

  const unifiedSocialCreditCode = normalizedUscc(raw("uscc"));
  if (!unifiedSocialCreditCode) {
    fieldError(errors, sourceRow, "uscc", "INVALID_USCC");
  }

  const primaryPhoneValues = parsedPhones(
    raw("phone"),
    errors,
    sourceRow,
    "phone",
  );
  const morePhoneValues = parsedPhones(
    raw("morePhones"),
    errors,
    sourceRow,
    "morePhones",
  );
  const phones = combinedValues(primaryPhoneValues, morePhoneValues);
  const primaryPhone = primaryPhoneValues[0] ?? null;

  const primaryEmailValues = parsedEmails(
    raw("email"),
    errors,
    sourceRow,
    "email",
  );
  const moreEmailValues = parsedEmails(
    raw("moreEmails"),
    errors,
    sourceRow,
    "moreEmails",
  );
  const emails = combinedValues(primaryEmailValues, moreEmailValues);
  const primaryEmail = primaryEmailValues[0] ?? null;

  const establishedAt = parsedDate(
    raw("establishedAt"),
    errors,
    sourceRow,
    "establishedAt",
  );
  const approvedAt = parsedDate(
    raw("approvedAt"),
    errors,
    sourceRow,
    "approvedAt",
  );
  const insuredCount = parsedInsuredCount(
    raw("insuredCount"),
    errors,
    sourceRow,
  );

  if (extraColumns.length > 0 && errors.length < limits.maxErrorsPerRow) {
    errors.push(
      rowError(
        sourceRow,
        extraColumns[0],
        null,
        "UNEXPECTED_COLUMN_DATA",
      ),
    );
  }
  const limitedErrors = errors.slice(0, limits.maxErrorsPerRow);

  return {
    parsed: {
      sourceRow,
      name,
      normalizedName,
      registrationStatus: raw("registrationStatus"),
      legalRepresentative,
      normalizedLegalRepresentative:
        normalizeEnterpriseName(legalRepresentative),
      registeredCapitalRaw: registeredCapital.raw,
      registeredCapitalAmount: registeredCapital.amount,
      registeredCapitalUnit: registeredCapital.unit,
      registeredCapitalCurrency: registeredCapital.currency,
      paidCapitalRaw: paidCapital.raw,
      paidCapitalAmount: paidCapital.amount,
      paidCapitalUnit: paidCapital.unit,
      paidCapitalCurrency: paidCapital.currency,
      establishedAt,
      approvedAt,
      businessTermRaw: raw("businessTerm"),
      province: raw("province"),
      city: raw("city"),
      district: raw("district"),
      phones,
      primaryPhone,
      morePhones: phones.filter((phone) => phone !== primaryPhone),
      emails,
      primaryEmail,
      moreEmails: emails.filter((email) => email !== primaryEmail),
      unifiedSocialCreditCode,
      taxpayerId: raw("taxpayerId"),
      registrationNumber: raw("registrationNumber"),
      organizationCode: raw("organizationCode"),
      insuredCount,
      enterpriseType: raw("enterpriseType"),
      industry: raw("industry"),
      formerNames: splitEnterpriseMultiValue(raw("formerNames")),
      registeredAddress: raw("registeredAddress"),
      annualReportAddress: raw("annualReportAddress"),
      website: raw("website"),
      businessScope: raw("businessScope"),
    },
    errors: limitedErrors,
    unexpectedColumnErrorCount: extraColumns.length,
  };
}

function validateHeaderRow(
  row: ExcelJS.Row,
  limits: AiqichaImportLimits,
): void {
  const actual = readActualRow(row, limits);
  const validation = validateAiqichaHeaders(actual.values);
  if (!validation.ok || actual.extraColumns.length > 0) {
    throw new AiqichaImportError(
      "INVALID_HEADER",
      validation.ok
        ? "固定表头不能包含第 28 列或更远的内容"
        : `第 ${validation.column} 列固定表头校验失败`,
    );
  }
}

function workbookReader(stream: ReadStream): ExcelJS.stream.xlsx.WorkbookReader {
  return new ExcelJS.stream.xlsx.WorkbookReader(stream, {
    entries: "ignore",
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "ignore",
    worksheets: "emit",
  });
}

async function closeReaderBestEffort(
  stream: ReadStream | undefined,
): Promise<void> {
  if (!stream) return;
  try {
    if (!stream.destroyed) stream.destroy();
    await finished(stream, { cleanup: true });
  } catch {
    // Waiting for close is best-effort; the original parse error must win.
  }
}

export async function* parseAiqichaWorkbookBatches(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions = {},
): AsyncGenerator<AiqichaParseBatch> {
  const limits = resolveAiqichaLimits(options.limits);
  const batchSize = normalizedBatchSize(options.batchSize);
  const session = await openAiqichaWorkbook(input, {
    ...options,
    limits,
  });
  const seenUscc = new Set<string>();
  const pendingRows: AiqichaParsedRow[] = [];
  const pendingErrors: AiqichaRowError[] = [];
  const pendingDuplicates: number[] = [];
  let pendingUnexpectedColumnErrors = 0;
  let totalErrors = 0;
  let totalUnexpectedColumnErrors = 0;
  let sawHeader = false;
  let readerStream: ReadStream | undefined;

  try {
    readerStream = createReadStream(session.safeWorkbookPath);
    for await (const worksheet of workbookReader(readerStream)) {
      for await (const row of worksheet) {
        if (row.number > limits.maxRows) {
          throw workbookLimitError();
        }
        if (row.number < AIQICHA_HEADER_ROW) continue;

        if (row.number === AIQICHA_HEADER_ROW) {
          validateHeaderRow(row, limits);
          sawHeader = true;
          continue;
        }
        if (!sawHeader) {
          throw new AiqichaImportError(
            "INVALID_HEADER",
            `${AIQICHA_HEADER_ROW} 行缺少固定表头`,
          );
        }

        const actual = readActualRow(row, limits);
        if (!actual.hasContent) continue;

        const parsed = parseDataRow(
          row.number,
          actual.values,
          actual.extraColumns,
          limits,
        );
        if (totalErrors + parsed.errors.length > limits.maxErrors) {
          throw workbookLimitError();
        }
        totalErrors += parsed.errors.length;

        if (
          totalUnexpectedColumnErrors +
            parsed.unexpectedColumnErrorCount >
          limits.maxUnexpectedColumnErrors
        ) {
          throw workbookLimitError();
        }
        totalUnexpectedColumnErrors +=
          parsed.unexpectedColumnErrorCount;
        pendingUnexpectedColumnErrors +=
          parsed.unexpectedColumnErrorCount;

        pendingRows.push(parsed.parsed);
        pendingErrors.push(...parsed.errors);

        const uscc = parsed.parsed.unifiedSocialCreditCode;
        if (uscc) {
          if (seenUscc.has(uscc)) {
            pendingDuplicates.push(row.number);
          } else {
            seenUscc.add(uscc);
          }
        }

        if (pendingRows.length >= batchSize) {
          yield {
            rows: pendingRows.splice(0),
            errors: pendingErrors.splice(0),
            duplicateUsccRows: pendingDuplicates.splice(0),
            unexpectedColumnErrorCount:
              pendingUnexpectedColumnErrors,
          };
          pendingUnexpectedColumnErrors = 0;
        }
      }
    }

    if (!sawHeader) {
      throw new AiqichaImportError(
        "INVALID_HEADER",
        `${AIQICHA_HEADER_ROW} 行缺少固定表头`,
      );
    }
    if (pendingRows.length > 0) {
      yield {
        rows: pendingRows,
        errors: pendingErrors,
        duplicateUsccRows: pendingDuplicates,
        unexpectedColumnErrorCount: pendingUnexpectedColumnErrors,
      };
    }
  } catch (error) {
    if (error instanceof AiqichaImportError) throw error;
    throw new AiqichaImportError(
      "INVALID_XLSX",
      "工作簿损坏或不是有效的 .xlsx 文件",
    );
  } finally {
    await closeReaderBestEffort(readerStream);
    await session.close();
  }
}

export async function parseAiqichaWorkbook(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions = {},
): Promise<AiqichaParseResult> {
  const limits = resolveAiqichaLimits(options.limits);
  const rows: AiqichaParsedRow[] = [];
  const errors: AiqichaRowError[] = [];
  const duplicateUsccRows: number[] = [];
  let unexpectedColumnErrorCount = 0;

  for await (const batch of parseAiqichaWorkbookBatches(input, options)) {
    if (rows.length + batch.rows.length > limits.maxCollectedRows) {
      throw workbookLimitError();
    }
    rows.push(...batch.rows);
    errors.push(...batch.errors);
    duplicateUsccRows.push(...batch.duplicateUsccRows);
    unexpectedColumnErrorCount += batch.unexpectedColumnErrorCount;
  }

  let validUsccRows = 0;
  let invalidUsccRows = 0;
  let missingPhoneRows = 0;
  let validDateValues = 0;

  for (const row of rows) {
    if (row.unifiedSocialCreditCode) {
      validUsccRows += 1;
    } else {
      invalidUsccRows += 1;
    }
    if (row.phones.length === 0) missingPhoneRows += 1;
    if (row.establishedAt) validDateValues += 1;
    if (row.approvedAt) validDateValues += 1;
  }

  return {
    rows,
    errors,
    duplicateUsccRows,
    unexpectedColumnErrorCount,
    totalRows: rows.length,
    failedRows: new Set(errors.map((error) => error.row)).size,
    validUsccRows,
    invalidUsccRows,
    missingPhoneRows,
    validDateValues,
  };
}
