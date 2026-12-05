import { constants as fsConstants } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

export const WORKSPACE_PREFIX = "lawlink-aiqicha-";
export const PRIVATE_WORKSPACE_ROOT = ".lawlink-aiqicha-root";
export const WORKSPACE_MARKER = ".lawlink-aiqicha-workspace.json";
export const ABANDONED_SIDECAR =
  ".lawlink-aiqicha-workspace.abandoned.json";
export const DEFAULT_STALE_WORKSPACE_MS = 24 * 60 * 60 * 1000;
export const MIN_STALE_WORKSPACE_MS = 60 * 60 * 1000;
export const WORKSPACE_EVENT_NAME = "lawlink:workspace-event";

const PROCESS_TOKEN = randomUUID();
const ACTIVE_WORKSPACE_REGISTRY = new Set<string>();

export type WorkspaceEvent =
  | {
      type: "cleanup_failed";
      workspaceId: string;
      fsCode: string;
    }
  | {
      type: "janitor";
      deletedCount: number;
      failureCount: number;
      fsCodes: string[];
    }
  | {
      type: "mark_abandoned_failed";
      workspaceId: string;
      fsCode: string;
    };

export interface WorkspaceDependencies {
  activeWorkspaceRegistry?: Set<string>;
  chmod?: typeof chmod;
  copyFile?: typeof copyFile;
  emitEvent?: (event: WorkspaceEvent) => void;
  link?: typeof link;
  lstat?: typeof lstat;
  logger?: Pick<Console, "warn">;
  mkdir?: typeof mkdir;
  mkdtemp?: typeof mkdtemp;
  now?: () => number;
  open?: typeof open;
  processToken?: string;
  readFile?: typeof readFile;
  readdir?: typeof readdir;
  realpath?: typeof realpath;
  rename?: typeof rename;
  rm?: typeof rm;
}

interface WorkspaceHandleDependencies {
  activeWorkspaceRegistry?: Set<string>;
  chmod?: typeof chmod;
  emitEvent?: (event: WorkspaceEvent) => void;
  lstat?: typeof lstat;
  now?: () => number;
  open?: typeof open;
  processToken?: string;
  readFile?: typeof readFile;
  realpath?: typeof realpath;
  rename?: typeof rename;
  rm?: typeof rm;
}

export class WorkspaceCleanupError extends Error {
  readonly code = "WORKBOOK_CLEANUP_FAILED";
  readonly fsCode: string;
  readonly workspaceId: string;

  constructor(workspaceId: string, fsCode: string) {
    super("安全工作目录清理失败，请稍后重试");
    this.name = "WorkspaceCleanupError";
    this.fsCode = fsCode;
    this.workspaceId = workspaceId;
  }
}

export class WorkspaceSetupError extends Error {
  readonly code = "INVALID_TEMP_ROOT";

  constructor() {
    super("安全工作目录根路径无效");
    this.name = "WorkspaceSetupError";
  }
}

export class WorkspaceConfigurationError extends Error {
  readonly code = "INVALID_WORKSPACE_CONFIGURATION";

  constructor() {
    super("workspace janitor 配置无效");
    this.name = "WorkspaceConfigurationError";
  }
}

function emitWorkspaceEvent(event: WorkspaceEvent): void {
  try {
    (
      process.emit as (
        eventName: string,
        ...args: unknown[]
      ) => boolean
    )(WORKSPACE_EVENT_NAME, event);
  } catch {
    // Event consumers must not alter parsing or cleanup error semantics.
  }
}

function rawFsCode(error: unknown): string {
  return (
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : ""
  );
}

function safeFsCode(error: unknown): string {
  const code = rawFsCode(error);
  return [
    "EACCES",
    "EBUSY",
    "EEXIST",
    "EIO",
    "ENOSPC",
    "ENOTEMPTY",
    "EPERM",
    "EROFS",
  ].includes(code)
    ? code
    : "UNKNOWN";
}

function normalizeStaleMs(staleMs: number | undefined): number {
  const value = staleMs ?? DEFAULT_STALE_WORKSPACE_MS;
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < MIN_STALE_WORKSPACE_MS
  ) {
    throw new WorkspaceConfigurationError();
  }
  return value;
}

interface WorkspaceMarker {
  abandonedAt: string | null;
  createdAt: string;
  pid: number;
  processToken: string;
  state: "ACTIVE" | "ABANDONED";
  updatedAt: string;
  workspaceId: string;
}

