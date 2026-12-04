import { spawn } from "node:child_process";

export const DEFAULT_CHILD_TIMEOUT_MS = 10 * 60 * 1_000;

export function resolveChildTimeoutMs(value) {
  const normalized =
    typeof value === "string" && value.trim()
      ? value.trim()
      : String(DEFAULT_CHILD_TIMEOUT_MS);
  if (!/^\d+$/.test(normalized)) {
    throw new Error("子进程硬超时必须是正整数毫秒");
  }
  const timeoutMs = Number(normalized);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("子进程硬超时必须是正整数毫秒");
  }
  return timeoutMs;
}

export function buildProcessTreeKillPlan(platform, pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error("子进程 PID 必须是正整数");
  }
  if (platform === "win32") {
    return {
      kind: "windows-taskkill",
      command: "taskkill",
      args: ["/pid", String(pid), "/T", "/F"],
    };
  }
  return {
    kind: "posix-process-group",
    pid: -pid,
    signal: "SIGKILL",
  };
}

function isMissingProcessError(error) {
  return (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ESRCH"
  );
}

export async function terminateProcessTree(
  child,
  {
    platform = process.platform,
    signalProcess = process.kill.bind(process),
    spawnProcess = spawn,
    killTimeoutMs = 5_000,
  } = {},
) {
  const plan = buildProcessTreeKillPlan(platform, Number(child?.pid));
  if (plan.kind === "posix-process-group") {
    try {
      signalProcess(plan.pid, plan.signal);
    } catch (error) {
      if (!isMissingProcessError(error)) throw error;
    }
    return plan;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(plan);
    };
    const killer = spawnProcess(plan.command, plan.args, {
      stdio: "ignore",
      windowsHide: true,
    });
    timer = setTimeout(() => {
      killer.kill?.("SIGKILL");
      finish(new Error("等待 taskkill 结束超时"));
    }, killTimeoutMs);
    killer.once("error", finish);
    killer.once("close", (code) => {
      if (code === 0) {
        finish();
        return;
      }
      finish(new Error(`taskkill 退出码 ${code ?? "unknown"}`));
    });
  });
}
