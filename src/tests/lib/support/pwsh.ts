import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { expect } from "vitest";

export const PWSH_TEST_TIMEOUT_MS = 30_000;

const PWSH_SPAWN_TIMEOUT_MS = 15_000;
const PWSH_MAX_BUFFER_BYTES = 1024 * 1024;

type PwshResult = SpawnSyncReturns<string>;

type PwshAvailability =
  | { available: true; reason: null }
  | { available: false; reason: string };

let availability: PwshAvailability | undefined;

function spawnOptions() {
  return {
    encoding: "utf8" as const,
    maxBuffer: PWSH_MAX_BUFFER_BYTES,
    timeout: PWSH_SPAWN_TIMEOUT_MS,
    windowsHide: true,
  };
}

function spawnPwsh(args: string[]): PwshResult {
  return spawnSync("pwsh", args, spawnOptions());
}

export function pwshFailureDetails(label: string, result: PwshResult) {
  const errorCode =
    (result.error as NodeJS.ErrnoException | undefined)?.code ?? "<none>";
  return [
    label,
    `error.code=${errorCode}`,
    `signal=${result.signal ?? "<none>"}`,
    `status=${result.status ?? "<none>"}`,
    `stdout:\n${result.stdout || "<empty>"}`,
    `stderr:\n${result.stderr || "<empty>"}`,
  ].join("\n");
}

export function getPwshAvailability(): PwshAvailability {
  if (availability) return availability;

  const probe = spawnPwsh([
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$PSVersionTable.PSVersion.ToString()",
  ]);
  const details = pwshFailureDetails("pwsh availability probe", probe);

  if (probe.error) {
    availability = {
      available: false,
      reason: `PowerShell 7 (pwsh) is required for Windows cleanup behavior tests.\n${details}`,
    };
    return availability;
  }
  if (probe.signal) {
    availability = {
      available: false,
      reason: `PowerShell availability probe was terminated by ${probe.signal}.\n${details}`,
    };
    return availability;
  }
  if (probe.status !== 0) {
    availability = {
      available: false,
      reason: `PowerShell availability probe failed with status ${probe.status}.\n${details}`,
    };
    return availability;
  }

  availability = { available: true, reason: null };
  return availability;
}

export function runPwsh(script: string): PwshResult {
  return spawnPwsh([
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
}

export function expectPwshSucceeded(label: string, result: PwshResult) {
  const details = pwshFailureDetails(label, result);

  expect(result.error?.code, details).not.toBe("ETIMEDOUT");
  expect(result.error, details).toBeUndefined();
  expect(result.signal, details).toBeNull();
  expect(result.status, details).toBe(0);
}