interface AbandonedSidecar {
  abandonedAt: string;
  pid: number;
  processToken: string;
  workspaceId: string;
}

function parseWorkspaceMarker(
  content: string,
  workspaceId: string,
): WorkspaceMarker | null {
  try {
    const parsed = JSON.parse(content) as Partial<WorkspaceMarker>;
    if (
      typeof parsed.workspaceId !== "string" ||
      parsed.workspaceId !== workspaceId ||
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid < 1 ||
      typeof parsed.processToken !== "string" ||
      parsed.processToken.length < 8 ||
      (parsed.state !== "ACTIVE" && parsed.state !== "ABANDONED") ||
      typeof parsed.createdAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.createdAt)) ||
      typeof parsed.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.updatedAt)) ||
      (parsed.state === "ABANDONED"
        ? typeof parsed.abandonedAt !== "string" ||
          !Number.isFinite(Date.parse(parsed.abandonedAt))
        : parsed.abandonedAt !== null &&
          parsed.abandonedAt !== undefined)
    ) {
      return null;
    }
    return parsed as WorkspaceMarker;
  } catch {
    return null;
  }
}

function parseAbandonedSidecar(
  content: string,
  workspaceId: string,
): AbandonedSidecar | null {
  try {
    const parsed = JSON.parse(content) as Partial<AbandonedSidecar>;
    if (
      parsed.workspaceId !== workspaceId ||
      typeof parsed.processToken !== "string" ||
      parsed.processToken.length < 8 ||
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid < 1 ||
      typeof parsed.abandonedAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.abandonedAt))
    ) {
      return null;
    }
    return parsed as AbandonedSidecar;
  } catch {
    return null;
  }
}

function comparisonPathKey(value: string): string {
  const normalized = path.normalize(path.resolve(value));
  return process.platform === "win32"
    ? normalized.toLowerCase()
    : normalized;
}

function comparisonNameKey(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function ownedWorkspacePath(
  workspacePath: string,
  rootPath: string,
): boolean {
  const resolvedWorkspace = comparisonPathKey(workspacePath);
  const resolvedRoot = comparisonPathKey(rootPath);
  return (
    comparisonPathKey(path.dirname(resolvedWorkspace)) === resolvedRoot &&
    comparisonNameKey(path.basename(resolvedWorkspace)).startsWith(
      WORKSPACE_PREFIX.toLowerCase(),
    ) &&
    path.basename(resolvedWorkspace).length > WORKSPACE_PREFIX.length
  );
}

async function atomicWriteExclusive(
  targetPath: string,
  content: string,
  dependencies: WorkspaceDependencies,
): Promise<void> {
  const openFile = dependencies.open ?? open;
  const copyExclusive = dependencies.copyFile ?? copyFile;
  const linkFile = dependencies.link ?? link;
  const readMetadata = dependencies.lstat ?? lstat;
  const remove = dependencies.rm ?? rm;
  const renameFile = dependencies.rename ?? rename;
  const temporaryPath = `${targetPath}.${randomUUID()}.tmp`;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let renamed = false;

  try {
    handle = await openFile(temporaryPath, "wx", 0o600);
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;

    try {
      await readMetadata(targetPath);
      throw Object.assign(new Error("target exists"), {
        code: "EEXIST",
      });
    } catch (error) {
      if (rawFsCode(error) !== "ENOENT") throw error;
    }

    try {
      await renameFile(temporaryPath, targetPath);
      renamed = true;
    } catch (error) {
      if (rawFsCode(error) !== "EBADF") throw error;
      try {
        await linkFile(temporaryPath, targetPath);
      } catch (linkError) {
        if (rawFsCode(linkError) !== "EBADF") throw linkError;
        await copyExclusive(
          temporaryPath,
          targetPath,
          fsConstants.COPYFILE_EXCL,
        );
        const published = await openFile(targetPath, "r+");
        try {
          await published.sync();
        } finally {
          await published.close();
        }
      }
      await remove(temporaryPath, { force: true });
      renamed = true;
    }
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // The original write error remains authoritative.
      }
    }
    if (!renamed) {
      try {
        await remove(temporaryPath, { force: true });
      } catch {
        // A failed atomic write must not expose temporary paths.
      }
    }
  }
}

