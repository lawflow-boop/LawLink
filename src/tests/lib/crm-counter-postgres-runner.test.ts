// @vitest-environment node

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  buildCounterChildEnv,
  databaseUrlSecrets,
} from "../../../scripts/support/counter-test-runner.mjs";
import {
  DEFAULT_CHILD_TIMEOUT_MS,
  buildProcessTreeKillPlan,
  resolveChildTimeoutMs,
  terminateProcessTree,
} from "../../../scripts/support/process-tree-runner.mjs";
import { redactDatabaseOutput } from "../../../scripts/support/redact-database-output.mjs";

const USER_PASSWORD = "userinfo_fake_password";
const QUERY_PASSWORD = "query_fake_password";
const ADMIN_URL =
  `postgresql://counter_admin:${USER_PASSWORD}@db.internal:5432/hindsight` +
  `?schema=public&password=${QUERY_PASSWORD}`;
const TEST_URL =
  `postgresql://counter_admin:${USER_PASSWORD}@db.internal:5432/hindsight` +
  `?schema=crm_counter_test_abc123&password=${QUERY_PASSWORD}`;
const TEMPORARY_STORAGE_KEY = "temporary_integration_storage_key";

describe("CRM 计数器 PostgreSQL runner", () => {
  it("完整 URL、userinfo 密码、query 密码和已知 secret 都脱敏", () => {
    const secrets = databaseUrlSecrets([ADMIN_URL, TEST_URL]);
    const output = [
      `admin=${ADMIN_URL}`,
      `test=${TEST_URL}`,
      `password=${USER_PASSWORD}`,
      `query_password=${QUERY_PASSWORD}`,
    ].join("\n");

    const redacted = redactDatabaseOutput(output, secrets);

    expect(redacted).toContain("[REDACTED_DATABASE_URL]");
    expect(redacted.match(/\[REDACTED\]/g)?.length).toBeGreaterThanOrEqual(
      2,
    );
    expect(redacted).not.toContain(ADMIN_URL);
    expect(redacted).not.toContain(TEST_URL);
    expect(redacted).not.toContain(USER_PASSWORD);
    expect(redacted).not.toContain(QUERY_PASSWORD);
  });

  it("child 环境仅使用临时 schema URL，并清除管理密码变量", () => {
    const env = buildCounterChildEnv(
      {
        DATABASE_URL: ADMIN_URL,
        CRM_COUNTER_TEST_DATABASE_URL: ADMIN_URL,
        STORAGE_ENCRYPTION_KEY: "parent-storage-key-must-not-be-reused",
        PGPASSWORD: "unused-admin-password",
        PGPASSFILE: "unused-admin-passfile",
        CI: "false",
      },
      TEST_URL,
      TEMPORARY_STORAGE_KEY,
    );

    expect(env.DATABASE_URL).toBe(TEST_URL);
    expect(env.CRM_COUNTER_TEST_DATABASE_URL).toBe(TEST_URL);
    expect(env.CI).toBe("true");
    expect(env.STORAGE_ENCRYPTION_KEY).toBe(TEMPORARY_STORAGE_KEY);
    expect(env.PGPASSWORD).toBeUndefined();
    expect(env.PGPASSFILE).toBeUndefined();
  });

  it("模拟 child 输出中的连接凭据不会出现在最终日志", () => {
    const rawOutput = [
      `connecting ${ADMIN_URL}`,
      `retrying ${TEST_URL}`,
      `userinfo=${USER_PASSWORD}`,
      `password=${QUERY_PASSWORD}`,
    ].join("\n");
    const redacted = redactDatabaseOutput(
      rawOutput,
      databaseUrlSecrets([ADMIN_URL, TEST_URL]),
    );

    expect(redacted).not.toMatch(
      /userinfo_fake_password|query_fake_password/,
    );
    expect(redacted).not.toMatch(/postgres(?:ql)?:\/\//i);
  });

  it("硬超时默认 10 分钟且只接受正整数覆盖", () => {
    expect(DEFAULT_CHILD_TIMEOUT_MS).toBe(10 * 60 * 1_000);
    expect(resolveChildTimeoutMs(undefined)).toBe(DEFAULT_CHILD_TIMEOUT_MS);
    expect(resolveChildTimeoutMs("120000")).toBe(120_000);
    expect(() => resolveChildTimeoutMs("0")).toThrow("正整数");
    expect(() => resolveChildTimeoutMs("not-a-number")).toThrow("正整数");
  });

  it("Windows 使用 taskkill /T /F，POSIX 使用独立进程组", () => {
    expect(buildProcessTreeKillPlan("win32", 1234)).toEqual({
      kind: "windows-taskkill",
      command: "taskkill",
      args: ["/pid", "1234", "/T", "/F"],
    });
    expect(buildProcessTreeKillPlan("linux", 4321)).toEqual({
      kind: "posix-process-group",
      pid: -4321,
      signal: "SIGKILL",
    });
    expect(() => buildProcessTreeKillPlan("linux", 0)).toThrow("PID");
  });

  it("终止 helper 使用进程树计划且忽略已退出的 ESRCH", async () => {
    const signalProcess = vi.fn((pid: number, signal: NodeJS.Signals) => {
      if (pid === -999) {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      }
      expect(signal).toBe("SIGKILL");
    });

    await expect(
      terminateProcessTree(
        { pid: 999 },
        { platform: "linux", signalProcess },
      ),
    ).resolves.toMatchObject({
      kind: "posix-process-group",
      pid: -999,
    });
  });

  it("Windows 终止 helper 通过 fake child 验证 taskkill 参数", async () => {
    const killer = new EventEmitter() as EventEmitter & {
      kill: ReturnType<typeof vi.fn>;
    };
    killer.kill = vi.fn();
    const spawnProcess = vi.fn(() => killer);
    const operation = terminateProcessTree(
      { pid: 2468 },
      { platform: "win32", spawnProcess },
    );

    killer.emit("close", 0);

    await expect(operation).resolves.toEqual({
      kind: "windows-taskkill",
      command: "taskkill",
      args: ["/pid", "2468", "/T", "/F"],
    });
    expect(spawnProcess).toHaveBeenCalledWith(
      "taskkill",
      ["/pid", "2468", "/T", "/F"],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    );
  });
});
