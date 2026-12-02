import {
  constants as fsConstants,
  createReadStream,
} from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  realpath,
  unlink,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import {
  blindEnterpriseUscc,
  normalizeEnterpriseIdentifierValue,
  sealEnterpriseIdentifier,
  sealEnterpriseUscc,
  type EnterpriseIdentifierType,
} from "@/lib/enterprise/contact-crypto";
import {
  normalizeEnterpriseName,
} from "@/lib/enterprise/normalize";
import { prisma } from "@/lib/prisma";
import { shDayKey } from "@/lib/ui/sh-time";
import {
  DEFAULT_AIQICHA_LIMITS,
  type AiqichaParseBatch,
  type AiqichaParsedRow,
  type AiqichaRowError,
} from "@/server/enterprise/parser";
import {
  parseAiqichaWorkbookBatches,
} from "@/server/enterprise/parser";
import {
  AIQICHA_COLUMNS,
  type AiqichaColumnKey,
} from "@/server/enterprise/import-schema";
import {
  upsertEnterpriseEmails,
  upsertEnterprisePhones,
  type EnterpriseContactConflict,
} from "@/server/enterprise/contact-storage";

const IMPORT_SCOPE = "enterprise-aiqicha";
const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const STORED_FILE_NAME = /^[0-9a-f]{64}\.xlsx$/;
const SAFE_REASON = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_PERSISTED_ISSUES = 500;
const MAX_RETURNED_ISSUES = 100;
const PROCESS_BATCH_SIZE = 500;
const TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 120_000,
} as const;

type ImportStatus = "PREVIEW" | "RUNNING" | "COMPLETED" | "FAILED";
type ImportOutcome = "INSERT" | "UPDATE" | "SKIP";
type ImportRootOptions = {
  importRoot?: string;
  tempDirectory?: string;
  db?: PrismaClient;
  now?: Date | (() => Date);
};

export type EnterpriseImportPreviewInput = ImportRootOptions & {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  importedById: string;
};

export type EnterpriseImportApplyInput = ImportRootOptions & {
  batchId: string;
};

export type SafeImportIssue = {
  row: number;
  column: number | null;
  header: string | null;
  reason: string;
};

type SafeImportConflict = Pick<
  EnterpriseContactConflict,
  "entity" | "reason" | "blindIndex" | "last4" | "storedAs"
>;

type ImportErrorSummary = {
  version: 1;
  issueCount: number;
  issues: SafeImportIssue[];
  omittedIssueCount: number;
  conflictCount: number;
  conflicts: SafeImportConflict[];
  infrastructureFailure: boolean;
};

export type EnterpriseImportSummary = {
  batchId: string;
  status: ImportStatus;
  fileName: string;
  fileSha256: string;
  totalRows: number;
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  failedRows: number;
  startedAt: Date | null;
  completedAt: Date | null;
  issues: SafeImportIssue[];
  issueCount: number;
  conflicts: SafeImportConflict[];
  conflictCount: number;
  reused: boolean;
};

export function importFingerprint(value: unknown): string {
  return createHash("sha256")
    .update(stableStringify(value))
    .digest("hex");
}

function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalValue(value, new Set()));
}

function canonicalValue(value: unknown, stack: Set<object>): unknown {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ActionError("企业导入指纹包含非有限数字");
    }
    return value;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => canonicalValue(item, stack));
  }
  if (typeof value === "object") {
    if (stack.has(value)) {
      throw new ActionError("企业导入指纹不能包含循环引用");
    }
    stack.add(value);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) {
        result[key] = canonicalValue(child, stack);
      }
    }
    stack.delete(value);
    return result;
  }
  throw new ActionError("企业导入指纹包含不支持的值");
}

export function classifyImportRecord(input: {
  incomingUscc: string;
  existingEnterpriseId: string | null;
  incomingFingerprint?: string | null;
  existingFingerprint?: string | null;
}): ImportOutcome {
  if (
    input.existingEnterpriseId &&
    input.incomingFingerprint &&
    input.existingFingerprint &&
    input.incomingFingerprint === input.existingFingerprint
  ) {
    return "SKIP";
  }
  return input.existingEnterpriseId ? "UPDATE" : "INSERT";
}

export function redactImportIssue(
  input: Record<string, unknown>,
): SafeImportIssue {
  const row =
    Number.isSafeInteger(input.row) && Number(input.row) > 0
      ? Number(input.row)
      : 0;
  const column =
    Number.isSafeInteger(input.column) && Number(input.column) > 0
      ? Number(input.column)
      : null;
  const rawHeader =
    typeof input.header === "string" ? input.header : null;
  const header =
    rawHeader &&
    AIQICHA_COLUMNS.some((item) => item.header === rawHeader)
      ? rawHeader
      : null;
  const reason =
    typeof input.reason === "string" && SAFE_REASON.test(input.reason)
      ? input.reason
      : "IMPORT_ERROR";
  return { row, column, header, reason };
}

