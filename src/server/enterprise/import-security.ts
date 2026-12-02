import { createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as yauzl from "yauzl";
import { ZipFile as YazlZipFile } from "yazl";
import {
  OFFICE_DOCUMENT_RELATIONSHIP_TYPE,
  WORKSHEET_RELATIONSHIP_TYPE,
  StrictXmlError,
  parseContentTypeOverrides,
  parseRelationships,
  parseWorkbookSheets,
} from "@/server/enterprise/import-xml";
import {
  AIQICHA_COLUMN_COUNT,
  AIQICHA_HEADER_ROW,
} from "@/server/enterprise/import-schema";

const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLSX_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_SIGNATURE = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
]);
const MIN_COMPRESSION_RATIO_CHECK_BYTES = 1024;
const TARGET_SHEET_NAME = "公司查询导出数据";
const WORKBOOK_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const WORKSHEET_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";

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
  maxErrorsPerRow: number;
  maxErrors: number;
  maxUnexpectedColumnErrors: number;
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
    maxErrorsPerRow: 8,
    maxErrors: 5000,
    maxUnexpectedColumnErrors: 5000,
  });

export type AiqichaWorkbookInput =
  | string
  | Buffer
  | Uint8Array
  | NodeJS.ReadableStream;

export interface AiqichaWorkbookSecurityOptions {
  fileName?: string;
  mimeType?: string;
  tempDirectory?: string;
  limits?: Partial<AiqichaImportLimits>;
}

export type AiqichaImportErrorCode =
  | "UNSUPPORTED_FILE_TYPE"
  | "INVALID_MIME_TYPE"
  | "INVALID_FILE_TYPE"
  | "INVALID_XML"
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

export interface AiqichaWorkbookSession {
  safeWorkbookPath: string;
  targetWorksheetName: string;
  entryCount: number;
  totalUncompressedBytes: number;
  limits: AiqichaImportLimits;
  close(): Promise<void>;
}

interface ExtractedWorkbook {
  entryCount: number;
  totalUncompressedBytes: number;
  files: Map<string, string>;
}

interface WorkbookTarget {
  worksheetName: string;
  worksheetPath: string;
}

export function workbookLimitError(): AiqichaImportError {
  return new AiqichaImportError(
    "WORKBOOK_LIMIT_EXCEEDED",
    "工作簿超过允许的安全处理限制",
  );
}

export function createByteLimitTransform(
  maxBytes: number,
  errorFactory: () => Error,
): Transform {
  let total = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = streamChunkBuffer(chunk);
      if (!buffer) {
        callback(
          new AiqichaImportError(
            "INVALID_FILE_TYPE",
            "文件流返回了不支持的数据块",
          ),
        );
        return;
      }
      total += buffer.length;
      if (total > maxBytes) {
        callback(errorFactory());
        return;
      }
      callback(null, buffer);
    },
  });
}

function invalidXmlError(): AiqichaImportError {
  return new AiqichaImportError(
    "INVALID_XML",
    "OOXML 元数据不是安全且严格有效的 XML",
  );
}

function invalidStructureError(
  message = "文件不是标准爱企查 XLSX 工作簿结构",
): AiqichaImportError {
  return new AiqichaImportError("INVALID_XLSX_STRUCTURE", message);
}

export function resolveAiqichaLimits(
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

async function copySourceBounded(
  source: NodeJS.ReadableStream,
  destinationPath: string,
  maxBytes: number,
): Promise<void> {
  await pipeline(
    source as Readable,
    createByteLimitTransform(maxBytes, workbookLimitError),
    createWriteStream(destinationPath, { flags: "wx", mode: 0o600 }),
  );
}

async function readBoundedFile(
  filePath: string,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = streamChunkBuffer(chunk);
      if (!buffer) {
        callback(invalidStructureError());
        return;
      }
      total += buffer.length;
      if (total > maxBytes) {
        callback(workbookLimitError());
        return;
      }
      chunks.push(buffer);
      callback();
    },
  });

  await pipeline(createReadStream(filePath), limiter, new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  }));
  return Buffer.concat(chunks, total);
}