async function initializeWorkspaceDirectory(
  workspacePath: string,
  dependencies: WorkspaceDependencies,
  now: number,
  processToken: string,
): Promise<void> {
  const applyMode = dependencies.chmod ?? chmod;
  const workspaceId = path.basename(workspacePath);
  const markerPath = path.join(workspacePath, WORKSPACE_MARKER);
  await applyMode(workspacePath, 0o700);
  await atomicWriteExclusive(
    markerPath,
    JSON.stringify({
      workspaceId,
      pid: process.pid,
      processToken,
      state: "ACTIVE",
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      abandonedAt: null,
    }),
    dependencies,
  );
  await applyMode(markerPath, 0o600);
}

export class WorkspaceHandle {
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private readonly activeWorkspaceRegistry: Set<string>;
  private readonly applyMode: typeof chmod;
  private readonly workspaceId: string;
  private readonly emitEvent: (event: WorkspaceEvent) => void;
  private readonly now: () => number;
  private readonly openFile: typeof open;
  private readonly processToken: string;
  private readonly readMetadata: typeof lstat;
  private readonly readMarker: typeof readFile;
  private readonly realPath: typeof realpath;
  private readonly renameFile: typeof rename;
  private readonly remove: typeof rm;
  private readonly workspacePath: string;
  private readonly rootPath: string;

  constructor(
    workspacePath: string,
    rootPath: string,
    dependencies: WorkspaceHandleDependencies = {},
  ) {
    this.workspacePath = path.resolve(workspacePath);
    this.rootPath = path.resolve(rootPath);
    this.workspaceId = path.basename(this.workspacePath);
    this.activeWorkspaceRegistry =
      dependencies.activeWorkspaceRegistry ?? ACTIVE_WORKSPACE_REGISTRY;
    this.applyMode = dependencies.chmod ?? chmod;
    this.remove = dependencies.rm ?? rm;
    this.emitEvent = dependencies.emitEvent ?? emitWorkspaceEvent;
    this.now = dependencies.now ?? Date.now;
    this.openFile = dependencies.open ?? open;
    this.processToken = dependencies.processToken ?? PROCESS_TOKEN;
    this.readMetadata = dependencies.lstat ?? lstat;
    this.readMarker = dependencies.readFile ?? readFile;
    this.realPath = dependencies.realpath ?? realpath;
    this.renameFile = dependencies.rename ?? rename;
    this.activeWorkspaceRegistry.add(this.workspaceId);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.activeWorkspaceRegistry.delete(this.workspaceId);
    if (this.closePromise) return this.closePromise;

    const closePromise = Promise.resolve().then(() => this.performClose());
    this.closePromise = closePromise;
    return closePromise;
  }