function resolveImportRoot(importRoot: string | undefined): string {
  const configured = importRoot ?? process.env.APP_IMPORT_DIR;
  if (!configured?.trim()) {
    throw new ActionError("APP_IMPORT_DIR 未配置，企业导入目录不可用");
  }
  return path.resolve(configured);
}

function nowFrom(options: Pick<ImportRootOptions, "now">): Date {
  if (options.now instanceof Date) return options.now;
  return options.now ? options.now() : new Date();
}

function safeStoragePath(storagePath: string): string[] {
  if (
    !storagePath ||
    storagePath.includes("\0") ||
    storagePath.includes("\\") ||
    path.posix.isAbsolute(storagePath) ||
    path.posix.normalize(storagePath) !== storagePath
  ) {
    throw new ActionError("企业导入文件路径非法");
  }
  const segments = storagePath.split("/");
  if (
    segments.length !== 3 ||
    segments[0] !== IMPORT_SCOPE ||
    !/^\d{6}$/.test(segments[1] ?? "") ||
    !STORED_FILE_NAME.test(segments[2] ?? "") ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new ActionError("企业导入文件路径超出允许目录");
  }
  return segments;
}

function pathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

export async function resolveEnterpriseImportFile(input: {
  importRoot: string;
  storagePath: string;
  mustExist: boolean;
}): Promise<string> {
  const segments = safeStoragePath(input.storagePath);
  const root = path.resolve(input.importRoot);
  const target = path.resolve(root, ...segments);
  if (!pathInside(root, target)) {
    throw new ActionError("企业导入文件路径偏离 APP_IMPORT_DIR");
  }
  if (!input.mustExist) return target;

  const [rootMetadata, targetMetadata] = await Promise.all([
    lstat(root),
    lstat(target),
  ]);
  if (
    rootMetadata.isSymbolicLink() ||
    !rootMetadata.isDirectory() ||
    targetMetadata.isSymbolicLink() ||
    !targetMetadata.isFile()
  ) {
    throw new ActionError("企业导入文件不是允许的普通文件");
  }
  const [realRoot, realTarget] = await Promise.all([
    realpath(root),
    realpath(target),
  ]);
  if (!pathInside(realRoot, realTarget)) {
    throw new ActionError("企业导入文件真实路径超出允许目录");
  }
  return target;
}

async function ensurePrivateDirectory(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const metadata = await lstat(directory);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new ActionError("企业导入目录必须是普通目录");
  }
  await chmod(directory, 0o700);
  return realpath(directory);
}

async function ensureImportRoot(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const metadata = await lstat(directory);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new ActionError("APP_IMPORT_DIR 必须是普通目录");
  }
  return realpath(directory);
}

