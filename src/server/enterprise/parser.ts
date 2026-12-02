import { readFile, stat } from "node:fs/promises";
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
const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLSX_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_SIGNATURE = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
]);
const USCC_PATTERN = /^[0-9A-HJ-NPQRTUWXY]{18}$/;
const MIN_COMPRESSION_RATIO_CHECK_BYTES = 1024;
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

const REQUIRED_XLSX_PARTS = [
  "[Content_Types].xml",
  "_rels/.rels",
  "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels",
] as const;

const SAFE_REPACK_ORDER = [
  "[Content_Types].xml",
  "_rels/.rels",
  "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels",
  "xl/sharedStrings.xml",
  "xl/styles.xml",
] as const;

const nodeRequire = createRequire(import.meta.url);

export interface AiqichaImportLimits {
  maxCompressedBytes: number;
  maxEntryUncompressedBytes: number;
  maxTotalUncompressedBytes: number;
  maxEntries: number;
  maxCompressionRatio: number;
  maxRows: number;
  maxColumns: number;
  maxCellCharacters: number;
  maxCollectedRows: number;
}

export const DEFAULT_AIQICHA_LIMITS: Readonly<AiqichaImportLimits> =
  Object.freeze({
    maxCompressedBytes: 64 * 1024 * 1024,
    maxEntryUncompressedBytes: 64 * 1024 * 1024,
    maxTotalUncompressedBytes: 256 * 1024 * 1024,
    maxEntries: 4096,
    maxCompressionRatio: 120,
    maxRows: 100_000,
    maxColumns: 1024,
    maxCellCharacters: 32_767,
    maxCollectedRows: 50_000,
  });

export type AiqichaWorkbookInput =
  | string
  | Buffer
  | Uint8Array
  | NodeJS.ReadableStream;

export interface AiqichaParseOptions {
  /** Required for generic streams; fs.ReadStream paths are inferred automatically. */
  fileName?: string;
  mimeType?: string;
  batchSize?: number;
  limits?: Partial<AiqichaImportLimits>;
}

export type AiqichaImportErrorCode =
  | "UNSUPPORTED_FILE_TYPE"
  | "INVALID_MIME_TYPE"
  | "INVALID_FILE_TYPE"
  | "INVALID_XLSX_STRUCTURE"
  | "INVALID_XLSX"
  | "INVALID_HEADER"
  | "INVALID_BATCH_SIZE"
  | "WORKBOOK_LIMIT_EXCEEDED";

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

interface PizZipEntryData {
  compressedSize?: number;
  uncompressedSize?: number;
}

interface PizZipEntry {
  dir: boolean;
  _data?: PizZipEntryData | null;
  asNodeBuffer(): Buffer;
}

interface PizZipArchive {
  files: Record<string, PizZipEntry>;
  file(name: string): PizZipEntry | null;
  file(name: string, content: Buffer): void;
  generate(options: {
    type: "nodebuffer";
    compression: "DEFLATE";
  }): Buffer | Uint8Array;
}

type PizZipConstructor = new (
  input?: Buffer | Uint8Array | string,
) => PizZipArchive;

const PizZip = nodeRequire("pizzip") as PizZipConstructor;

function workbookLimitError(): AiqichaImportError {
  return new AiqichaImportError(
    "WORKBOOK_LIMIT_EXCEEDED",
    "工作簿超过允许的安全处理限制",
  );
}