  private async performClose(): Promise<void> {
    let ownershipValidated = false;
    try {
      const canonicalRoot = await this.realPath(this.rootPath);
      let canonicalWorkspace: string;
      try {
        canonicalWorkspace = await this.realPath(this.workspacePath);
      } catch (error) {
        if (rawFsCode(error) !== "ENOENT") throw error;
        canonicalWorkspace = this.workspacePath;
      }
      if (!ownedWorkspacePath(canonicalWorkspace, canonicalRoot)) {
        throw new WorkspaceCleanupError(this.workspaceId, "INVALID_PATH");
      }
      ownershipValidated = true;
      await this.remove(this.workspacePath, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
      this.closed = true;
    } catch (error) {
      const cleanupError =
        error instanceof WorkspaceCleanupError
          ? error
          : new WorkspaceCleanupError(
              this.workspaceId,
              safeFsCode(error),
            );
      if (ownershipValidated) {
        await this.markAbandonedBestEffort();
      }
      try {
        this.emitEvent({
          type: "cleanup_failed",
          workspaceId: this.workspaceId,
          fsCode: cleanupError.fsCode,
        });
      } catch {
        // Event consumers must not alter cleanup error semantics.
      }
      throw cleanupError;
    } finally {
      if (!this.closed) this.closePromise = null;
    }
  }

  private async markAbandonedBestEffort(): Promise<void> {
    const markerPath = path.join(this.workspacePath, WORKSPACE_MARKER);
    const sidecarPath = path.join(this.workspacePath, ABANDONED_SIDECAR);
    try {
      const marker = parseWorkspaceMarker(
        await this.readMarker(markerPath, "utf8"),
        this.workspaceId,
      );
      if (!marker || marker.processToken !== this.processToken) {
        throw Object.assign(new Error("invalid marker"), {
          code: "INVALID_MARKER",
        });
      }
      const now = new Date(this.now()).toISOString();
      try {
        await atomicWriteExclusive(
          sidecarPath,
          JSON.stringify({
            workspaceId: this.workspaceId,
            processToken: this.processToken,
            pid: process.pid,
            abandonedAt: now,
          }),
          {
            lstat: this.readMetadata,
            open: this.openFile,
            rename: this.renameFile,
            rm: this.remove,
          },
        );
      } catch (error) {
        if (rawFsCode(error) !== "EEXIST") throw error;
        const existing = parseAbandonedSidecar(
          await this.readMarker(sidecarPath, "utf8"),
          this.workspaceId,
        );
        if (!existing) {
          throw Object.assign(new Error("invalid sidecar"), {
            code: "INVALID_MARKER",
          });
        }
      }
      await this.applyMode(sidecarPath, 0o600);
    } catch (error) {
      try {
        this.emitEvent({
          type: "mark_abandoned_failed",
          workspaceId: this.workspaceId,
          fsCode:
            rawFsCode(error) === "INVALID_MARKER"
              ? "INVALID_MARKER"
              : safeFsCode(error),
        });
      } catch {
        // Event consumers must not alter cleanup error semantics.
      }
    }
  }
}

export interface JanitorResult {
  deletedCount: number;
  failureCount: number;
}

type SidecarReadResult =
  | { status: "missing" }
  | { status: "invalid" }
  | { status: "unsafe" }
  | { status: "valid"; sidecar: AbandonedSidecar };

async function readAbandonedSidecar(
  workspacePath: string,
  workspaceId: string,
  dependencies: WorkspaceDependencies,
): Promise<SidecarReadResult> {
  const sidecarPath = path.join(workspacePath, ABANDONED_SIDECAR);
  const readMetadata = dependencies.lstat ?? lstat;
  const readMarker = dependencies.readFile ?? readFile;
  let metadata;
  try {
    metadata = await readMetadata(sidecarPath);
  } catch (error) {
    if (
      rawFsCode(error) === "ENOENT" ||
      rawFsCode(error) === "ENOTDIR"
    ) {
      return { status: "missing" };
    }
    return { status: "invalid" };
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size > 4096) {
    return { status: "invalid" };
  }
  if (process.platform !== "win32" && (metadata.mode & 0o077) !== 0) {
    return { status: "unsafe" };
  }
  let content: string;
  try {
    content = await readMarker(sidecarPath, "utf8");
  } catch {
    return { status: "invalid" };
  }
  const sidecar = parseAbandonedSidecar(content, workspaceId);
  return sidecar
    ? { status: "valid", sidecar }
    : { status: "invalid" };
}

const CANONICAL_WORKSPACE_ROOT = Symbol(
  "lawlink-canonical-workspace-root",
);

interface CanonicalWorkspaceRoot {
  path: string;
  [CANONICAL_WORKSPACE_ROOT]: true;
}

async function runStaleWorkspaceJanitor(
  root: CanonicalWorkspaceRoot,
  dependencies: WorkspaceDependencies,
  staleMs: number,
): Promise<JanitorResult> {
  if (!root[CANONICAL_WORKSPACE_ROOT]) {
    throw new WorkspaceSetupError();
  }
  const readDirectory = dependencies.readdir ?? readdir;
  const readMetadata = dependencies.lstat ?? lstat;
  const readMarker = dependencies.readFile ?? readFile;
  const remove = dependencies.rm ?? rm;
  const emitEvent = dependencies.emitEvent ?? emitWorkspaceEvent;
  const logger = dependencies.logger ?? console;
  const processToken = dependencies.processToken ?? PROCESS_TOKEN;
  const activeWorkspaceRegistry =
    dependencies.activeWorkspaceRegistry ?? ACTIVE_WORKSPACE_REGISTRY;
  const now = dependencies.now?.() ?? Date.now();
  let deletedCount = 0;
  let failureCount = 0;
  const fsCodes = new Set<string>();

  try {
    const rootMetadata = await readMetadata(root.path);
    if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
      throw new WorkspaceSetupError();
    }
    const resolvedRoot = await (dependencies.realpath ?? realpath)(root.path);
    if (
      comparisonPathKey(resolvedRoot) !== comparisonPathKey(root.path)
    ) {
      throw new WorkspaceSetupError();
    }

    const entries = await readDirectory(root.path, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        !entry.name.startsWith(WORKSPACE_PREFIX) ||
        entry.name.length <= WORKSPACE_PREFIX.length
      ) {
        continue;
      }
      const candidatePath = path.join(root.path, entry.name);
      try {
        const metadata = await readMetadata(candidatePath);
        if (
          !metadata.isDirectory() ||
          metadata.isSymbolicLink()
        ) {
          continue;
        }
        const sidecarResult = await readAbandonedSidecar(
          candidatePath,
          entry.name,
          dependencies,
        );
        if (
          sidecarResult.status === "invalid" ||
          sidecarResult.status === "unsafe"
        ) {
          fsCodes.add("INVALID_SIDECAR");
          failureCount += 1;
        }
        if (sidecarResult.status === "unsafe") {
          continue;
        }
        if (sidecarResult.status === "valid") {
          if (
            now - Date.parse(sidecarResult.sidecar.abandonedAt) <= staleMs
          ) {
            continue;
          }
          await remove(candidatePath, {
            recursive: true,
            force: true,
            maxRetries: 2,
            retryDelay: 25,
          });
          deletedCount += 1;
          continue;
        }
        const markerPath = path.join(candidatePath, WORKSPACE_MARKER);
        let markerMetadata;
        try {
          markerMetadata = await readMetadata(markerPath);
        } catch (error) {
          if (
            rawFsCode(error) === "ENOENT" ||
            rawFsCode(error) === "ENOTDIR"
          ) {
            fsCodes.add("INVALID_MARKER");
            failureCount += 1;
            continue;
          }
          throw error;
        }
        if (
          markerMetadata.isSymbolicLink() ||
          !markerMetadata.isFile() ||
          markerMetadata.size > 4096
        ) {
          fsCodes.add("INVALID_MARKER");
          failureCount += 1;
          continue;
        }
        const marker = parseWorkspaceMarker(
          await readMarker(markerPath, "utf8"),
          entry.name,
        );
        const activelyRegistered =
          marker?.state === "ACTIVE" &&
          marker.processToken === processToken &&
          activeWorkspaceRegistry.has(entry.name);
        const leaseTimestamp =
          marker?.state === "ABANDONED"
            ? marker.abandonedAt
            : marker?.updatedAt;
        if (
          !marker ||
          !leaseTimestamp ||
          activelyRegistered ||
          now - Date.parse(leaseTimestamp) <= staleMs
        ) {
          if (!marker || !leaseTimestamp) {
            fsCodes.add("INVALID_MARKER");
            failureCount += 1;
          }
          continue;
        }
        await remove(candidatePath, {
          recursive: true,
          force: true,
          maxRetries: 2,
          retryDelay: 25,
        });
        deletedCount += 1;
      } catch (error) {
        if (error instanceof WorkspaceSetupError) throw error;
        const fsCode = safeFsCode(error);
        fsCodes.add(fsCode);
        failureCount += 1;
      }
    }
  } catch (error) {
    if (error instanceof WorkspaceSetupError) throw error;
    fsCodes.add(safeFsCode(error));
    failureCount += 1;
  }

  const sortedFsCodes = [...fsCodes].sort();
  if (deletedCount > 0 || failureCount > 0) {
    try {
      emitEvent({
        type: "janitor",
        deletedCount,
        failureCount,
        fsCodes: sortedFsCodes,
      });
    } catch {
      // Janitor reporting is best-effort.
    }
  }
  if (failureCount > 0) {
    try {
      logger.warn(
        `[lawlink] aiqicha_workspace_janitor failure_count=${failureCount} fs_codes=${sortedFsCodes.join(",")}`,
      );
    } catch {
      // Logging must not interrupt workspace creation.
    }
  }
  return { deletedCount, failureCount };
}