async function readFilePrefix(
  filePath: string,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of createReadStream(filePath, {
    start: 0,
    end: Math.max(0, maxBytes - 1),
  })) {
    const buffer = streamChunkBuffer(chunk);
    if (!buffer) {
      throw new AiqichaImportError(
        "INVALID_FILE_TYPE",
        "无法读取 .xlsx 文件签名",
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

function inputFileName(
  input: AiqichaWorkbookInput,
  options: AiqichaWorkbookSecurityOptions,
): string | null {
  if (typeof input === "string") return options.fileName ?? input;
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    return options.fileName ?? null;
  }
  return options.fileName ?? streamFileName(input);
}

function inputReadable(input: AiqichaWorkbookInput): NodeJS.ReadableStream {
  if (typeof input === "string") {
    return createReadStream(input, { highWaterMark: 64 * 1024 });
  }
  if (Buffer.isBuffer(input)) return Readable.from([input]);
  if (input instanceof Uint8Array) return Readable.from([Buffer.from(input)]);
  return input;
}

class WorkspaceHandle {
  private closed = false;

  constructor(
    readonly workspacePath: string,
    private readonly root: string,
  ) {}

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    const resolved = path.resolve(this.workspacePath);
    if (
      path.dirname(resolved) !== this.root ||
      !path.basename(resolved).startsWith("lawlink-aiqicha-")
    ) {
      return;
    }
    try {
      await rm(resolved, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
    } catch {
      // Cleanup is best-effort and must not leak filesystem paths.
    }
  }
}

interface WorkspaceContext {
  handle: WorkspaceHandle;
  workspacePath: string;
  inputPath: string;
  extractedPath: string;
}

async function createWorkspace(
  tempDirectory: string | undefined,
): Promise<WorkspaceContext> {
  const root = path.resolve(tempDirectory ?? tmpdir());
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const workspacePath = await mkdtemp(path.join(root, "lawlink-aiqicha-"));
    const handle = new WorkspaceHandle(workspacePath, root);
    try {
      const extractedPath = path.join(workspacePath, "extracted");
      await mkdir(extractedPath, { mode: 0o700 });
      return {
        handle,
        workspacePath,
        inputPath: path.join(workspacePath, "input.xlsx"),
        extractedPath,
      };
    } catch {
      await handle.close();
      throw new AiqichaImportError(
        "INVALID_FILE_TYPE",
        "无法创建安全工作目录",
      );
    }
  } catch (error) {
    if (error instanceof AiqichaImportError) throw error;
    throw new AiqichaImportError(
      "INVALID_FILE_TYPE",
      "无法创建安全工作目录",
    );
  }
}

function validateEntryPath(fileName: string): void {
  if (
    !fileName ||
    fileName.includes("\0") ||
    fileName.includes("\\") ||
    fileName.startsWith("/") ||
    /^[A-Za-z]:/.test(fileName)
  ) {
    throw invalidStructureError("ZIP entry 路径不安全");
  }
  const withoutTrailingSlash = fileName.endsWith("/")
    ? fileName.slice(0, -1)
    : fileName;
  const segments = withoutTrailingSlash.split("/");
  if (
    segments.length === 0 ||
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    )
  ) {
    throw invalidStructureError("ZIP entry 路径不安全");
  }
}

function isDocxOrMacroMarker(fileName: string): boolean {
  const normalized = fileName.toLowerCase();
  return (
    normalized === "word/document.xml" ||
    normalized.startsWith("word/") ||
    normalized === "xl/vbaproject.bin"
  );
}

async function consumeEntryStream(
  source: Readable,
  destinationPath: string | null,
  limits: AiqichaImportLimits,
  totals: { bytes: number },
): Promise<number> {
  let entryBytes = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = streamChunkBuffer(chunk);
      if (!buffer) {
        callback(invalidStructureError("ZIP entry 数据无效"));
        return;
      }
      entryBytes += buffer.length;
      totals.bytes += buffer.length;
      if (
        entryBytes > limits.maxEntryUncompressedBytes ||
        totals.bytes > limits.maxTotalUncompressedBytes
      ) {
        callback(workbookLimitError());
        return;
      }
      callback(null, buffer);
    },
  });
  const destination = destinationPath
    ? createWriteStream(destinationPath, { flags: "wx", mode: 0o600 })
    : new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      });

  await pipeline(source, meter, destination);
  return entryBytes;
}