function resolveLimits(
  overrides: Partial<AiqichaImportLimits> = {},
): AiqichaImportLimits {
  const limits = { ...DEFAULT_AIQICHA_LIMITS, ...overrides };
  for (const value of Object.values(limits)) {
    if (!Number.isInteger(value) || value < 1) {
      throw workbookLimitError();
    }
  }
  if (
    limits.maxColumns < AIQICHA_COLUMN_COUNT ||
    limits.maxRows < AIQICHA_HEADER_ROW ||
    limits.maxCompressionRatio < 1
  ) {
    throw workbookLimitError();
  }
  return limits;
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

function assertXlsxMimeType(mimeType: string | undefined): void {
  if (!mimeType) return;
  const normalized = mimeType.split(";", 1)[0].trim().toLowerCase();
  if (normalized !== XLSX_MIME_TYPE) {
    throw new AiqichaImportError(
      "INVALID_MIME_TYPE",
      "文件 MIME 类型不是标准 XLSX 工作簿",
    );
  }
}

function assertZipSignature(signature: Buffer): void {
  if (
    signature.length < XLSX_SIGNATURE.length ||
    !signature.subarray(0, XLSX_SIGNATURE.length).equals(XLSX_SIGNATURE)
  ) {
    const isOle = signature
      .subarray(0, OLE_SIGNATURE.length)
      .equals(OLE_SIGNATURE);
    throw new AiqichaImportError(
      "INVALID_FILE_TYPE",
      isOle
        ? "检测到旧版 .xls 内容，请另存为 .xlsx"
        : "文件内容不是有效的 .xlsx 工作簿",
    );
  }
}

function streamFileName(input: NodeJS.ReadableStream): string | null {
  const streamPath = (input as { path?: unknown }).path;
  return typeof streamPath === "string" ? streamPath : null;
}

function streamChunkBuffer(chunk: unknown): Buffer | null {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === "string") return Buffer.from(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return null;
}

async function readStreamBounded(
  input: NodeJS.ReadableStream,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;

  try {
    for await (const chunk of input as NodeJS.ReadableStream &
      AsyncIterable<unknown>) {
      const buffer = streamChunkBuffer(chunk);
      if (!buffer) {
        throw new AiqichaImportError(
          "INVALID_FILE_TYPE",
          "文件流返回了不支持的数据块",
        );
      }
      total += buffer.length;
      if (total > maxBytes) {
        (input as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
        throw workbookLimitError();
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (error instanceof AiqichaImportError) throw error;
    throw new AiqichaImportError(
      "INVALID_FILE_TYPE",
      "读取 .xlsx 文件流失败",
    );
  }

  return Buffer.concat(chunks, total);
}

async function readWorkbookBytes(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions,
  limits: AiqichaImportLimits,
): Promise<Buffer> {
  assertXlsxMimeType(options.mimeType);

  let bytes: Buffer;
  if (typeof input === "string") {
    assertXlsxExtension(input);
    assertXlsxExtension(options.fileName ?? null);
    try {
      const info = await stat(input);
      if (!info.isFile() || info.size > limits.maxCompressedBytes) {
        throw workbookLimitError();
      }
      bytes = await readFile(input);
    } catch (error) {
      if (error instanceof AiqichaImportError) throw error;
      throw new AiqichaImportError(
        "INVALID_FILE_TYPE",
        "无法读取指定的 .xlsx 文件",
      );
    }
  } else if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    assertXlsxExtension(options.fileName ?? null);
    bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  } else {
    const fileName = options.fileName ?? streamFileName(input);
    if (!fileName) {
      throw new AiqichaImportError(
        "UNSUPPORTED_FILE_TYPE",
        "文件流必须提供 .xlsx 文件名",
      );
    }
    assertXlsxExtension(fileName);
    bytes = await readStreamBounded(input, limits.maxCompressedBytes);
  }

  if (bytes.length > limits.maxCompressedBytes) {
    throw workbookLimitError();
  }
  assertZipSignature(bytes);
  return bytes;
}

function entrySizes(entry: PizZipEntry): {
  compressed: number;
  uncompressed: number;
} {
  const compressed = entry._data?.compressedSize;
  const uncompressed = entry._data?.uncompressedSize;
  if (
    typeof compressed !== "number" ||
    !Number.isFinite(compressed) ||
    compressed < 0 ||
    typeof uncompressed !== "number" ||
    !Number.isFinite(uncompressed) ||
    uncompressed < 0
  ) {
    throw new AiqichaImportError(
      "INVALID_XLSX_STRUCTURE",
      "XLSX ZIP 条目元数据无效",
    );
  }
  return { compressed, uncompressed };
}

function isDocxMarker(fileName: string): boolean {
  const normalized = fileName.toLowerCase();
  return (
    normalized === "word/document.xml" ||
    normalized.startsWith("word/") ||
    normalized === "xl/vbaproject.bin"
  );
}

function hasRequiredStructure(fileNames: readonly string[]): boolean {
  const names = new Set(fileNames);
  return REQUIRED_XLSX_PARTS.every((required) => names.has(required));
}

function firstWorksheetName(fileNames: readonly string[]): string | null {
  const worksheets = fileNames
    .map((name) => {
      const match = name.match(/^xl\/worksheets\/sheet(\d+)\.xml$/i);
      return match ? { name, number: Number(match[1]) } : null;
    })
    .filter(
      (item): item is {
        name: string;
        number: number;
      } => Boolean(item),
    )
    .sort((left, right) => left.number - right.number);
  return worksheets[0]?.name ?? null;
}

function createDeterministicWorkbookBuffer(
  bytes: Buffer,
  limits: AiqichaImportLimits,
): Buffer {
  let zip: PizZipArchive;
  try {
    zip = new PizZip(bytes);
  } catch {
    throw new AiqichaImportError(
      "INVALID_XLSX_STRUCTURE",
      "无法解析 XLSX ZIP 结构",
    );
  }

  const fileEntries = Object.entries(zip.files).filter(
    ([, entry]) => !entry.dir,
  );
  const fileNames = fileEntries.map(([name]) => name);

  if (fileEntries.length > limits.maxEntries) {
    throw workbookLimitError();
  }
  if (!hasRequiredStructure(fileNames) || fileNames.some(isDocxMarker)) {
    throw new AiqichaImportError(
      "INVALID_XLSX_STRUCTURE",
      "文件不是标准 XLSX 工作簿结构",
    );
  }

  let totalUncompressed = 0;
  for (const [, entry] of fileEntries) {
    const { compressed, uncompressed } = entrySizes(entry);
    if (uncompressed > limits.maxEntryUncompressedBytes) {
      throw workbookLimitError();
    }
    totalUncompressed += uncompressed;
    if (totalUncompressed > limits.maxTotalUncompressedBytes) {
      throw workbookLimitError();
    }
    if (
      uncompressed >= MIN_COMPRESSION_RATIO_CHECK_BYTES &&
      uncompressed / Math.max(compressed, 1) > limits.maxCompressionRatio
    ) {
      throw workbookLimitError();
    }
  }

  const worksheetName = firstWorksheetName(fileNames);
  if (!worksheetName) {
    throw new AiqichaImportError(
      "INVALID_XLSX_STRUCTURE",
      "XLSX 工作簿缺少工作表",
    );
  }

  const loadedEntries = new Map<string, Buffer>();
  let totalActualUncompressed = 0;
  const readEntry = (name: string): Buffer => {
    const cached = loadedEntries.get(name);
    if (cached) return cached;

    const entry = zip.file(name);
    if (!entry || entry.dir) {
      throw new AiqichaImportError(
        "INVALID_XLSX_STRUCTURE",
        "XLSX 工作簿缺少必要条目",
      );
    }

    let buffer: Buffer;
    try {
      buffer = Buffer.from(entry.asNodeBuffer());
    } catch {
      throw new AiqichaImportError(
        "INVALID_XLSX_STRUCTURE",
        "XLSX ZIP 条目无法安全解压",
      );
    }
    if (buffer.length > limits.maxEntryUncompressedBytes) {
      throw workbookLimitError();
    }
    totalActualUncompressed += buffer.length;
    if (totalActualUncompressed > limits.maxTotalUncompressedBytes) {
      throw workbookLimitError();
    }
    loadedEntries.set(name, buffer);
    return buffer;
  };

  const contentTypes = readEntry("[Content_Types].xml").toString("utf8");
  if (
    !/spreadsheetml\.sheet\.main\+xml/i.test(contentTypes) ||
    /wordprocessingml|macroEnabled/i.test(contentTypes)
  ) {
    throw new AiqichaImportError(
      "INVALID_XLSX_STRUCTURE",
      "文件内容类型不是标准 XLSX 工作簿",
    );
  }

  const safeEntries = [
    ...SAFE_REPACK_ORDER.filter((name) => zip.file(name)),
    worksheetName,
  ];
  const safeZip = new PizZip();
  for (const name of safeEntries) {
    safeZip.file(name, readEntry(name));
  }

  let safeBuffer: Buffer;
  try {
    safeBuffer = Buffer.from(
      safeZip.generate({ type: "nodebuffer", compression: "DEFLATE" }),
    );
  } catch {
    throw new AiqichaImportError(
      "INVALID_XLSX_STRUCTURE",
      "无法创建安全 XLSX 读取流",
    );
  }
  if (safeBuffer.length > limits.maxCompressedBytes) {
    throw workbookLimitError();
  }
  return safeBuffer;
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
): { parsed: AiqichaParsedRow; errors: AiqichaRowError[] } {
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

  for (const column of extraColumns) {
    errors.push(
      rowError(sourceRow, column, null, "UNEXPECTED_COLUMN_DATA"),
    );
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

function workbookReader(buffer: Buffer): ExcelJS.stream.xlsx.WorkbookReader {
  return new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]), {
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
  const limits = resolveLimits(options.limits);
  const batchSize = normalizedBatchSize(options.batchSize);
  const inputBytes = await readWorkbookBytes(input, options, limits);
  const safeWorkbook = createDeterministicWorkbookBuffer(inputBytes, limits);
  const seenUscc = new Set<string>();
  const pendingRows: AiqichaParsedRow[] = [];
  const pendingErrors: AiqichaRowError[] = [];
  const pendingDuplicates: number[] = [];
  let sawHeader = false;

  try {
    for await (const worksheet of workbookReader(safeWorkbook)) {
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
        );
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
    };
  }
}

export async function parseAiqichaWorkbook(
  input: AiqichaWorkbookInput,
  options: AiqichaParseOptions = {},
): Promise<AiqichaParseResult> {
  const limits = resolveLimits(options.limits);
  const rows: AiqichaParsedRow[] = [];
  const errors: AiqichaRowError[] = [];
  const duplicateUsccRows: number[] = [];

  for await (const batch of parseAiqichaWorkbookBatches(input, options)) {
    if (rows.length + batch.rows.length > limits.maxCollectedRows) {
      throw workbookLimitError();
    }
    rows.push(...batch.rows);
    errors.push(...batch.errors);
    duplicateUsccRows.push(...batch.duplicateUsccRows);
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
    totalRows: rows.length,
    failedRows: new Set(errors.map((error) => error.row)).size,
    validUsccRows,
    invalidUsccRows,
    missingPhoneRows,
    validDateValues,
  };
}
