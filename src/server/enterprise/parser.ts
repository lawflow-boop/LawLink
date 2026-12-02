import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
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
  AIQICHA_COLUMN_COUNT,
  AIQICHA_COLUMNS,
  AIQICHA_HEADER_ROW,
  validateAiqichaHeaders,
  type AiqichaColumnKey,
} from "@/server/enterprise/import-schema";

const DEFAULT_BATCH_SIZE = 500;
const XLSX_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_SIGNATURE = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
]);
const USCC_PATTERN = /^[0-9A-HJ-NPQRTUWXY]{18}$/;
const UNZIPPER_END_FIX = Symbol.for(
  "lawlink.exceljs.unzipper-buffered-end-fix",
);
const nodeRequire = createRequire(import.meta.url);

export type AiqichaWorkbookInput =
  | string
  | Buffer
  | Uint8Array
  | NodeJS.ReadableStream;

export interface AiqichaParseOptions {
  /** Used to validate the original extension for stream or buffer inputs. */
  fileName?: string;
  batchSize?: number;
}

export type AiqichaImportErrorCode =
  | "UNSUPPORTED_FILE_TYPE"
  | "INVALID_FILE_TYPE"
  | "INVALID_XLSX"
  | "INVALID_HEADER"
  | "INVALID_BATCH_SIZE";

export class AiqichaImportError extends Error {
  readonly code: AiqichaImportErrorCode;

  constructor(code: AiqichaImportErrorCode, message: string) {
    super(message);
    this.name = "AiqichaImportError";
    this.code = code;
  }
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
}

export interface AiqichaParseResult extends AiqichaParseBatch {
  totalRows: number;
  validUsccRows: number;
  invalidUsccRows: number;
  missingPhoneRows: number;
  validDateValues: number;
}

interface PreparedWorkbookInput {
  source: string | Readable;
  fileName: string | null;
}

interface ParsedCapitalFields {
  raw: string | null;
  amount: string | null;
  unit: string | null;
  currency: string | null;
}

function fileExtension(fileName: string): string {
  return path.extname(fileName).toLowerCase();
}

function assertXlsxExtension(fileName: string | null): void {
  if (fileName && fileExtension(fileName) !== ".xlsx") {
    throw new AiqichaImportError(
      "UNSUPPORTED_FILE_TYPE",
      "仅支持 .xlsx 格式的爱企查导出文件",
    );
  }
}

function assertZipSignature(signature: Buffer): void {
  if (
    signature.length < XLSX_SIGNATURE.length ||
    !signature.subarray(0, XLSX_SIGNATURE.length).equals(XLSX_SIGNATURE)
  ) {
    const isOle = signature.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE);
    throw new AiqichaImportError(
      "INVALID_FILE_TYPE",
      isOle
        ? "检测到旧版 .xls 内容，请另存为 .xlsx"
        : "文件内容不是有效的 .xlsx 工作簿",
    );
  }
}

async function readPathSignature(filePath: string): Promise<Buffer> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(8);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } catch {
    throw new AiqichaImportError(
      "INVALID_FILE_TYPE",
      "无法读取指定的 .xlsx 文件",
    );
  } finally {
    await handle?.close();
  }
}

async function prepareWorkbookInput(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions,
): Promise<PreparedWorkbookInput> {
  if (typeof input === "string") {
    assertXlsxExtension(input);
    assertXlsxExtension(options.fileName ?? null);
    assertZipSignature(await readPathSignature(input));
    return { source: input, fileName: options.fileName ?? input };
  }

  assertXlsxExtension(options.fileName ?? null);

  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
    assertZipSignature(buffer);
    return { source: Readable.from([buffer]), fileName: options.fileName ?? null };
  }

  return { source: input as Readable, fileName: options.fileName ?? null };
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

function cleanCellText(cell: Cell): string | null {
  return cleanEnterpriseText(cellText(cell));
}

function rowCellCount(row: ExcelJS.Row): number {
  return Math.max(AIQICHA_COLUMN_COUNT, row.cellCount);
}

function rowValues(row: ExcelJS.Row): (string | null)[] {
  return Array.from({ length: rowCellCount(row) }, (_, index) =>
    cleanCellText(row.getCell(index + 1)),
  );
}