function closeZipFile(zipfile: yauzl.ZipFile): Promise<void> {
  if (!zipfile.isOpen) return Promise.resolve();
  return new Promise((resolve) => {
    zipfile.once("close", () => resolve());
    zipfile.close();
  });
}

async function extractWorkbook(
  inputPath: string,
  extractedPath: string,
  limits: AiqichaImportLimits,
): Promise<ExtractedWorkbook> {
  const zipfile = await yauzl.openPromise(inputPath, {
    autoClose: false,
    decodeStrings: true,
    lazyEntries: true,
    strictFileNames: true,
    validateEntrySizes: false,
  });
  const files = new Map<string, string>();
  const seenNames = new Set<string>();
  const totals = { bytes: 0 };
  let entryCount = 0;

  try {
    for await (const entry of zipfile.eachEntry()) {
      entryCount += 1;
      if (entryCount > limits.maxEntries) {
        throw workbookLimitError();
      }

      validateEntryPath(entry.fileName);
      const normalizedName = entry.fileName.normalize("NFC").toLowerCase();
      if (seenNames.has(normalizedName)) {
        throw invalidStructureError("ZIP 包含重复 entry 名称");
      }
      seenNames.add(normalizedName);
      if (isDocxOrMacroMarker(entry.fileName)) {
        throw invalidStructureError("文件包含 DOCX 或宏工作簿标志");
      }
      if (!entry.canDecodeFileData()) {
        throw invalidStructureError("ZIP entry 使用不支持的压缩或加密格式");
      }

      const isDirectory = entry.fileName.endsWith("/");
      const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
      const fileType = unixMode & 0o170000;
      if (
        fileType !== 0 &&
        (isDirectory ? fileType !== 0o040000 : fileType !== 0o100000)
      ) {
        throw invalidStructureError(
          "ZIP 包含符号链接或特殊文件 mode",
        );
      }
      if (
        !isDirectory &&
        entry.uncompressedSize >= MIN_COMPRESSION_RATIO_CHECK_BYTES
      ) {
        const ratio =
          entry.compressedSize > 0
            ? entry.uncompressedSize / entry.compressedSize
            : Number.POSITIVE_INFINITY;
        if (ratio > limits.maxCompressionRatio) {
          throw workbookLimitError();
        }
      }

      const readStream = await zipfile.openReadStreamPromise(entry);
      const destinationPath = isDirectory
        ? null
        : path.join(
            extractedPath,
            `${String(entryCount).padStart(6, "0")}.blob`,
          );
      const actualBytes = await consumeEntryStream(
        readStream,
        destinationPath,
        limits,
        totals,
      );
      if (isDirectory) {
        if (actualBytes !== 0) {
          throw invalidStructureError("目录 entry 包含文件数据");
        }
        continue;
      }
      if (destinationPath) files.set(entry.fileName, destinationPath);
    }
  } catch (error) {
    if (error instanceof AiqichaImportError) throw error;
    throw invalidStructureError("ZIP entry 名称或数据无法安全解析");
  } finally {
    await closeZipFile(zipfile);
  }

  for (const required of REQUIRED_XLSX_PARTS) {
    if (!files.has(required)) {
      throw invalidStructureError("XLSX 缺少必要 OOXML 部件");
    }
  }

  return {
    entryCount,
    totalUncompressedBytes: totals.bytes,
    files,
  };
}

function parseStrictXml<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof AiqichaImportError) throw error;
    if (error instanceof StrictXmlError || error instanceof RangeError) {
      throw invalidXmlError();
    }
    throw invalidXmlError();
  }
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

function normalizePartPath(fileName: string): string | null {
  if (
    !fileName ||
    fileName.includes("\0") ||
    fileName.includes("\\") ||
    fileName.startsWith("/") ||
    /^[A-Za-z]:/.test(fileName)
  ) {
    return null;
  }
  const normalized = path.posix.normalize(fileName);
  if (
    normalized.startsWith("../") ||
    normalized === ".." ||
    normalized === "."
  ) {
    return null;
  }
  return normalized;
}