async function sha256Buffer(bytes: Uint8Array): Promise<string> {
  return createHash("sha256").update(bytes).digest("hex");
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

function sanitizeFileName(fileName: string): string {
  const base = path
    .basename(fileName.replaceAll("\\", "/"))
    .replace(/\p{Cc}/gu, "")
    .trim();
  const safe = (base || "enterprise-aiqicha.xlsx").slice(0, 180);
  if (path.extname(safe).toLowerCase() !== ".xlsx") {
    throw new ActionError("仅支持 .xlsx 格式的爱企查导出文件");
  }
  return safe;
}

function validateMimeType(mimeType: string): void {
  if (
    mimeType.split(";", 1)[0].trim().toLowerCase() !== XLSX_MIME_TYPE
  ) {
    throw new ActionError("文件 MIME 类型不是标准 XLSX 工作簿");
  }
}

async function writeStoredImportFile(input: {
  importRoot: string;
  bytes: Uint8Array;
  fileSha256: string;
  now: Date;
}): Promise<string> {
  const root = resolveImportRoot(input.importRoot);
  await ensureImportRoot(root);
  const scopeDirectory = await ensurePrivateDirectory(
    path.join(root, IMPORT_SCOPE),
  );
  const month = shDayKey(input.now).slice(0, 7).replace("-", "");
  const monthDirectory = await ensurePrivateDirectory(
    path.join(scopeDirectory, month),
  );
  const target = path.join(monthDirectory, `${input.fileSha256}.xlsx`);
  const relativePath = path.posix.join(
    IMPORT_SCOPE,
    month,
    `${input.fileSha256}.xlsx`,
  );
  const metadata = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (metadata) {
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new ActionError("企业导入源文件不是允许的普通文件");
    }
    if ((await sha256File(target)) !== input.fileSha256) {
      throw new ActionError("企业导入源文件校验失败");
    }
    await chmod(target, 0o600);
    return relativePath;
  }

  const tempPath = path.join(
    monthDirectory,
    `.${input.fileSha256}.${randomUUID()}.tmp`,
  );
  const handle = await open(tempPath, "wx", 0o600);
  try {
    await handle.writeFile(Buffer.from(input.bytes));
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    try {
      try {
        await link(tempPath, target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          code !== "EPERM" &&
          code !== "EACCES" &&
          code !== "ENOSYS" &&
          code !== "EBADF"
        ) {
          throw error;
        }
        await copyFile(tempPath, target, fsConstants.COPYFILE_EXCL);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const concurrentMetadata = await lstat(target);
      if (
        concurrentMetadata.isSymbolicLink() ||
        !concurrentMetadata.isFile()
      ) {
        throw new ActionError("企业导入源文件不是允许的普通文件");
      }
      if ((await sha256File(target)) !== input.fileSha256) {
        throw new ActionError("企业导入源文件校验失败");
      }
    }
    await chmod(target, 0o600);
    return relativePath;
  } finally {
    await unlink(tempPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

function emptyErrorSummary(): ImportErrorSummary {
  return {
    version: 1,
    issueCount: 0,
    issues: [],
    omittedIssueCount: 0,
    conflictCount: 0,
    conflicts: [],
    infrastructureFailure: false,
  };
}

function readErrorSummary(value: unknown): ImportErrorSummary {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return emptyErrorSummary();
  }
  const row = value as Record<string, unknown>;
  const issues = Array.isArray(row.issues)
    ? row.issues
        .filter((item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
        )
        .slice(0, MAX_PERSISTED_ISSUES)
        .map(redactImportIssue)
    : [];
  const conflicts = Array.isArray(row.conflicts)
    ? row.conflicts
        .filter((item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
        )
        .map((item) => ({
          entity: item.entity === "EMAIL" ? "EMAIL" as const : "PHONE" as const,
          reason:
            item.reason === "MANUAL_RECORD_PRESERVED"
              ? "MANUAL_RECORD_PRESERVED" as const
              : "MANUAL_PRIMARY_WINS" as const,
          blindIndex:
            typeof item.blindIndex === "string" ? item.blindIndex : "",
          last4: typeof item.last4 === "string" ? item.last4 : "",
          storedAs: "OTHER" as const,
        }))
        .slice(0, MAX_PERSISTED_ISSUES)
    : [];
  return {
    version: 1,
    issueCount:
      Number.isSafeInteger(row.issueCount) && Number(row.issueCount) >= 0
        ? Number(row.issueCount)
        : issues.length,
    issues,
    omittedIssueCount:
      Number.isSafeInteger(row.omittedIssueCount) &&
      Number(row.omittedIssueCount) >= 0
        ? Number(row.omittedIssueCount)
        : 0,
    conflictCount:
      Number.isSafeInteger(row.conflictCount) &&
      Number(row.conflictCount) >= 0
        ? Number(row.conflictCount)
        : conflicts.length,
    conflicts,
    infrastructureFailure: row.infrastructureFailure === true,
  };
}

function appendIssues(
  current: ImportErrorSummary,
  issues: readonly SafeImportIssue[],
  conflicts: readonly SafeImportConflict[] = [],
  infrastructureFailure = false,
): ImportErrorSummary {
  const combinedIssues = [...current.issues];
  const combinedConflicts = [...current.conflicts];
  let omittedIssueCount = current.omittedIssueCount;
  for (const issue of issues) {
    if (combinedIssues.length < MAX_PERSISTED_ISSUES) {
      combinedIssues.push(redactImportIssue(issue));
    } else {
      omittedIssueCount += 1;
    }
  }
  for (const conflict of conflicts) {
    if (combinedConflicts.length < MAX_PERSISTED_ISSUES) {
      combinedConflicts.push(conflict);
    }
  }

  return {
    version: 1,
    issueCount: current.issueCount + issues.length,
    issues: combinedIssues,
    omittedIssueCount,
    conflictCount: current.conflictCount + conflicts.length,
    conflicts: combinedConflicts,
    infrastructureFailure:
      current.infrastructureFailure || infrastructureFailure,
  };
}

function aiqichaIssue(error: AiqichaRowError): SafeImportIssue {
  return redactImportIssue({
    row: error.row,
    column: error.column,
    header: error.header,
    reason: error.reason,
  });
}

function columnIssue(
  row: number,
  key: AiqichaColumnKey,
  reason: string,
): SafeImportIssue {
  const index = AIQICHA_COLUMNS.findIndex((column) => column.key === key);
  return redactImportIssue({
    row,
    column: index + 1,
    header: AIQICHA_COLUMNS[index]?.header ?? null,
    reason,
  });
}

function identifierIssues(row: AiqichaParsedRow): SafeImportIssue[] {
  const issues: SafeImportIssue[] = [];
  const fields: Array<[AiqichaColumnKey, string | null]> = [
    ["taxpayerId", row.taxpayerId],
    ["registrationNumber", row.registrationNumber],
    ["organizationCode", row.organizationCode],
  ];
  for (const [key, value] of fields) {
    if (value && !normalizeEnterpriseIdentifierValue(value)) {
      issues.push(columnIssue(row.sourceRow, key, "INVALID_IDENTIFIER"));
    }
  }
  return issues;
}

function capitalRangeIssues(row: AiqichaParsedRow): SafeImportIssue[] {
  const issues: SafeImportIssue[] = [];
  const fields: Array<[AiqichaColumnKey, string | null]> = [
    ["registeredCapital", row.registeredCapitalAmount],
    ["paidCapital", row.paidCapitalAmount],
  ];
  for (const [key, value] of fields) {
    const integerDigits = value?.split(".", 1)[0].replace(/^0+/, "") ?? "";
    if (integerDigits.length > 20) {
      issues.push(columnIssue(row.sourceRow, key, "CAPITAL_OUT_OF_RANGE"));
    }
  }
  return issues;
}

type PreparedParsedBatch = {
  candidates: AiqichaParsedRow[];
  failedRows: number;
  skippedRows: number;
  issues: SafeImportIssue[];
};

function prepareParsedBatch(
  batch: AiqichaParseBatch,
  seenUscc: Set<string>,
): PreparedParsedBatch {
  const errorsByRow = new Map<number, AiqichaRowError[]>();
  for (const error of batch.errors) {
    const current = errorsByRow.get(error.row) ?? [];
    current.push(error);
    errorsByRow.set(error.row, current);
  }

  const candidates: AiqichaParsedRow[] = [];
  const issues: SafeImportIssue[] = [];
  let failedRows = 0;
  let skippedRows = 0;

  for (const row of batch.rows) {
    const rowErrors = errorsByRow.get(row.sourceRow) ?? [];
    const rowIdentifierIssues = identifierIssues(row);
    const rowCapitalIssues = capitalRangeIssues(row);
    issues.push(...rowErrors.map(aiqichaIssue));
    issues.push(...rowIdentifierIssues);
    issues.push(...rowCapitalIssues);

    if (
      !row.normalizedName ||
      !row.unifiedSocialCreditCode ||
      rowErrors.length > 0 ||
      rowIdentifierIssues.length > 0 ||
      rowCapitalIssues.length > 0
    ) {
      failedRows += 1;
      continue;
    }

    const uscc = row.unifiedSocialCreditCode!;
    if (seenUscc.has(uscc)) {
      skippedRows += 1;
      issues.push(columnIssue(row.sourceRow, "uscc", "DUPLICATE_USCC"));
      continue;
    }
    seenUscc.add(uscc);
    candidates.push(row);
  }

  return { candidates, failedRows, skippedRows, issues };
}

function issueResult(summary: ImportErrorSummary): Pick<
  EnterpriseImportSummary,
  "issues" | "issueCount" | "conflicts" | "conflictCount"
> {
  return {
    issues: summary.issues.slice(0, MAX_RETURNED_ISSUES),
    issueCount: summary.issueCount,
    conflicts: summary.conflicts.slice(0, MAX_RETURNED_ISSUES),
    conflictCount: summary.conflictCount,
  };
}

function batchSummary(
  batch: {
    id: string;
    status: ImportStatus;
    fileName: string;
    fileSha256: string;
    totalRows: number;
    insertedRows: number;
    updatedRows: number;
    skippedRows: number;
    failedRows: number;
    errorSummary: unknown;
    startedAt: Date | null;
    completedAt: Date | null;
  },
  reused: boolean,
): EnterpriseImportSummary {
  const summary = readErrorSummary(batch.errorSummary);
  return {
    batchId: batch.id,
    status: batch.status,
    fileName: batch.fileName,
    fileSha256: batch.fileSha256,
    totalRows: batch.totalRows,
    insertedRows: batch.insertedRows,
    updatedRows: batch.updatedRows,
    skippedRows: batch.skippedRows,
    failedRows: batch.failedRows,
    startedAt: batch.startedAt,
    completedAt: batch.completedAt,
    ...issueResult(summary),
    reused,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError
      ? error.code === "P2002"
      : Boolean(
          error &&
            typeof error === "object" &&
            (error as { code?: unknown }).code === "P2002",
        )
  );
}

export async function previewEnterpriseImport(
  input: EnterpriseImportPreviewInput,
): Promise<EnterpriseImportSummary> {
  if (!input.importedById) throw new ActionError("缺少导入操作人");
  const fileName = sanitizeFileName(input.fileName);
  validateMimeType(input.mimeType);
  if (input.bytes.byteLength > DEFAULT_AIQICHA_LIMITS.maxCompressedBytes) {
    throw new ActionError("工作簿超过允许的安全处理大小");
  }

  const db = input.db ?? prisma;
  const now = nowFrom(input);
  const fileSha256 = await sha256Buffer(input.bytes);
  const existing = await db.enterpriseImportBatch.findUnique({
    where: { fileSha256 },
  });
  if (existing) return batchSummary(existing, true);

  const storagePath = await writeStoredImportFile({
    importRoot: resolveImportRoot(input.importRoot),
    bytes: input.bytes,
    fileSha256,
    now,
  });
  const storedFile = await resolveEnterpriseImportFile({
    importRoot: resolveImportRoot(input.importRoot),
    storagePath,
    mustExist: true,
  });

  let totalRows = 0;
  let insertedRows = 0;
  let updatedRows = 0;
  let skippedRows = 0;
  let failedRows = 0;
  let summary = emptyErrorSummary();
  const seenUscc = new Set<string>();

  for await (const batch of parseAiqichaWorkbookBatches(storedFile, {
    fileName,
    mimeType: input.mimeType,
    tempDirectory: input.tempDirectory,
    batchSize: PROCESS_BATCH_SIZE,
  })) {
    totalRows += batch.rows.length;
    const prepared = prepareParsedBatch(batch, seenUscc);
    failedRows += prepared.failedRows;
    skippedRows += prepared.skippedRows;
    summary = appendIssues(summary, prepared.issues);
    if (prepared.candidates.length === 0) continue;

    const existingRows = await db.enterpriseArchive.findMany({
      where: {
        unifiedSocialCreditCodeBlind: {
          in: prepared.candidates.map((row) =>
            blindEnterpriseUscc(row.unifiedSocialCreditCode!),
          ),
        },
      },
      select: { id: true, unifiedSocialCreditCodeBlind: true },
    });
    const existingByBlind = new Map(
      existingRows.map((row) => [row.unifiedSocialCreditCodeBlind, row.id]),
    );
    for (const row of prepared.candidates) {
      if (
        classifyImportRecord({
          incomingUscc: row.unifiedSocialCreditCode!,
          existingEnterpriseId:
            existingByBlind.get(
              blindEnterpriseUscc(row.unifiedSocialCreditCode!),
            ) ?? null,
        }) === "UPDATE"
      ) {
        updatedRows += 1;
      } else {
        insertedRows += 1;
      }
    }
  }

  try {
    const created = await db.enterpriseImportBatch.create({
      data: {
        fileName,
        fileSha256,
        storagePath,
        importedById: input.importedById,
        status: "PREVIEW",
        totalRows,
        insertedRows,
        updatedRows,
        skippedRows,
        failedRows,
        errorSummary: summary as Prisma.InputJsonValue,
      },
    });
    return batchSummary(created, false);
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const concurrent = await db.enterpriseImportBatch.findUnique({
      where: { fileSha256 },
    });
    if (!concurrent) throw new ActionError("企业导入批次创建冲突");
    return batchSummary(concurrent, true);
  }
}

async function claimBatch(
  db: PrismaClient,
  batchId: string,
  now: Date,
): Promise<EnterpriseImportSummary> {
  const claimed = await db.enterpriseImportBatch.updateMany({
    where: {
      id: batchId,
      status: { in: ["PREVIEW", "FAILED"] },
    },
    data: {
      status: "RUNNING",
      startedAt: now,
      completedAt: null,
      insertedRows: 0,
      updatedRows: 0,
      skippedRows: 0,
      failedRows: 0,
      errorSummary: emptyErrorSummary() as Prisma.InputJsonValue,
    },
  });
  const current = await db.enterpriseImportBatch.findUnique({
    where: { id: batchId },
  });
  if (!current) throw new ActionError("企业导入批次不存在");
  if (claimed.count === 1) return batchSummary(current, false);
  if (current.status === "COMPLETED") return batchSummary(current, true);
  if (current.status === "RUNNING") {
    throw new ActionError("企业导入批次正在处理中，请勿重复确认");
  }
  throw new ActionError("企业导入批次当前状态不可确认");
}

async function markBatchFailed(
  db: PrismaClient,
  batchId: string,
  failedRows: number,
  issue: SafeImportIssue,
  now: Date,
): Promise<void> {
  const current = await db.enterpriseImportBatch.findUnique({
    where: { id: batchId },
    select: { errorSummary: true },
  });
  const summary = appendIssues(
    readErrorSummary(current?.errorSummary),
    [issue],
    [],
    true,
  );
  await db.enterpriseImportBatch.updateMany({
    where: { id: batchId, status: "RUNNING" },
    data: {
      status: "FAILED",
      failedRows: { increment: failedRows },
      completedAt: now,
      errorSummary: summary as Prisma.InputJsonValue,
    },
  });
}

function identifierSpecs(row: AiqichaParsedRow): Array<{
  type: EnterpriseIdentifierType;
  value: string;
}> {
  const values: Array<[EnterpriseIdentifierType, string | null]> = [
    ["TAXPAYER_ID", row.taxpayerId],
    ["REGISTRATION_NUMBER", row.registrationNumber],
    ["ORGANIZATION_CODE", row.organizationCode],
  ];
  return values.flatMap(([type, raw]) => {
    if (!raw) return [];
    const value = normalizeEnterpriseIdentifierValue(raw);
    return value ? [{ type, value }] : [];
  });
}

async function replaceFormerNames(
  tx: Prisma.TransactionClient,
  input: {
    enterpriseId: string;
    row: AiqichaParsedRow;
    priorName: string | null;
    batchId: string;
  },
): Promise<void> {
  const desired = new Map<
    string,
    { name: string; sourceRowNumber: number }
  >();
  const addName = (name: string | null, sourceRowNumber: number) => {
    const normalized = normalizeEnterpriseName(name);
    if (!normalized || normalized === input.row.normalizedName) return;
    desired.set(normalized, {
      name: name!.trim(),
      sourceRowNumber,
    });
  };
  for (const formerName of input.row.formerNames) {
    addName(formerName, input.row.sourceRow);
  }
  if (
    input.priorName &&
    normalizeEnterpriseName(input.priorName) !== input.row.normalizedName
  ) {
    addName(input.priorName, input.row.sourceRow);
  }

  const existing = await tx.enterpriseFormerName.findMany({
    where: { enterpriseId: input.enterpriseId },
    select: {
      id: true,
      normalizedName: true,
      isSourceManaged: true,
    },
  });
  const existingByNormalized = new Map(
    existing.map((row) => [row.normalizedName, row]),
  );

  for (const row of existing) {
    if (row.isSourceManaged && !desired.has(row.normalizedName)) {
      const deleted = await tx.enterpriseFormerName.deleteMany({
        where: {
          id: row.id,
          enterpriseId: input.enterpriseId,
          isSourceManaged: true,
        },
      });
      if (deleted.count !== 1) {
        throw new ActionError("企业曾用名已被修改，请重试导入");
      }
    }
  }

  for (const [normalizedName, value] of desired) {
    const current = existingByNormalized.get(normalizedName);
    if (current && !current.isSourceManaged) continue;
    if (current) {
      const updated = await tx.enterpriseFormerName.updateMany({
        where: {
          id: current.id,
          enterpriseId: input.enterpriseId,
          isSourceManaged: true,
        },
        data: {
          name: value.name,
          sourceBatchId: input.batchId,
          sourceRowNumber: value.sourceRowNumber,
        },
      });
      if (updated.count !== 1) {
        throw new ActionError("企业曾用名已被修改，请重试导入");
      }
    } else {
      await tx.enterpriseFormerName.create({
        data: {
          enterpriseId: input.enterpriseId,
          name: value.name,
          normalizedName,
          sourceBatchId: input.batchId,
          isSourceManaged: true,
          sourceRowNumber: value.sourceRowNumber,
        },
      });
    }
  }
}

async function replaceIdentifiers(
  tx: Prisma.TransactionClient,
  input: {
    enterpriseId: string;
    row: AiqichaParsedRow;
    batchId: string;
  },
): Promise<void> {
  const desired = identifierSpecs(input.row).map((item) => ({
    ...item,
    sealed: sealEnterpriseIdentifier(item.type, item.value),
  }));
  const desiredBlindIndexes = new Set(
    desired.map((item) => item.sealed.blindIndex),
  );
  const existing = await tx.enterpriseIdentifier.findMany({
    where: { enterpriseId: input.enterpriseId },
    select: {
      id: true,
      blindIndex: true,
      isSourceManaged: true,
    },
  });
  const existingByBlind = new Map(
    existing.map((row) => [row.blindIndex, row]),
  );

  for (const row of existing) {
    if (row.isSourceManaged && !desiredBlindIndexes.has(row.blindIndex)) {
      const deleted = await tx.enterpriseIdentifier.deleteMany({
        where: {
          id: row.id,
          enterpriseId: input.enterpriseId,
          isSourceManaged: true,
        },
      });
      if (deleted.count !== 1) {
        throw new ActionError("企业编号已被修改，请重试导入");
      }
    }
  }

  for (const item of desired) {
    const current = existingByBlind.get(item.sealed.blindIndex);
    if (current && !current.isSourceManaged) continue;
    if (current) {
      const updated = await tx.enterpriseIdentifier.updateMany({
        where: {
          id: current.id,
          enterpriseId: input.enterpriseId,
          isSourceManaged: true,
        },
        data: {
          type: item.type,
          label: null,
          encryptedValue: item.sealed.encryptedValue,
          last4: item.sealed.last4,
          sourceBatchId: input.batchId,
          sourceRowNumber: input.row.sourceRow,
        },
      });
      if (updated.count !== 1) {
        throw new ActionError("企业编号已被修改，请重试导入");
      }
    } else {
      await tx.enterpriseIdentifier.create({
        data: {
          enterpriseId: input.enterpriseId,
          type: item.type,
          label: null,
          encryptedValue: item.sealed.encryptedValue,
          blindIndex: item.sealed.blindIndex,
          last4: item.sealed.last4,
          sourceBatchId: input.batchId,
          isSourceManaged: true,
          sourceRowNumber: input.row.sourceRow,
        },
      });
    }
  }
}

type RowWriteResult = {
  outcome: Exclude<ImportOutcome, "SKIP">;
  conflicts: SafeImportConflict[];
};

async function writeParsedRow(
  tx: Prisma.TransactionClient,
  input: {
    row: AiqichaParsedRow;
    batchId: string;
    fileSha256: string;
    now: Date;
  },
): Promise<RowWriteResult> {
  const uscc = input.row.unifiedSocialCreditCode!;
  const blindUscc = blindEnterpriseUscc(uscc);
  const sealedUscc = sealEnterpriseUscc(uscc);
  const existing = await tx.enterpriseArchive.findUnique({
    where: { unifiedSocialCreditCodeBlind: blindUscc },
    select: { id: true, name: true },
  });
  const archiveData = {
    name: input.row.name!,
    normalizedName: input.row.normalizedName!,
    unifiedSocialCreditCodeEncrypted: sealedUscc.encryptedValue,
    unifiedSocialCreditCodeBlind: sealedUscc.blindIndex,
    unifiedSocialCreditCodeLast4: sealedUscc.last4,
    legalRepresentative: input.row.legalRepresentative,
    normalizedLegalRepresentative:
      input.row.normalizedLegalRepresentative,
    registrationStatus: input.row.registrationStatus,
    enterpriseType: input.row.enterpriseType,
    registeredCapitalRaw: input.row.registeredCapitalRaw,
    registeredCapitalAmount: input.row.registeredCapitalAmount
      ? new Prisma.Decimal(input.row.registeredCapitalAmount)
      : null,
    registeredCapitalCurrency: input.row.registeredCapitalCurrency,
    registeredCapitalUnit: input.row.registeredCapitalUnit,
    paidCapitalRaw: input.row.paidCapitalRaw,
    paidCapitalAmount: input.row.paidCapitalAmount
      ? new Prisma.Decimal(input.row.paidCapitalAmount)
      : null,
    paidCapitalCurrency: input.row.paidCapitalCurrency,
    paidCapitalUnit: input.row.paidCapitalUnit,
    establishedAt: input.row.establishedAt,
    approvedAt: input.row.approvedAt,
    businessTermRaw: input.row.businessTermRaw,
    province: input.row.province,
    city: input.row.city,
    district: input.row.district,
    registeredAddress: input.row.registeredAddress,
    annualReportAddress: input.row.annualReportAddress,
    industry: input.row.industry,
    insuredCount: input.row.insuredCount,
    website: input.row.website,
    businessScope: input.row.businessScope,
    sourceType: "AIQICHA_ENTERPRISE_EXPORT" as const,
    sourceBatchId: input.batchId,
    sourceFileSha256: input.fileSha256,
    sourceRowNumber: input.row.sourceRow,
    lastImportedAt: input.now,
  };
  const archive = await tx.enterpriseArchive.upsert({
    where: { unifiedSocialCreditCodeBlind: blindUscc },
    create: archiveData,
    update: archiveData,
    select: { id: true },
  });

  const phoneResult = await upsertEnterprisePhones(
    tx,
    archive.id,
    input.row.phones,
    {
      primary: input.row.primaryPhone,
      replaceSourceManaged: true,
      sourceRowNumber: input.row.sourceRow,
    },
  );
  const emailResult = await upsertEnterpriseEmails(
    tx,
    archive.id,
    input.row.emails,
    {
      primary: input.row.primaryEmail,
      replaceSourceManaged: true,
      sourceRowNumber: input.row.sourceRow,
    },
  );
  await replaceFormerNames(tx, {
    enterpriseId: archive.id,
    row: input.row,
    priorName: existing?.name ?? null,
    batchId: input.batchId,
  });
  await replaceIdentifiers(tx, {
    enterpriseId: archive.id,
    row: input.row,
    batchId: input.batchId,
  });

  return {
    outcome: existing ? "UPDATE" : "INSERT",
    conflicts: [
      ...phoneResult.conflicts,
      ...emailResult.conflicts,
    ],
  };
}

async function appendBatchResults(
  tx: Prisma.TransactionClient,
  input: {
    batchId: string;
    insertedRows: number;
    updatedRows: number;
    skippedRows: number;
    failedRows: number;
    issues: SafeImportIssue[];
    conflicts: SafeImportConflict[];
  },
): Promise<void> {
  const current = await tx.enterpriseImportBatch.findUniqueOrThrow({
    where: { id: input.batchId },
    select: { errorSummary: true },
  });
  const summary = appendIssues(
    readErrorSummary(current.errorSummary),
    input.issues,
    input.conflicts,
  );
  await tx.enterpriseImportBatch.update({
    where: { id: input.batchId },
    data: {
      insertedRows: { increment: input.insertedRows },
      updatedRows: { increment: input.updatedRows },
      skippedRows: { increment: input.skippedRows },
      failedRows: { increment: input.failedRows },
      errorSummary: summary as Prisma.InputJsonValue,
    },
  });
}

export async function applyEnterpriseImport(
  input: EnterpriseImportApplyInput,
): Promise<EnterpriseImportSummary> {
  if (!input.batchId) throw new ActionError("请选择企业导入批次");
  const db = input.db ?? prisma;
  const now = nowFrom(input);
  const claimed = await claimBatch(db, input.batchId, now);
  if (claimed.status === "COMPLETED") return claimed;

  let storedFile: string;
  let storedFileName: string;
  try {
    const batch = await db.enterpriseImportBatch.findUniqueOrThrow({
      where: { id: input.batchId },
      select: { storagePath: true, fileSha256: true, fileName: true },
    });
    storedFileName = batch.fileName;
    storedFile = await resolveEnterpriseImportFile({
      importRoot: resolveImportRoot(input.importRoot),
      storagePath: batch.storagePath,
      mustExist: true,
    });
    if ((await sha256File(storedFile)) !== batch.fileSha256) {
      throw new ActionError("企业导入源文件哈希不一致");
    }
  } catch {
    await markBatchFailed(
      db,
      input.batchId,
      claimed.totalRows,
      redactImportIssue({
        row: 0,
        column: null,
        header: null,
        reason: "SOURCE_FILE_INVALID",
      }),
      nowFrom(input),
    );
    const failed = await db.enterpriseImportBatch.findUniqueOrThrow({
      where: { id: input.batchId },
    });
    return batchSummary(failed, false);
  }

  const seenUscc = new Set<string>();
  try {
    for await (const batch of parseAiqichaWorkbookBatches(storedFile, {
      fileName: storedFileName,
      mimeType: XLSX_MIME_TYPE,
      tempDirectory: input.tempDirectory,
      batchSize: PROCESS_BATCH_SIZE,
    })) {
      const prepared = prepareParsedBatch(batch, seenUscc);
      try {
        await db.$transaction(
          async (tx) => {
            let insertedRows = 0;
            let updatedRows = 0;
            const conflicts: SafeImportConflict[] = [];
            for (const row of prepared.candidates) {
              const result = await writeParsedRow(tx, {
                row,
                batchId: input.batchId,
                fileSha256: claimed.fileSha256,
                now,
              });
              if (result.outcome === "INSERT") insertedRows += 1;
              else updatedRows += 1;
              conflicts.push(...result.conflicts);
            }
            await appendBatchResults(tx, {
              batchId: input.batchId,
              insertedRows,
              updatedRows,
              skippedRows: prepared.skippedRows,
              failedRows: prepared.failedRows,
              issues: prepared.issues,
              conflicts,
            });
          },
          TRANSACTION_OPTIONS,
        );
      } catch {
        await markBatchFailed(
          db,
          input.batchId,
          batch.rows.length,
          redactImportIssue({
            row: batch.rows[0]?.sourceRow ?? 0,
            column: null,
            header: null,
            reason: "BATCH_ROLLBACK",
          }),
          nowFrom(input),
        );
        const failed = await db.enterpriseImportBatch.findUniqueOrThrow({
          where: { id: input.batchId },
        });
        return batchSummary(failed, false);
      }
    }
  } catch {
    await markBatchFailed(
      db,
      input.batchId,
      0,
      redactImportIssue({
        row: 0,
        column: null,
        header: null,
        reason: "PARSE_FAILED",
      }),
      nowFrom(input),
    );
    const failed = await db.enterpriseImportBatch.findUniqueOrThrow({
      where: { id: input.batchId },
    });
    return batchSummary(failed, false);
  }

  const completed = await db.enterpriseImportBatch.updateMany({
    where: { id: input.batchId, status: "RUNNING" },
    data: {
      status: "COMPLETED",
      completedAt: nowFrom(input),
    },
  });
  if (completed.count !== 1) {
    throw new ActionError("企业导入批次状态已变化");
  }
  const finalBatch = await db.enterpriseImportBatch.findUniqueOrThrow({
    where: { id: input.batchId },
  });
  return batchSummary(finalBatch, false);
}
