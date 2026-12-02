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
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type {
  EnterpriseImportRowStatus,
  PrismaClient,
} from "@prisma/client";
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
const DEFAULT_LEASE_DURATION_MS = 5 * 60_000;
const WORK_DIRECTORY = ".work";
const TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 120_000,
} as const;

type ImportStatus = "PREVIEW" | "RUNNING" | "COMPLETED" | "FAILED";
type ImportOutcome = "INSERT" | "UPDATE";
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
  leaseDurationMs?: number;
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
  infrastructureFailure: boolean;
  reused: boolean;
};

export function enterpriseImportRowHash(value: unknown): string {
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

function clockFrom(
  options: Pick<ImportRootOptions, "now">,
): () => Date {
  if (options.now instanceof Date) return () => options.now as Date;
  return options.now ?? (() => new Date());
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

type PrivateWorkDirectory = {
  path: string;
  root: string;
};

type SnapshotFile = {
  path: string;
  sha256: string;
  size: number;
};

async function createPrivateWorkDirectory(
  importRoot: string,
): Promise<PrivateWorkDirectory> {
  const root = resolveImportRoot(importRoot);
  await ensureImportRoot(root);
  const scope = await ensurePrivateDirectory(
    path.join(root, IMPORT_SCOPE),
  );
  const workRoot = await ensurePrivateDirectory(
    path.join(scope, WORK_DIRECTORY),
  );
  const workPath = path.join(workRoot, randomUUID());
  await mkdir(workPath, { mode: 0o700 });
  try {
    const metadata = await lstat(workPath);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new ActionError("企业导入私有快照目录不安全");
    }
    return { path: workPath, root: workRoot };
  } catch (error) {
    await rm(workPath, { recursive: true, force: true }).catch(
      () => undefined,
    );
    throw error;
  }
}

async function removePrivateWorkDirectory(
  work: PrivateWorkDirectory,
): Promise<void> {
  const resolvedRoot = path.resolve(work.root);
  const resolvedWork = path.resolve(work.path);
  if (
    !pathInside(resolvedRoot, resolvedWork) ||
    path.dirname(resolvedWork) !== resolvedRoot
  ) {
    throw new ActionError("企业导入私有快照目录偏离允许范围");
  }
  await rm(resolvedWork, { recursive: true, force: true });
}

async function withPrivateWorkDirectory<T>(
  importRoot: string,
  run: (work: PrivateWorkDirectory) => Promise<T>,
): Promise<T> {
  const work = await createPrivateWorkDirectory(importRoot);
  let operationError: unknown;
  try {
    return await run(work);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    try {
      await removePrivateWorkDirectory(work);
    } catch (cleanupError) {
      if (!operationError) throw cleanupError;
    }
  }
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function sha256File(
  filePath: string,
  maxBytes = DEFAULT_AIQICHA_LIMITS.maxCompressedBytes,
): Promise<string> {
  const hash = createHash("sha256");
  let total = 0;
  for await (const chunk of createReadStream(filePath)) {
    const buffer = chunk as Buffer;
    total += buffer.length;
    if (total > maxBytes) {
      throw new ActionError("企业导入源文件超过允许大小");
    }
    hash.update(buffer);
  }
  return hash.digest("hex");
}

async function writeBufferSnapshot(
  work: PrivateWorkDirectory,
  bytes: Uint8Array,
): Promise<SnapshotFile> {
  const snapshotPath = path.join(work.path, "source.xlsx");
  const handle = await open(snapshotPath, "wx", 0o600);
  try {
    await handle.writeFile(Buffer.from(bytes));
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(snapshotPath).catch(() => undefined);
    throw error;
  }
  try {
    await handle.close();
  } catch (error) {
    await unlink(snapshotPath).catch(() => undefined);
    throw error;
  }
  return {
    path: snapshotPath,
    sha256: sha256Bytes(bytes),
    size: bytes.byteLength,
  };
}

async function writeAll(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(
      buffer,
      offset,
      buffer.length - offset,
      null,
    );
    if (bytesWritten <= 0) {
      throw new ActionError("企业导入私有快照写入不完整");
    }
    offset += bytesWritten;
  }
}

async function copyBoundedSourceSnapshot(
  sourcePath: string,
  work: PrivateWorkDirectory,
): Promise<SnapshotFile> {
  const snapshotPath = path.join(work.path, "source.xlsx");
  const input = createReadStream(sourcePath, {
    highWaterMark: 64 * 1024,
  });
  let output: Awaited<ReturnType<typeof open>> | undefined;
  const hash = createHash("sha256");
  let total = 0;
  try {
    output = await open(snapshotPath, "wx", 0o600);
    for await (const chunk of input) {
      const buffer = chunk as Buffer;
      total += buffer.length;
      if (total > DEFAULT_AIQICHA_LIMITS.maxCompressedBytes) {
        throw new ActionError("企业导入源文件超过允许大小");
      }
      hash.update(buffer);
      await writeAll(output, buffer);
    }
    await output.sync();
  } catch (error) {
    input.destroy();
    await output?.close().catch(() => undefined);
    await unlink(snapshotPath).catch(() => undefined);
    throw error;
  }
  try {
    await output!.close();
  } catch (error) {
    await unlink(snapshotPath).catch(() => undefined);
    throw error;
  }
  return {
    path: snapshotPath,
    sha256: hash.digest("hex"),
    size: total,
  };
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

function canonicalStoragePath(fileSha256: string, now: Date): string {
  const month = shDayKey(now).slice(0, 7).replace("-", "");
  return path.posix.join(
    IMPORT_SCOPE,
    month,
    `${fileSha256}.xlsx`,
  );
}

function storagePathMatchesHash(
  storagePath: string,
  fileSha256: string,
): boolean {
  try {
    const segments = safeStoragePath(storagePath);
    return segments[2] === `${fileSha256}.xlsx`;
  } catch {
    return false;
  }
}

async function hardenStoredSourcePermissions(
  sourcePath: string,
): Promise<void> {
  await chmod(path.dirname(sourcePath), 0o700);
  await chmod(path.dirname(path.dirname(sourcePath)), 0o700);
  await chmod(sourcePath, 0o600);
}

async function storedSourceIsValid(input: {
  importRoot: string;
  storagePath: string;
  fileSha256: string;
}): Promise<boolean> {
  try {
    const sourcePath = await resolveEnterpriseImportFile({
      importRoot: input.importRoot,
      storagePath: input.storagePath,
      mustExist: true,
    });
    if ((await sha256File(sourcePath)) !== input.fileSha256) return false;
    await hardenStoredSourcePermissions(sourcePath);
    return true;
  } catch {
    return false;
  }
}

async function publishSnapshot(input: {
  importRoot: string;
  storagePath: string;
  snapshot: SnapshotFile;
}): Promise<void> {
  const root = resolveImportRoot(input.importRoot);
  await ensureImportRoot(root);
  const segments = safeStoragePath(input.storagePath);
  const scope = await ensurePrivateDirectory(
    path.join(root, segments[0]),
  );
  const monthDirectory = await ensurePrivateDirectory(
    path.join(scope, segments[1]),
  );
  const target = path.join(monthDirectory, segments[2]);
  const publishPath = path.join(
    monthDirectory,
    `.${input.snapshot.sha256}.${randomUUID()}.publish`,
  );
  let published = false;
  try {
    try {
      await link(input.snapshot.path, publishPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== "EPERM" &&
        code !== "EACCES" &&
        code !== "ENOSYS" &&
        code !== "EBADF" &&
        code !== "ENOTSUP" &&
        code !== "EOPNOTSUPP"
      ) {
        throw error;
      }
      await copyFile(
        input.snapshot.path,
        publishPath,
        fsConstants.COPYFILE_EXCL,
      );
    }
    await chmod(publishPath, 0o600);
    try {
      await rename(publishPath, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== "EEXIST" &&
        code !== "EPERM" &&
        code !== "EACCES" &&
        code !== "EBADF"
      ) {
        throw error;
      }
      await unlink(target).catch((unlinkError: NodeJS.ErrnoException) => {
        if (unlinkError.code !== "ENOENT") throw unlinkError;
      });
      await rename(publishPath, target);
    }
    published = true;
    await chmod(target, 0o600);
    if ((await sha256File(target)) !== input.snapshot.sha256) {
      throw new ActionError("企业导入源文件发布后校验失败");
    }
  } catch (error) {
    if (published) {
      await unlink(target).catch(() => undefined);
    }
    throw error;
  } finally {
    await unlink(publishPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function ensureStoredSource(input: {
  importRoot: string;
  storagePath: string | null;
  fileSha256: string;
  snapshot: SnapshotFile;
  now: Date;
}): Promise<{ storagePath: string; repaired: boolean }> {
  const preferred =
    input.storagePath &&
    storagePathMatchesHash(input.storagePath, input.fileSha256)
      ? input.storagePath
      : canonicalStoragePath(input.fileSha256, input.now);
  if (
    await storedSourceIsValid({
      importRoot: input.importRoot,
      storagePath: preferred,
      fileSha256: input.fileSha256,
    })
  ) {
    return { storagePath: preferred, repaired: false };
  }
  await publishSnapshot({
    importRoot: input.importRoot,
    storagePath: preferred,
    snapshot: input.snapshot,
  });
  return { storagePath: preferred, repaired: true };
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

const INFRASTRUCTURE_REASONS = new Set([
  "BATCH_ROLLBACK",
  "ROW_HASH_MISMATCH",
  "ROW_RESULT_INCOMPLETE",
  "LEASE_LOST",
  "PARSE_FAILED",
  "SOURCE_FILE_INVALID",
]);

function issueIdentity(issue: SafeImportIssue): string {
  return [
    issue.row,
    issue.column ?? "",
    issue.header ?? "",
    issue.reason,
  ].join("|");
}

function prioritizeIssues(
  issues: readonly SafeImportIssue[],
): SafeImportIssue[] {
  return [...issues].sort((left, right) => {
    const leftInfrastructure = INFRASTRUCTURE_REASONS.has(left.reason);
    const rightInfrastructure = INFRASTRUCTURE_REASONS.has(right.reason);
    if (leftInfrastructure !== rightInfrastructure) {
      return leftInfrastructure ? -1 : 1;
    }
    if (
      left.reason === "BATCH_ROLLBACK" &&
      right.reason !== "BATCH_ROLLBACK"
    ) {
      return -1;
    }
    if (
      right.reason === "BATCH_ROLLBACK" &&
      left.reason !== "BATCH_ROLLBACK"
    ) {
      return 1;
    }
    return left.row - right.row;
  });
}

function appendIssues(
  current: ImportErrorSummary,
  issues: readonly SafeImportIssue[],
  conflicts: readonly SafeImportConflict[] = [],
  infrastructureFailure = false,
): ImportErrorSummary {
  const combinedIssues = prioritizeIssues(current.issues);
  const combinedConflicts = [...current.conflicts];
  const knownIssueIdentities = new Set(combinedIssues.map(issueIdentity));
  let omittedIssueCount = current.omittedIssueCount;
  let appendedIssueCount = 0;
  for (const issue of issues) {
    const safe = redactImportIssue(issue);
    const identity = issueIdentity(safe);
    if (knownIssueIdentities.has(identity)) continue;
    knownIssueIdentities.add(identity);
    appendedIssueCount += 1;
    if (
      INFRASTRUCTURE_REASONS.has(safe.reason) &&
      combinedIssues.length >= MAX_PERSISTED_ISSUES
    ) {
      combinedIssues.pop();
      combinedIssues.push(safe);
      omittedIssueCount += 1;
    } else if (combinedIssues.length < MAX_PERSISTED_ISSUES) {
      combinedIssues.push(safe);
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
    issueCount: current.issueCount + appendedIssueCount,
    issues: prioritizeIssues(combinedIssues),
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

type ParsedRowPlan =
  | {
      kind: "CANDIDATE";
      row: AiqichaParsedRow;
      rowHash: string;
      issues: [];
    }
  | {
      kind: "FAILED" | "SKIPPED";
      row: AiqichaParsedRow;
      rowHash: string;
      issues: SafeImportIssue[];
      errorCode: string;
    };

function planParsedBatch(
  batch: AiqichaParseBatch,
  seenUscc: Set<string>,
): ParsedRowPlan[] {
  const errorsByRow = new Map<number, AiqichaRowError[]>();
  for (const error of batch.errors) {
    const current = errorsByRow.get(error.row) ?? [];
    current.push(error);
    errorsByRow.set(error.row, current);
  }

  const plans: ParsedRowPlan[] = [];

  for (const row of batch.rows) {
    const rowErrors = errorsByRow.get(row.sourceRow) ?? [];
    const rowIdentifierIssues = identifierIssues(row);
    const rowCapitalIssues = capitalRangeIssues(row);
    const validationIssues = [
      ...rowErrors.map(aiqichaIssue),
      ...rowIdentifierIssues,
      ...rowCapitalIssues,
    ];
    const rowHash = enterpriseImportRowHash(row);

    if (
      !row.normalizedName ||
      !row.unifiedSocialCreditCode ||
      validationIssues.length > 0
    ) {
      const safeIssues = prioritizeIssues(
        validationIssues.length > 0
          ? validationIssues
          : [
              columnIssue(
                row.sourceRow,
                "name",
                "ROW_VALIDATION_FAILED",
              ),
            ],
      );
      plans.push({
        kind: "FAILED",
        row,
        rowHash,
        issues: safeIssues,
        errorCode: safeIssues[0]?.reason ?? "ROW_VALIDATION_FAILED",
      });
      continue;
    }

    const uscc = row.unifiedSocialCreditCode!;
    if (seenUscc.has(uscc)) {
      const issue = columnIssue(
        row.sourceRow,
        "uscc",
        "DUPLICATE_USCC",
      );
      plans.push({
        kind: "SKIPPED",
        row,
        rowHash,
        issues: [issue],
        errorCode: issue.reason,
      });
      continue;
    }
    seenUscc.add(uscc);
    plans.push({ kind: "CANDIDATE", row, rowHash, issues: [] });
  }

  return plans;
}

function issueResult(summary: ImportErrorSummary): Pick<
  EnterpriseImportSummary,
  "issues" | "issueCount" | "conflicts" | "conflictCount"
> {
  return {
    issues: prioritizeIssues(summary.issues).slice(0, MAX_RETURNED_ISSUES),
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
    infrastructureFailure: batch.status === "FAILED",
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

async function removeUnreferencedStoredSource(
  db: PrismaClient,
  input: {
    importRoot: string;
    storagePath: string;
    fileSha256: string;
  },
): Promise<void> {
  if (
    await db.enterpriseImportBatch.count({
      where: { fileSha256: input.fileSha256 },
    })
  ) {
    return;
  }
  let sourcePath: string;
  try {
    sourcePath = await resolveEnterpriseImportFile({
      importRoot: input.importRoot,
      storagePath: input.storagePath,
      mustExist: true,
    });
  } catch {
    return;
  }
  if ((await sha256File(sourcePath)) !== input.fileSha256) return;
  await unlink(sourcePath);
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
  const importRoot = resolveImportRoot(input.importRoot);
  return withPrivateWorkDirectory(importRoot, async (work) => {
    const snapshot = await writeBufferSnapshot(work, input.bytes);
    const existing = await db.enterpriseImportBatch.findUnique({
      where: { fileSha256: snapshot.sha256 },
    });
    if (existing) {
      const ensured = await ensureStoredSource({
        importRoot,
        storagePath: existing.storagePath,
        fileSha256: snapshot.sha256,
        snapshot,
        now,
      });
      const current =
        ensured.storagePath === existing.storagePath
          ? existing
          : await db.enterpriseImportBatch.update({
              where: { id: existing.id },
              data: { storagePath: ensured.storagePath },
            });
      return batchSummary(current, true);
    }

    let totalRows = 0;
    let insertedRows = 0;
    let updatedRows = 0;
    let skippedRows = 0;
    let failedRows = 0;
    let summary = emptyErrorSummary();
    const seenUscc = new Set<string>();
    const storagePath = canonicalStoragePath(snapshot.sha256, now);

    try {
      for await (const batch of parseAiqichaWorkbookBatches(snapshot.path, {
        fileName,
        mimeType: input.mimeType,
        tempDirectory: input.tempDirectory,
        batchSize: PROCESS_BATCH_SIZE,
      })) {
        totalRows += batch.rows.length;
        const plans = planParsedBatch(batch, seenUscc);
        const candidates = plans.flatMap((plan) =>
          plan.kind === "CANDIDATE" ? [plan.row] : [],
        );
        for (const plan of plans) {
          summary = appendIssues(summary, plan.issues);
          if (plan.kind === "FAILED") failedRows += 1;
          if (plan.kind === "SKIPPED") skippedRows += 1;
        }
        if (candidates.length === 0) continue;

        const existingRows = await db.enterpriseArchive.findMany({
          where: {
            unifiedSocialCreditCodeBlind: {
              in: candidates.map((row) =>
                blindEnterpriseUscc(row.unifiedSocialCreditCode!),
              ),
            },
          },
          select: { unifiedSocialCreditCodeBlind: true },
        });
        const existingBlindIndexes = new Set(
          existingRows.map((row) => row.unifiedSocialCreditCodeBlind),
        );
        for (const row of candidates) {
          if (
            existingBlindIndexes.has(
              blindEnterpriseUscc(row.unifiedSocialCreditCode!),
            )
          ) {
            updatedRows += 1;
          } else {
            insertedRows += 1;
          }
        }
      }
    } catch (error) {
      await removeUnreferencedStoredSource(db, {
        importRoot,
        storagePath,
        fileSha256: snapshot.sha256,
      });
      throw error;
    }

    await publishSnapshot({ importRoot, storagePath, snapshot });
    try {
      const created = await db.enterpriseImportBatch.create({
        data: {
          fileName,
          fileSha256: snapshot.sha256,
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
      if (isUniqueConstraintError(error)) {
        const concurrent = await db.enterpriseImportBatch.findUnique({
          where: { fileSha256: snapshot.sha256 },
        });
        if (!concurrent) throw new ActionError("企业导入批次创建冲突");
        const ensured = await ensureStoredSource({
          importRoot,
          storagePath: concurrent.storagePath,
          fileSha256: snapshot.sha256,
          snapshot,
          now,
        });
        const current =
          ensured.storagePath === concurrent.storagePath
            ? concurrent
            : await db.enterpriseImportBatch.update({
                where: { id: concurrent.id },
                data: { storagePath: ensured.storagePath },
              });
        return batchSummary(current, true);
      }
      await removeUnreferencedStoredSource(db, {
        importRoot,
        storagePath,
        fileSha256: snapshot.sha256,
      });
      throw error;
    }
  });
}

type ClaimedBatch = {
  summary: EnterpriseImportSummary;
  processingToken: string | null;
};

async function claimBatch(
  db: PrismaClient,
  batchId: string,
  now: Date,
  leaseDurationMs: number,
): Promise<ClaimedBatch> {
  const processingToken = randomUUID();
  const leaseUntil = new Date(now.getTime() + leaseDurationMs);
  const claimed = await db.enterpriseImportBatch.updateMany({
    where: {
      id: batchId,
      OR: [
        { status: { in: ["PREVIEW", "FAILED"] } },
        {
          status: "RUNNING",
          OR: [
            { leaseUntil: null },
            { leaseUntil: { lt: now } },
          ],
        },
      ],
    },
    data: {
      status: "RUNNING",
      processingToken,
      leaseUntil,
      attempt: { increment: 1 },
      startedAt: now,
      completedAt: null,
    },
  });
  const current = await db.enterpriseImportBatch.findUnique({
    where: { id: batchId },
  });
  if (!current) throw new ActionError("企业导入批次不存在");
  if (claimed.count === 1) {
    return {
      summary: batchSummary(current, false),
      processingToken,
    };
  }
  if (current.status === "COMPLETED") {
    return {
      summary: batchSummary(current, true),
      processingToken: null,
    };
  }
  if (current.status === "RUNNING") {
    throw new ActionError("企业导入批次正在处理中，请勿重复确认");
  }
  throw new ActionError("企业导入批次当前状态不可确认");
}

async function markBatchFailed(
  db: PrismaClient,
  batchId: string,
  processingToken: string,
  issue: SafeImportIssue,
  now: Date,
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      const current = await tx.enterpriseImportBatch.findUnique({
        where: { id: batchId },
        select: { errorSummary: true },
      });
      const summary = appendIssues(
        readErrorSummary(current?.errorSummary),
        [issue],
        [],
        true,
      );
      const progress = await countBatchProgress(tx, batchId);
      const failed = await tx.enterpriseImportBatch.updateMany({
        where: {
          id: batchId,
          status: "RUNNING",
          processingToken,
        },
        data: {
          status: "FAILED",
          processingToken: null,
          leaseUntil: null,
          completedAt: now,
          ...progress,
          errorSummary: summary as Prisma.InputJsonValue,
        },
      });
      if (failed.count !== 1) {
        throw new ImportLeaseLostError("企业导入批次租约已失效");
      }
    },
    TRANSACTION_OPTIONS,
  );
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
    if (
      type === "TAXPAYER_ID" &&
      value === row.unifiedSocialCreditCode
    ) {
      return [];
    }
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
  outcome: ImportOutcome;
  enterpriseId: string;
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
    enterpriseId: archive.id,
    conflicts: [
      ...phoneResult.conflicts,
      ...emailResult.conflicts,
    ],
  };
}

class ImportLeaseLostError extends ActionError {}
class ImportRowHashMismatchError extends ActionError {}
class ImportRowResultIncompleteError extends ActionError {}

function normalizedLeaseDuration(value: number | undefined): number {
  const duration = value ?? DEFAULT_LEASE_DURATION_MS;
  if (!Number.isFinite(duration) || duration < 1_000) {
    throw new ActionError("企业导入租约时长必须至少为 1000 毫秒");
  }
  return Math.floor(duration);
}

async function renewImportLease(
  tx: Prisma.TransactionClient,
  input: {
    batchId: string;
    processingToken: string;
    now: Date;
    leaseUntil: Date;
  },
): Promise<void> {
  const renewed = await tx.enterpriseImportBatch.updateMany({
    where: {
      id: input.batchId,
      status: "RUNNING",
      processingToken: input.processingToken,
      leaseUntil: { gt: input.now },
    },
    data: { leaseUntil: input.leaseUntil },
  });
  if (renewed.count !== 1) {
    throw new ImportLeaseLostError("企业导入批次租约已失效");
  }
}

type BatchProgressResult = {
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  failedRows: number;
};

async function countBatchProgress(
  tx: Prisma.TransactionClient,
  batchId: string,
): Promise<BatchProgressResult> {
  const grouped = await tx.enterpriseImportRowResult.groupBy({
    by: ["status"],
    where: { batchId },
    _count: { _all: true },
  });
  const count = (status: EnterpriseImportRowStatus) =>
    grouped.find((item) => item.status === status)?._count._all ?? 0;
  return {
    insertedRows: count("INSERTED"),
    updatedRows: count("UPDATED"),
    skippedRows: count("SKIPPED"),
    failedRows: count("FAILED"),
  };
}

async function syncBatchProgressCounters(
  db: PrismaClient,
  input: {
    batchId: string;
    processingToken: string;
    now: Date;
  },
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      const progress = await countBatchProgress(tx, input.batchId);
      const updated = await tx.enterpriseImportBatch.updateMany({
        where: {
          id: input.batchId,
          status: "RUNNING",
          processingToken: input.processingToken,
          leaseUntil: { gt: input.now },
        },
        data: progress,
      });
      if (updated.count !== 1) {
        throw new ImportLeaseLostError("企业导入批次租约已失效");
      }
    },
    TRANSACTION_OPTIONS,
  );
}

async function processParsedPlans(
  tx: Prisma.TransactionClient,
  input: {
    batchId: string;
    fileSha256: string;
    plans: ParsedRowPlan[];
    now: Date;
  },
): Promise<{
  progress: BatchProgressResult;
  issues: SafeImportIssue[];
  conflicts: SafeImportConflict[];
}> {
  if (input.plans.length === 0) {
    return {
      progress: await countBatchProgress(tx, input.batchId),
      issues: [],
      conflicts: [],
    };
  }
  const rowNumbers = input.plans.map((plan) => plan.row.sourceRow);
  const existingRows = await tx.enterpriseImportRowResult.findMany({
    where: {
      batchId: input.batchId,
      rowNumber: { in: rowNumbers },
    },
    select: { rowNumber: true, rowHash: true },
  });
  const existingByRow = new Map(
    existingRows.map((row) => [row.rowNumber, row]),
  );
  const issues: SafeImportIssue[] = [];
  const conflicts: SafeImportConflict[] = [];

  for (const plan of input.plans) {
    const existing = existingByRow.get(plan.row.sourceRow);
    if (existing) {
      if (existing.rowHash !== plan.rowHash) {
        throw new ImportRowHashMismatchError(
          "企业导入行结果哈希不一致",
        );
      }
      continue;
    }
    if (plan.kind === "FAILED" || plan.kind === "SKIPPED") {
      await tx.enterpriseImportRowResult.create({
        data: {
          batchId: input.batchId,
          rowNumber: plan.row.sourceRow,
          rowHash: plan.rowHash,
          status: plan.kind,
          errorCode: plan.errorCode,
        },
      });
      issues.push(...plan.issues);
      continue;
    }

    const result = await writeParsedRow(tx, {
      row: plan.row,
      batchId: input.batchId,
      fileSha256: input.fileSha256,
      now: input.now,
    });
    await tx.enterpriseImportRowResult.create({
      data: {
        batchId: input.batchId,
        rowNumber: plan.row.sourceRow,
        rowHash: plan.rowHash,
        status: result.outcome === "INSERT" ? "INSERTED" : "UPDATED",
        enterpriseId: result.enterpriseId,
      },
    });
    conflicts.push(...result.conflicts);
  }

  return {
    progress: await countBatchProgress(tx, input.batchId),
    issues,
    conflicts,
  };
}

async function persistBatchProgress(
  tx: Prisma.TransactionClient,
  input: {
    batchId: string;
    processingToken: string;
    now: Date;
    leaseUntil: Date;
    progress: BatchProgressResult;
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
  const updated = await tx.enterpriseImportBatch.updateMany({
    where: {
      id: input.batchId,
      status: "RUNNING",
      processingToken: input.processingToken,
      leaseUntil: { gt: input.now },
    },
    data: {
      insertedRows: input.progress.insertedRows,
      updatedRows: input.progress.updatedRows,
      skippedRows: input.progress.skippedRows,
      failedRows: input.progress.failedRows,
      leaseUntil: input.leaseUntil,
      errorSummary: summary as Prisma.InputJsonValue,
    },
  });
  if (updated.count !== 1) {
    throw new ImportLeaseLostError("企业导入批次租约已失效");
  }
}

export async function applyEnterpriseImport(
  input: EnterpriseImportApplyInput,
): Promise<EnterpriseImportSummary> {
  if (!input.batchId) throw new ActionError("请选择企业导入批次");
  const db = input.db ?? prisma;
  const clock = clockFrom(input);
  const leaseDurationMs = normalizedLeaseDuration(input.leaseDurationMs);
  const importRoot = resolveImportRoot(input.importRoot);
  const claimed = await claimBatch(
    db,
    input.batchId,
    clock(),
    leaseDurationMs,
  );
  if (claimed.summary.status === "COMPLETED") return claimed.summary;
  const processingToken = claimed.processingToken;
  if (!processingToken) {
    throw new ActionError("企业导入批次未取得处理租约");
  }
  await syncBatchProgressCounters(db, {
    batchId: input.batchId,
    processingToken,
    now: clock(),
  });

  return withPrivateWorkDirectory(importRoot, async (work) => {
    const batch = await db.enterpriseImportBatch.findUniqueOrThrow({
      where: { id: input.batchId },
      select: {
        storagePath: true,
        fileSha256: true,
        fileName: true,
        totalRows: true,
      },
    });
    const fail = async (
      reason: string,
      row = 0,
    ): Promise<EnterpriseImportSummary> => {
      const failureNow = clock();
      await markBatchFailed(
        db,
        input.batchId,
        processingToken,
        redactImportIssue({
          row,
          column: null,
          header: null,
          reason,
        }),
        failureNow,
      );
      const failed = await db.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: input.batchId },
      });
      return batchSummary(failed, false);
    };

    let snapshot: SnapshotFile;
    try {
      const sourcePath = await resolveEnterpriseImportFile({
        importRoot,
        storagePath: batch.storagePath,
        mustExist: true,
      });
      await hardenStoredSourcePermissions(sourcePath);
      snapshot = await copyBoundedSourceSnapshot(sourcePath, work);
      if (snapshot.sha256 !== batch.fileSha256) {
        return fail("SOURCE_FILE_INVALID");
      }
    } catch {
      return fail("SOURCE_FILE_INVALID");
    }

    const seenUscc = new Set<string>();
    let parsedBatch: AiqichaParseBatch | null = null;
    try {
      for await (const currentBatch of parseAiqichaWorkbookBatches(
        snapshot.path,
        {
          fileName: batch.fileName,
          mimeType: XLSX_MIME_TYPE,
          tempDirectory: input.tempDirectory,
          batchSize: PROCESS_BATCH_SIZE,
        },
      )) {
        parsedBatch = currentBatch;
        const plans = planParsedBatch(currentBatch, seenUscc);
        const heartbeatNow = clock();
        const leaseUntil = new Date(
          heartbeatNow.getTime() + leaseDurationMs,
        );
        try {
          await db.$transaction(
            async (tx) => {
              await renewImportLease(tx, {
                batchId: input.batchId,
                processingToken,
                now: heartbeatNow,
                leaseUntil,
              });
              const processed = await processParsedPlans(tx, {
                batchId: input.batchId,
                fileSha256: batch.fileSha256,
                plans,
                now: heartbeatNow,
              });
              const finishNow = clock();
              await persistBatchProgress(tx, {
                batchId: input.batchId,
                processingToken,
                now: finishNow,
                leaseUntil: new Date(
                  finishNow.getTime() + leaseDurationMs,
                ),
                progress: processed.progress,
                issues: processed.issues,
                conflicts: processed.conflicts,
              });
            },
            TRANSACTION_OPTIONS,
          );
        } catch (error) {
          if (error instanceof ImportLeaseLostError) throw error;
          if (error instanceof ImportRowHashMismatchError) {
            return fail(
              "ROW_HASH_MISMATCH",
              currentBatch.rows[0]?.sourceRow ?? 0,
            );
          }
          return fail(
            "BATCH_ROLLBACK",
            currentBatch.rows[0]?.sourceRow ?? 0,
          );
        }
      }
    } catch (error) {
      if (error instanceof ImportLeaseLostError) throw error;
      return fail(
        "PARSE_FAILED",
        parsedBatch?.rows[0]?.sourceRow ?? 0,
      );
    }

    const completionNow = clock();
    const completionLease = new Date(
      completionNow.getTime() + leaseDurationMs,
    );
    try {
      await db.$transaction(
        async (tx) => {
          await renewImportLease(tx, {
            batchId: input.batchId,
            processingToken,
            now: completionNow,
            leaseUntil: completionLease,
          });
          const rowResultCount =
            await tx.enterpriseImportRowResult.count({
              where: { batchId: input.batchId },
            });
          if (rowResultCount !== batch.totalRows) {
            throw new ImportRowResultIncompleteError(
              "企业导入行结果不完整",
            );
          }
          const completed = await tx.enterpriseImportBatch.updateMany({
            where: {
              id: input.batchId,
              status: "RUNNING",
              processingToken,
              leaseUntil: { gt: completionNow },
            },
            data: {
              status: "COMPLETED",
              processingToken: null,
              leaseUntil: null,
              completedAt: completionNow,
            },
          });
          if (completed.count !== 1) {
            throw new ImportLeaseLostError("企业导入批次租约已失效");
          }
        },
        TRANSACTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof ImportLeaseLostError) throw error;
      if (error instanceof ImportRowResultIncompleteError) {
        return fail("ROW_RESULT_INCOMPLETE");
      }
      return fail("BATCH_ROLLBACK");
    }

    const finalBatch = await db.enterpriseImportBatch.findUniqueOrThrow({
      where: { id: input.batchId },
    });
    return batchSummary(finalBatch, false);
  });
}
