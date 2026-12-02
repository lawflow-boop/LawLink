import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const WORKSPACE_PREFIX = "lawlink-aiqicha-";
export const DEFAULT_STALE_WORKSPACE_MS = 24 * 60 * 60 * 1000;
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
    };

export interface WorkspaceDependencies {
  emitEvent?: (event: WorkspaceEvent) => void;
  lstat?: typeof lstat;
  mkdir?: typeof mkdir;
  mkdtemp?: typeof mkdtemp;
  now?: () => number;
  readdir?: typeof readdir;
  realpath?: typeof realpath;
  rm?: typeof rm;
}

interface WorkspaceHandleDependencies {
  emitEvent?: (event: WorkspaceEvent) => void;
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

function safeFsCode(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  return ["EACCES", "EBUSY", "ENOTEMPTY", "EPERM"].includes(code)
    ? code
    : "UNKNOWN";
}

function ownedWorkspacePath(
  workspacePath: string,
  rootPath: string,
): boolean {
  const resolvedWorkspace = path.resolve(workspacePath);
  return (
    path.dirname(resolvedWorkspace) === path.resolve(rootPath) &&
    path.basename(resolvedWorkspace).startsWith(WORKSPACE_PREFIX) &&
    path.basename(resolvedWorkspace).length > WORKSPACE_PREFIX.length
  );
}

export class WorkspaceHandle {
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private readonly workspaceId: string;
  private readonly emitEvent: (event: WorkspaceEvent) => void;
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
    this.remove = dependencies.rm ?? rm;
    this.emitEvent = dependencies.emitEvent ?? emitWorkspaceEvent;
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.closePromise) return this.closePromise;

    const closePromise = Promise.resolve().then(() => this.performClose());
    this.closePromise = closePromise;
    return closePromise;
  }

  private async performClose(): Promise<void> {
    try {
      if (!ownedWorkspacePath(this.workspacePath, this.rootPath)) {
        throw new WorkspaceCleanupError(this.workspaceId, "INVALID_PATH");
      }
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
}

export interface JanitorResult {
  deletedCount: number;
  failureCount: number;
}

export async function runStaleWorkspaceJanitor(
  rootPath: string,
  options: {
    dependencies?: WorkspaceDependencies;
    emitEvent?: (event: WorkspaceEvent) => void;
    now?: number;
    staleMs?: number;
  } = {},
): Promise<JanitorResult> {
  const dependencies = options.dependencies ?? {};
  const readDirectory = dependencies.readdir ?? readdir;
  const readMetadata = dependencies.lstat ?? lstat;
  const remove = dependencies.rm ?? rm;
  const emitEvent =
    options.emitEvent ?? dependencies.emitEvent ?? emitWorkspaceEvent;
  const now = options.now ?? dependencies.now?.() ?? Date.now();
  const staleMs = options.staleMs ?? DEFAULT_STALE_WORKSPACE_MS;
  let deletedCount = 0;
  let failureCount = 0;

  try {
    const entries = await readDirectory(path.resolve(rootPath), {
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
      const candidatePath = path.join(path.resolve(rootPath), entry.name);
      try {
        const metadata = await readMetadata(candidatePath);
        if (
          !metadata.isDirectory() ||
          metadata.isSymbolicLink() ||
          now - metadata.mtimeMs <= staleMs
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
      } catch {
        failureCount += 1;
      }
    }
  } catch {
    failureCount += 1;
  }

  if (deletedCount > 0 || failureCount > 0) {
    try {
      emitEvent({ type: "janitor", deletedCount, failureCount });
    } catch {
      // Janitor reporting is best-effort.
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
  const makeDirectory = dependencies.mkdir ?? mkdir;
  const makeTempDirectory = dependencies.mkdtemp ?? mkdtemp;
  const readMetadata = dependencies.lstat ?? lstat;
  const resolveRealPath = dependencies.realpath ?? realpath;
  const emitEvent =
    options.emitEvent ?? dependencies.emitEvent ?? emitWorkspaceEvent;
  const requestedRoot = path.resolve(tempDirectory ?? tmpdir());

  try {
    await makeDirectory(requestedRoot, { recursive: true, mode: 0o700 });
    const rootMetadata = await readMetadata(requestedRoot);
    if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
      throw new WorkspaceSetupError();
    }
    const realRoot = await resolveRealPath(requestedRoot);
    await runStaleWorkspaceJanitor(realRoot, {
      dependencies,
      emitEvent,
      staleMs: options.staleMs,
    });

    const workspacePath = await makeTempDirectory(
      path.join(realRoot, WORKSPACE_PREFIX),
    );
    const provisionalHandle = new WorkspaceHandle(
      workspacePath,
      realRoot,
      {
        emitEvent,
        rm: dependencies.rm,
      },
    );
    let canonicalWorkspace: string;
    try {
      canonicalWorkspace = await resolveRealPath(workspacePath);
      if (!ownedWorkspacePath(canonicalWorkspace, realRoot)) {
        throw new WorkspaceSetupError();
      }
    } catch (error) {
      await provisionalHandle.close();
      throw error;
    }
    const handle = new WorkspaceHandle(canonicalWorkspace, realRoot, {
      emitEvent,
      rm: dependencies.rm,
    });

    try {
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