function resolveRelationshipTarget(
  basePart: string,
  target: string,
): string | null {
  if (target.startsWith("/")) {
    return normalizePartPath(target.slice(1));
  }
  const baseDirectory =
    basePart === "" ? "" : path.posix.dirname(basePart);
  return normalizePartPath(path.posix.join(baseDirectory, target));
}

async function resolvedWorkbookTarget(
  files: Map<string, string>,
  limits: AiqichaImportLimits,
): Promise<WorkbookTarget> {
  const maxXmlBytes = Math.min(
    limits.maxEntryUncompressedBytes,
    4 * 1024 * 1024,
  );
  const readXml = async (name: string): Promise<string> => {
    const filePath = files.get(name);
    if (!filePath) throw invalidStructureError();
    return (await readBoundedFile(filePath, maxXmlBytes)).toString("utf8");
  };

  const [contentTypesXml, rootRelsXml, workbookXml, workbookRelsXml] = await Promise.all(
    [
      readXml("[Content_Types].xml"),
      readXml("_rels/.rels"),
      readXml("xl/workbook.xml"),
      readXml("xl/_rels/workbook.xml.rels"),
    ],
  );

  const contentTypes = parseStrictXml(() =>
    parseContentTypeOverrides(contentTypesXml),
  );
  const rootRelationships = parseStrictXml(() =>
    parseRelationships(rootRelsXml),
  );
  const sheets = parseStrictXml(() => parseWorkbookSheets(workbookXml));
  const workbookRelationships = parseStrictXml(() =>
    parseRelationships(workbookRelsXml),
  );
  if (
    hasDuplicates(rootRelationships.map((relationship) => relationship.id)) ||
    hasDuplicates(
      workbookRelationships.map((relationship) => relationship.id),
    ) ||
    hasDuplicates(sheets.map((sheet) => sheet.sheetId)) ||
    hasDuplicates(sheets.map((sheet) => sheet.relationshipId)) ||
    hasDuplicates(sheets.map((sheet) => sheet.name)) ||
    hasDuplicates(contentTypes.map((override) => override.partName))
  ) {
    throw invalidStructureError("OOXML 包含重复 ID、sheetId 或 partName");
  }

  if (
    contentTypes.some((override) =>
      /wordprocessingml|macroEnabled/i.test(override.contentType),
    )
  ) {
    throw invalidStructureError("XLSX 内容类型包含 DOCX 或宏标志");
  }
  const workbookContentType = contentTypes.find(
    (override) =>
      override.partName.replace(/^\//, "") === "xl/workbook.xml",
  )?.contentType;
  if (workbookContentType !== WORKBOOK_CONTENT_TYPE) {
    throw invalidStructureError("XLSX 内容类型无效");
  }

  const officeDocuments = rootRelationships.filter(
    (relationship) =>
      relationship.type === OFFICE_DOCUMENT_RELATIONSHIP_TYPE,
  );
  if (
    officeDocuments.length !== 1 ||
    officeDocuments[0].targetMode === "External" ||
    !officeDocuments[0].target ||
    resolveRelationshipTarget("", officeDocuments[0].target) !==
      "xl/workbook.xml"
  ) {
    throw invalidStructureError("根关系未指向 xl/workbook.xml");
  }

  const firstSheet = sheets[0];
  if (firstSheet.name !== TARGET_SHEET_NAME) {
    throw invalidStructureError("第一张工作表名称或关系 ID 不符合固定模板");
  }

  const worksheetRelationship = workbookRelationships.find(
    (relationship) => relationship.id === firstSheet.relationshipId,
  );
  if (
    !worksheetRelationship ||
    worksheetRelationship.targetMode === "External" ||
    worksheetRelationship.type !== WORKSHEET_RELATIONSHIP_TYPE ||
    !worksheetRelationship.target
  ) {
    throw invalidStructureError("工作表关系无效");
  }

  const worksheetPath = resolveRelationshipTarget(
    "xl/workbook.xml",
    worksheetRelationship.target,
  );
  if (!worksheetPath || !files.has(worksheetPath)) {
    throw invalidStructureError("工作表关系 target 不存在或不安全");
  }

  const worksheetContentType = contentTypes.find(
    (override) =>
      override.partName.replace(/^\//, "") === worksheetPath,
  )?.contentType;
  if (worksheetContentType !== WORKSHEET_CONTENT_TYPE) {
    throw invalidStructureError("目标工作表 content type 无效");
  }

  return {
    worksheetName: firstSheet.name,
    worksheetPath,
  };
}

async function writeSafeWorkbook(
  workspacePath: string,
  files: Map<string, string>,
  targetWorksheetPath: string,
  limits: AiqichaImportLimits,
): Promise<string> {
  const safeWorkbookPath = path.join(workspacePath, "safe.xlsx");
  const zip = new YazlZipFile();
  const output = createWriteStream(safeWorkbookPath, {
    flags: "wx",
    mode: 0o600,
  });
  const completed = pipeline(
    zip.outputStream as Readable,
    createByteLimitTransform(
      limits.maxCompressedBytes,
      workbookLimitError,
    ),
    output,
  );
  try {
    const names = [
      ...SAFE_REPACK_ORDER.filter((name) => files.has(name)),
      targetWorksheetPath,
    ];
    const fixedTime = new Date("2000-01-01T00:00:00.000Z");
    for (const name of names) {
      const filePath = files.get(name);
      if (!filePath) throw invalidStructureError();
      zip.addFile(filePath, name, {
        compress: true,
        mtime: fixedTime,
        mode: 0o600,
      });
    }
    zip.end();
    await completed;
  } catch (error) {
    (zip.outputStream as Readable).destroy();
    output.destroy();
    await completed.catch(() => undefined);
    if (error instanceof AiqichaImportError) throw error;
    throw invalidStructureError("无法创建安全 XLSX 读取文件");
  }
  await chmod(safeWorkbookPath, 0o400);
  return safeWorkbookPath;
}

export async function openAiqichaWorkbook(
  input: AiqichaWorkbookInput,
  options: AiqichaWorkbookSecurityOptions = {},
): Promise<AiqichaWorkbookSession> {
  const limits = resolveAiqichaLimits(options.limits);
  assertXlsxMimeType(options.mimeType);
  const fileName = inputFileName(input, options);
  if (typeof input === "string") {
    assertXlsxExtension(input);
    assertXlsxExtension(options.fileName ?? null);
  } else if (
    !Buffer.isBuffer(input) &&
    !(input instanceof Uint8Array) &&
    !fileName
  ) {
    throw new AiqichaImportError(
      "UNSUPPORTED_FILE_TYPE",
      "文件流必须提供 .xlsx 文件名",
    );
  }
  if (typeof input !== "string") assertXlsxExtension(fileName);

  const workspace = await createWorkspace(options.tempDirectory);
  try {
    const source = inputReadable(input);
    try {
      await copySourceBounded(
        source as Readable,
        workspace.inputPath,
        limits.maxCompressedBytes,
      );
    } catch (error) {
      if (error instanceof AiqichaImportError) throw error;
      throw new AiqichaImportError(
        "INVALID_FILE_TYPE",
        "读取 .xlsx 输入失败",
      );
    }
    await chmod(workspace.inputPath, 0o400);
    assertZipSignature(await readFilePrefix(workspace.inputPath, 8));

    const extracted = await extractWorkbook(
      workspace.inputPath,
      workspace.extractedPath,
      limits,
    );
    const target = await resolvedWorkbookTarget(extracted.files, limits);
    const safeWorkbookPath = await writeSafeWorkbook(
      workspace.workspacePath,
      extracted.files,
      target.worksheetPath,
      limits,
    );

    return {
      safeWorkbookPath,
      targetWorksheetName: target.worksheetName,
      entryCount: extracted.entryCount,
      totalUncompressedBytes: extracted.totalUncompressedBytes,
      limits,
      close: () => workspace.handle.close(),
    };
  } catch (error) {
    await workspace.handle.close();
    if (error instanceof AiqichaImportError) throw error;
    throw new AiqichaImportError(
      "INVALID_FILE_TYPE",
      "无法安全准备 XLSX 工作簿",
    );
  }
}