export interface CreatedWorkspace {
  extractedPath: string;
  handle: WorkspaceHandle;
  inputPath: string;
  workspacePath: string;
}

export async function createAiqichaWorkspace(
  tempDirectory: string | undefined,
  options: {
    dependencies?: WorkspaceDependencies;
    emitEvent?: (event: WorkspaceEvent) => void;
    staleMs?: number;
  } = {},
): Promise<CreatedWorkspace> {
  const dependencies = options.dependencies ?? {};
  const staleMs = normalizeStaleMs(options.staleMs);
  const makeDirectory = dependencies.mkdir ?? mkdir;
  const makeTempDirectory = dependencies.mkdtemp ?? mkdtemp;
  const applyMode = dependencies.chmod ?? chmod;
  const readMetadata = dependencies.lstat ?? lstat;
  const resolveRealPath = dependencies.realpath ?? realpath;
  const emitEvent =
    options.emitEvent ?? dependencies.emitEvent ?? emitWorkspaceEvent;
  const now = dependencies.now?.() ?? Date.now();
  const processToken = dependencies.processToken ?? PROCESS_TOKEN;
  const requestedRoot = path.resolve(tempDirectory ?? tmpdir());

  try {
    await makeDirectory(requestedRoot, { recursive: true, mode: 0o700 });
    const rootMetadata = await readMetadata(requestedRoot);
    if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
      throw new WorkspaceSetupError();
    }
    const realRequestedRoot = await resolveRealPath(requestedRoot);
    const privateRootPath =
      comparisonNameKey(path.basename(realRequestedRoot)) ===
        comparisonNameKey(PRIVATE_WORKSPACE_ROOT)
        ? realRequestedRoot
        : path.join(realRequestedRoot, PRIVATE_WORKSPACE_ROOT);
    await makeDirectory(privateRootPath, { recursive: true, mode: 0o700 });
    const privateRootMetadata = await readMetadata(privateRootPath);
    if (
      privateRootMetadata.isSymbolicLink() ||
      !privateRootMetadata.isDirectory()
    ) {
      throw new WorkspaceSetupError();
    }
    await applyMode(privateRootPath, 0o700);
    const realPrivateRoot = await resolveRealPath(privateRootPath);
    const canonicalRoot: CanonicalWorkspaceRoot = {
      path: realPrivateRoot,
      [CANONICAL_WORKSPACE_ROOT]: true,
    };
    await runStaleWorkspaceJanitor(
      canonicalRoot,
      {
        ...dependencies,
        emitEvent,
      },
      staleMs,
    );

    const workspacePath = await makeTempDirectory(
      path.join(realPrivateRoot, WORKSPACE_PREFIX),
    );
    const provisionalHandle = new WorkspaceHandle(
      workspacePath,
      realPrivateRoot,
      {
        activeWorkspaceRegistry: dependencies.activeWorkspaceRegistry,
        chmod: dependencies.chmod,
        emitEvent,
        lstat: dependencies.lstat,
        now: dependencies.now,
        open: dependencies.open,
        processToken,
        readFile: dependencies.readFile,
        realpath: dependencies.realpath,
        rename: dependencies.rename,
        rm: dependencies.rm,
      },
    );
    let canonicalWorkspace: string;
    try {
      canonicalWorkspace = await resolveRealPath(workspacePath);
      if (!ownedWorkspacePath(canonicalWorkspace, realPrivateRoot)) {
        throw new WorkspaceSetupError();
      }
    } catch (error) {
      await provisionalHandle.close();
      throw error;
    }
    const handle = new WorkspaceHandle(canonicalWorkspace, realPrivateRoot, {
      activeWorkspaceRegistry: dependencies.activeWorkspaceRegistry,
      chmod: dependencies.chmod,
      emitEvent,
      lstat: dependencies.lstat,
      now: dependencies.now,
      open: dependencies.open,
      processToken,
      readFile: dependencies.readFile,
      realpath: dependencies.realpath,
      rename: dependencies.rename,
      rm: dependencies.rm,
    });

    try {
      await initializeWorkspaceDirectory(
        canonicalWorkspace,
        dependencies,
        now,
        processToken,
      );
      const extractedPath = path.join(canonicalWorkspace, "extracted");
      await makeDirectory(extractedPath, { mode: 0o700 });
      return {
        extractedPath,
        handle,
        inputPath: path.join(canonicalWorkspace, "input.xlsx"),
        workspacePath: canonicalWorkspace,
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  } catch (error) {
    if (
      error instanceof WorkspaceCleanupError ||
      error instanceof WorkspaceSetupError
    ) {
      throw error;
    }
    throw new WorkspaceSetupError();
  }
}