function rowHasContent(values: readonly (string | null)[]): boolean {
  return values.slice(0, AIQICHA_COLUMN_COUNT).some(Boolean);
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

function parsedInsuredCount(
  value: string | null,
  errors: AiqichaRowError[],
  sourceRow: number,
): number | null {
  if (!value) return null;
  const compact = value.replace(/[,\s]/g, "");
  if (!/^\d+$/.test(compact)) {
    fieldError(errors, sourceRow, "insuredCount", "INVALID_INSURED_COUNT");
    return null;
  }

  const count = Number(compact);
  if (!Number.isSafeInteger(count) || count > 2_147_483_647) {
    fieldError(errors, sourceRow, "insuredCount", "INVALID_INSURED_COUNT");
    return null;
  }
  return count;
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

function combinedValues(primary: readonly string[], extra: readonly string[]): string[] {
  const combined: string[] = [];
  const seen = new Set<string>();
  for (const value of [...primary, ...extra]) uniquePush(combined, seen, value);
  return combined;
}

function parseDataRow(
  row: ExcelJS.Row,
  values: readonly (string | null)[],
): { parsed: AiqichaParsedRow; errors: AiqichaRowError[] } {
  const sourceRow = row.number;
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

  const unifiedSocialCreditCode = raw("uscc");
  if (!normalizedUscc(unifiedSocialCreditCode)) {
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

  if (values.length > AIQICHA_COLUMN_COUNT) {
    const extraColumn = values.findIndex(
      (value, index) => index >= AIQICHA_COLUMN_COUNT && Boolean(value),
    );
    if (extraColumn >= 0) {
      errors.push(
        rowError(
          sourceRow,
          extraColumn + 1,
          null,
          "UNEXPECTED_COLUMN_DATA",
        ),
      );
    }
  }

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
      establishedAt: parsedDate(
        raw("establishedAt"),
        errors,
        sourceRow,
        "establishedAt",
      ),
      approvedAt: parsedDate(
        raw("approvedAt"),
        errors,
        sourceRow,
        "approvedAt",
      ),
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
      insuredCount: parsedInsuredCount(
        raw("insuredCount"),
        errors,
        sourceRow,
      ),
      enterpriseType: raw("enterpriseType"),
      industry: raw("industry"),
      formerNames: splitEnterpriseMultiValue(raw("formerNames")),
      registeredAddress: raw("registeredAddress"),
      annualReportAddress: raw("annualReportAddress"),
      website: raw("website"),
      businessScope: raw("businessScope"),
    },
    errors,
  };
}

function validateHeaderRow(row: ExcelJS.Row): void {
  const headers = rowValues(row);
  const validation = validateAiqichaHeaders(headers);
  if (!validation.ok) {
    throw new AiqichaImportError(
      "INVALID_HEADER",
      `第 ${validation.column} 列固定表头校验失败`,
    );
  }
}

type UnzipperEntryStream = NodeJS.ReadableStream & {
  read(size?: number): unknown;
};

type UnzipperParse = (
  this: unknown,
  ...args: unknown[]
) => UnzipperEntryStream;

/**
 * ExcelJS 4.4 的流式读取器在 Node >= 18 上会因 unzipper 提前发出 end
 * 而丢掉最后缓冲的 workbook.xml；工作表随后读取 this.model.sheets 时崩溃。
 * 这里采用上游 issue #3064 / PR #3086 的修复思路，在 end 监听器触发前
 * 排空流缓冲。只替换一次，不改变 ExcelJS 的逐行流式消费方式。
 */
function installExcelJsStreamEndFix(): void {
  const unzipper = nodeRequire("unzipper") as {
    Parse: UnzipperParse;
  } & Record<PropertyKey, unknown>;
  if (unzipper[UNZIPPER_END_FIX]) return;

  const originalParse = unzipper.Parse;
  unzipper.Parse = function patchedParse(
    this: unknown,
    ...args: unknown[]
  ): UnzipperEntryStream {
    const stream = originalParse.apply(this, args);
    const originalOn = stream.on.bind(stream);

    stream.on = function patchedOn(
      event: string,
      listener: (...listenerArgs: unknown[]) => void,
    ): UnzipperEntryStream {
      if (event !== "end") return originalOn(event, listener);

      return originalOn("end", function onEnd(
        this: unknown,
        ...listenerArgs: unknown[]
      ) {
        while (stream.read() !== null) {
          // Pending entries are collected by ExcelJS' active data listener.
        }
        return listener.apply(this, listenerArgs);
      });
    } as UnzipperEntryStream["on"];
    return stream;
  };

  unzipper[UNZIPPER_END_FIX] = true;
}

function workbookReader(
  input: PreparedWorkbookInput,
): ExcelJS.stream.xlsx.WorkbookReader {
  installExcelJsStreamEndFix();
  return new ExcelJS.stream.xlsx.WorkbookReader(input.source, {
    entries: "ignore",
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "ignore",
    worksheets: "emit",
  });
}

export async function* parseAiqichaWorkbookBatches(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions = {},
): AsyncGenerator<AiqichaParseBatch> {
  const batchSize = normalizedBatchSize(options.batchSize);
  const prepared = await prepareWorkbookInput(input, options);
  const seenUscc = new Set<string>();
  const pendingRows: AiqichaParsedRow[] = [];
  const pendingErrors: AiqichaRowError[] = [];
  const pendingDuplicates: number[] = [];
  let sawWorksheet = false;
  let sawHeader = false;

  try {
    for await (const worksheet of workbookReader(prepared)) {
      sawWorksheet = true;
      for await (const row of worksheet) {
        if (row.number < AIQICHA_HEADER_ROW) continue;

        if (!sawHeader) {
          validateHeaderRow(row);
          sawHeader = true;
          continue;
        }

        const values = rowValues(row);
        if (!rowHasContent(values)) continue;

        const parsed = parseDataRow(row, values);
        pendingRows.push(parsed.parsed);
        pendingErrors.push(...parsed.errors);

        const uscc = normalizedUscc(parsed.parsed.unifiedSocialCreditCode);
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
          };
        }
      }
      break;
    }
  } catch (error) {
    if (error instanceof AiqichaImportError) throw error;
    throw new AiqichaImportError(
      "INVALID_XLSX",
      "工作簿损坏或不是有效的 .xlsx 文件",
    );
  }

  if (!sawWorksheet || !sawHeader) {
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
    };
  }
}

export async function parseAiqichaWorkbook(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions = {},
): Promise<AiqichaParseResult> {
  const rows: AiqichaParsedRow[] = [];
  const errors: AiqichaRowError[] = [];
  const duplicateUsccRows: number[] = [];

  for await (const batch of parseAiqichaWorkbookBatches(input, options)) {
    rows.push(...batch.rows);
    errors.push(...batch.errors);
    duplicateUsccRows.push(...batch.duplicateUsccRows);
  }

  let validUsccRows = 0;
  let invalidUsccRows = 0;
  let missingPhoneRows = 0;
  let validDateValues = 0;

  for (const row of rows) {
    if (normalizedUscc(row.unifiedSocialCreditCode)) {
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
    totalRows: rows.length,
    validUsccRows,
    invalidUsccRows,
    missingPhoneRows,
    validDateValues,
  };
}
