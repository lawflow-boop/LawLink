import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const WORKSPACE_PREFIX = "lawlink-aiqicha-";
export const PRIVATE_WORKSPACE_ROOT = ".lawlink-aiqicha-root";
export const WORKSPACE_MARKER = ".lawlink-aiqicha-workspace.json";
export const DEFAULT_STALE_WORKSPACE_MS = 24 * 60 * 60 * 1000;
export const MIN_STALE_WORKSPACE_MS = 60 * 60 * 1000;
export const WORKSPACE_EVENT_NAME = "lawlink:workspace-event";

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
  chmod?: typeof chmod;
  emitEvent?: (event: WorkspaceEvent) => void;
  isProcessAlive?: (pid: number) => boolean;
  lstat?: typeof lstat;
  logger?: Pick<Console, "warn">;
  mkdir?: typeof mkdir;
  mkdtemp?: typeof mkdtemp;
  now?: () => number;
  readFile?: typeof readFile;
  readdir?: typeof readdir;
  realpath?: typeof realpath;
  rename?: typeof rename;
  rm?: typeof rm;
  writeFile?: typeof writeFile;
}

interface WorkspaceHandleDependencies {
  emitEvent?: (event: WorkspaceEvent) => void;
  now?: () => number;
  readFile?: typeof readFile;
  realpath?: typeof realpath;
  rename?: typeof rename;
  rm?: typeof rm;
  writeFile?: typeof writeFile;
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
  return ["EACCES", "EBUSY", "ENOTEMPTY", "EPERM"].includes(code)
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

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    if (code === "EPERM") return true;
    if (code === "ESRCH" || code === "EINVAL") return false;
    return true;
  }
}

interface WorkspaceMarker {
  abandonedAt: string | null;
  createdAt: string;
  pid: number;
  state: "ACTIVE" | "ABANDONED";
  updatedAt: string;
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

async function initializeWorkspaceDirectory(
  workspacePath: string,
  dependencies: WorkspaceDependencies,
  now: number,
): Promise<void> {
  const applyMode = dependencies.chmod ?? chmod;
  const writeMarker = dependencies.writeFile ?? writeFile;
  const workspaceId = path.basename(workspacePath);
  const markerPath = path.join(workspacePath, WORKSPACE_MARKER);
  await applyMode(workspacePath, 0o700);
  await writeMarker(
    markerPath,
    JSON.stringify({
      workspaceId,
      pid: process.pid,
      state: "ACTIVE",
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      abandonedAt: null,
    }),
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  );
  await applyMode(markerPath, 0o600);
}

export class WorkspaceHandle {
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private readonly workspaceId: string;
  private readonly emitEvent: (event: WorkspaceEvent) => void;
  private readonly now: () => number;
  private readonly readMarker: typeof readFile;
  private readonly realPath: typeof realpath;
  private readonly renameMarker: typeof rename;
  private readonly remove: typeof rm;
  private readonly writeMarker: typeof writeFile;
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
    this.remove = dependencies.rm ?? rm;
    this.emitEvent = dependencies.emitEvent ?? emitWorkspaceEvent;
    this.now = dependencies.now ?? Date.now;
    this.readMarker = dependencies.readFile ?? readFile;
    this.realPath = dependencies.realpath ?? realpath;
    this.renameMarker = dependencies.rename ?? rename;
    this.writeMarker = dependencies.writeFile ?? writeFile;
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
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
    let temporaryPath: string | null = null;
    try {
      const marker = parseWorkspaceMarker(
        await this.readMarker(markerPath, "utf8"),
        this.workspaceId,
      );
      if (!marker) {
        throw Object.assign(new Error("invalid marker"), {
          code: "INVALID_MARKER",
        });
      }
      const now = new Date(this.now()).toISOString();
      temporaryPath = `${markerPath}.${process.pid}.${Date.now()}.tmp`;
      await this.writeMarker(
        temporaryPath,
        JSON.stringify({
          ...marker,
          state: "ABANDONED",
          updatedAt: now,
          abandonedAt: now,
        }),
        {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        },
      );
      await this.renameMarker(temporaryPath, markerPath);
      temporaryPath = null;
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
      if (temporaryPath) {
        try {
          await this.remove(temporaryPath, {
            force: true,
            maxRetries: 1,
            retryDelay: 10,
          });
        } catch {
          // The original cleanup error remains authoritative.
        }
      }
    }
  }
}

export interface JanitorResult {
  deletedCount: number;
  failureCount: number;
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
  const isProcessAlive = dependencies.isProcessAlive ?? processExists;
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
        const markerPath = path.join(candidatePath, WORKSPACE_MARKER);
        let markerMetadata;
        try {
          markerMetadata = await readMetadata(markerPath);
        } catch (error) {
          if (
            rawFsCode(error) === "ENOENT" ||
            rawFsCode(error) === "ENOTDIR"
          ) {
            continue;
          }
          throw error;
        }
        if (
          markerMetadata.isSymbolicLink() ||
          !markerMetadata.isFile() ||
          markerMetadata.size > 4096
        ) {
          continue;
        }
        const marker = parseWorkspaceMarker(
          await readMarker(markerPath, "utf8"),
          entry.name,
        );
        const leaseTimestamp =
          marker?.state === "ABANDONED"
            ? marker.abandonedAt
            : marker?.updatedAt;
        if (
          !marker ||
          !leaseTimestamp ||
          now - Date.parse(leaseTimestamp) <= staleMs ||
          (marker.state === "ACTIVE" && isProcessAlive(marker.pid))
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
        emitEvent,
        now: dependencies.now,
        readFile: dependencies.readFile,
        realpath: dependencies.realpath,
        rename: dependencies.rename,
        rm: dependencies.rm,
        writeFile: dependencies.writeFile,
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
      emitEvent,
      now: dependencies.now,
      readFile: dependencies.readFile,
      realpath: dependencies.realpath,
      rename: dependencies.rename,
      rm: dependencies.rm,
      writeFile: dependencies.writeFile,
    });

    try {
      await initializeWorkspaceDirectory(
        canonicalWorkspace,
        dependencies,
        now,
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
