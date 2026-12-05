#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import prismaPackage from "@prisma/client";
import {
  buildCounterChildEnv,
  databaseUrlSecrets,
} from "./support/counter-test-runner.mjs";
import {
  resolveChildTimeoutMs,
  terminateProcessTree,
} from "./support/process-tree-runner.mjs";
import { redactDatabaseOutput } from "./support/redact-database-output.mjs";

const { PrismaClient } = prismaPackage;
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const vitestEntry = path.join(
  repoRoot,
  "node_modules",
  "vitest",
  "vitest.mjs",
);
const prismaCliEntry = path.join(
  repoRoot,
  "node_modules",
  "prisma",
  "build",
  "index.js",
);
const testFile =
  "src/tests/integration/crm-customer-entry.postgres.test.ts";
const counterSchemaPattern = /^crm_counter_test_[a-z0-9_]+$/;
const productionMarker =
  /(^|[-_.])(production|prod|live|shared)([-_.]|$)/i;
const protectedParentEnvKeys = Object.freeze([
  "DATABASE_URL",
  "CRM_COUNTER_TEST_DATABASE_URL",
  "STORAGE_ENCRYPTION_KEY",
  "PGPASSWORD",
  "PGPASSFILE",
]);
const childHardTimeoutMs = resolveChildTimeoutMs(
  process.env.CRM_COUNTER_CHILD_TIMEOUT_MS,
);

let activeChild = null;
let interruptedSignal = null;
let temporaryStorageEncryptionKeyForRedaction = "";
const signalHandlers = new Map();

function registerSignalHandlers() {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const handler = () => {
      interruptedSignal = signal;
      if (activeChild) {
        void terminateProcessTree(activeChild).catch((error) => {
          console.error(
            `终止 ${signal} 集成子进程树失败：${error instanceof Error ? error.message : String(error)}`,
          );
        });
      }
    };
    signalHandlers.set(signal, handler);
    process.once(signal, handler);
  }
}

function removeSignalHandlers() {
  for (const [signal, handler] of signalHandlers) {
    process.removeListener(signal, handler);
  }
  signalHandlers.clear();
}

function parseAdminDatabaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("DATABASE_URL 无效");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("DATABASE_URL 必须使用 PostgreSQL URL");
  }
  let databaseName;
  try {
    databaseName = decodeURIComponent(
      parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "",
    );
  } catch {
    throw new Error("DATABASE_URL 的库名编码无效");
  }
  if (!databaseName) {
    throw new Error("DATABASE_URL 缺少数据库名");
  }
  if (
    productionMarker.test(parsed.hostname) ||
    productionMarker.test(databaseName)
  ) {
    throw new Error("DATABASE_URL 含明显的 production/prod/live/shared 标记");
  }
  return parsed;
}

function assertCounterSchemaName(schemaName) {
  if (
    schemaName === "public" ||
    !counterSchemaPattern.test(schemaName) ||
    productionMarker.test(schemaName)
  ) {
    throw new Error("拒绝非专用 CRM 集成测试 schema");
  }
}

function newCounterSchemaName() {
  const schemaName = `crm_counter_test_${randomBytes(8).toString("hex")}`;
  assertCounterSchemaName(schemaName);
  return schemaName;
}

async function schemaCount(prisma, schemaName) {
  const rows = await prisma.$queryRawUnsafe(
    'SELECT count(*)::int AS "count" FROM pg_namespace WHERE nspname = $1',
    schemaName,
  );
  return Number(rows[0]?.count ?? -1);
}

async function counterSchemaPatternCount(prisma) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS "count"
     FROM pg_namespace
     WHERE nspname LIKE 'crm_counter_test_%'`,
  );
  return Number(rows[0]?.count ?? -1);
}

function quoteSqlIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

async function publicTableSnapshot(prisma) {
  const tableRows = await prisma.$queryRawUnsafe(`
    SELECT c.relname AS "name"
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
    ORDER BY c.relname
  `);
  const snapshot = {
    tables: tableRows.map((row) => String(row.name)),
    fingerprints: {},
  };

  for (const tableName of snapshot.tables) {
    const qualifiedTable =
      `${quoteSqlIdentifier("public")}.${quoteSqlIdentifier(tableName)}`;
    const existsRows = await prisma.$queryRawUnsafe(
      'SELECT to_regclass($1::text) IS NOT NULL AS "exists"',
      qualifiedTable,
    );
    if (!existsRows[0]?.exists) {
      snapshot.fingerprints[tableName] = null;
      continue;
    }
    const rows = await prisma.$queryRawUnsafe(`
      SELECT
        count(*)::text AS "rowCount",
        COALESCE(
          sum(hashtextextended(xmin::text, 0)),
          0
        )::text AS "xminHash"
      FROM ${qualifiedTable}
    `);
    snapshot.fingerprints[tableName] = {
      rowCount: String(rows[0]?.rowCount ?? ""),
      xminHash: String(rows[0]?.xminHash ?? ""),
    };
  }
  return snapshot;
}

function snapshotsEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function captureParentEnvironment() {
  return Object.fromEntries(
    protectedParentEnvKeys.map((key) => [key, process.env[key]]),
  );
}

function parentEnvironmentChanged(before) {
  return protectedParentEnvKeys.some(
    (key) => before[key] !== process.env[key],
  );
}

function pipeRedactedLines(input, destination, secrets) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({
      input,
      crlfDelay: Infinity,
    });
    lines.on("line", (line) => {
      destination.write(
        `${redactDatabaseOutput(line, secrets)}\n`,
      );
    });
    lines.once("error", reject);
    lines.once("close", resolve);
  });
}

async function waitForChildOutput(outputComplete, label) {
  let timeout;
  try {
    await Promise.race([
      outputComplete,
      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          reject(
            new Error(
              `${label} 退出后输出流未在 5000ms 内关闭`,
            ),
          );
        }, 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function runPipedChild(
  label,
  args,
  childEnv,
  secrets,
  timeoutMs = childHardTimeoutMs,
) {
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  activeChild = child;
  const outputComplete = Promise.all([
    pipeRedactedLines(child.stdout, process.stdout, secrets),
    pipeRedactedLines(child.stderr, process.stderr, secrets),
  ]);
  let timedOut = false;
  let killWaitTimer;
  let hardTimeoutTimer;

  try {
    let result;
    let exitError = null;
    try {
      result = await new Promise((resolve, reject) => {
        let settled = false;
        const settle = (callback, value) => {
          if (settled) return;
          settled = true;
          callback(value);
        };

        child.once("error", (error) => settle(reject, error));
        child.once("close", (code, signal) =>
          settle(resolve, { code, signal }),
        );
        hardTimeoutTimer = setTimeout(() => {
          timedOut = true;
          void terminateProcessTree(child).catch((error) => {
            settle(
              reject,
              error instanceof Error
                ? error
                : new Error(String(error)),
            );
          });
          killWaitTimer = setTimeout(() => {
            settle(
              reject,
              new Error(
                `${label} 超过 ${timeoutMs}ms，终止进程树后仍未退出`,
              ),
            );
          }, 5_000);
      }, timeoutMs);
      });
    } catch (error) {
      exitError = error;
    }

    clearTimeout(killWaitTimer);
    let outputError = null;
    try {
      await waitForChildOutput(outputComplete, label);
    } catch (error) {
      outputError = error;
    }
    if (exitError) throw exitError;
    if (timedOut) {
      throw new Error(
        `${label} 超过 ${timeoutMs}ms，已终止进程树`,
      );
    }
    if (outputError) throw outputError;
    if (result.signal) {
      throw new Error(`${label} 因信号 ${result.signal} 退出`);
    }
    return result.code ?? 1;
  } finally {
    clearTimeout(hardTimeoutTimer);
    clearTimeout(killWaitTimer);
    if (activeChild === child) activeChild = null;
  }
}

async function createTemporaryMigrationProject(schemaName) {
  assertCounterSchemaName(schemaName);
  const temporaryRoot = await mkdtemp(
    path.join(os.tmpdir(), "lawlink-crm-migrations-"),
  );
  const sourcePrisma = path.join(repoRoot, "prisma");
  const temporarySchema = path.join(temporaryRoot, "schema.prisma");
  const temporaryMigrations = path.join(temporaryRoot, "migrations");

  try {
    await cp(
      path.join(sourcePrisma, "schema.prisma"),
      temporarySchema,
    );
    await cp(
      path.join(sourcePrisma, "migrations"),
      temporaryMigrations,
      { recursive: true },
    );
    const entries = await readdir(temporaryMigrations, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const migrationFile = path.join(
        temporaryMigrations,
        entry.name,
        "migration.sql",
      );
      const sql = await readFile(migrationFile, "utf8");
      await writeFile(
        migrationFile,
        `SET search_path = "${schemaName}", public;\n${sql}`,
        "utf8",
      );
    }
    return {
      schemaPath: temporarySchema,
      async cleanup() {
        await rm(temporaryRoot, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
}

async function runFullMigrations(
  childEnv,
  secrets,
  migrationSchemaPath,
  timeoutMs,
) {
  const exitCode = await runPipedChild(
    "Prisma migrate deploy",
    [
      prismaCliEntry,
      "migrate",
      "deploy",
      `--schema=${migrationSchemaPath}`,
    ],
    childEnv,
    secrets,
    timeoutMs,
  );
  if (exitCode !== 0) {
    throw new Error(`Prisma migrate deploy 退出码 ${exitCode}`);
  }
}

async function runVitest(childEnv, secrets, timeoutMs) {
  const exitCode = await runPipedChild(
    "Vitest",
    [vitestEntry, "run", testFile],
    childEnv,
    secrets,
    timeoutMs,
  );
  if (exitCode !== 0) {
    throw new Error(`Vitest 退出码 ${exitCode}`);
  }
}

async function main() {
  registerSignalHandlers();
  const runDeadline = Date.now() + childHardTimeoutMs;
  const parentEnvironment = captureParentEnvironment();
  const configuredBaseUrl = process.env.DATABASE_URL?.trim();
  if (!configuredBaseUrl) {
    throw new Error("必须设置 DATABASE_URL 作为管理连接");
  }
  parseAdminDatabaseUrl(configuredBaseUrl);

  const schemaName = newCounterSchemaName();
  const quotedSchema = `"${schemaName}"`;
  let testDatabaseUrl = "";
  let created = false;
  let prisma;
  const errors = [];
  let publicBefore = null;
  let migrationProject = null;

  try {
    prisma = new PrismaClient({
      datasources: { db: { url: configuredBaseUrl } },
    });
    if ((await schemaCount(prisma, schemaName)) !== 0) {
      throw new Error("拒绝已存在的 CRM 集成测试 schema");
    }
    publicBefore = await publicTableSnapshot(prisma);

    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${quotedSchema}`);
    created = true;
    console.log(`CRM_COUNTER_SCHEMA=${schemaName}`);

    const parsedTarget = new URL(configuredBaseUrl);
    parsedTarget.searchParams.set("schema", schemaName);
    testDatabaseUrl = parsedTarget.toString();
    const targetSchema = new URL(testDatabaseUrl).searchParams.get("schema");
    assertCounterSchemaName(targetSchema ?? "");

    const temporaryStorageEncryptionKey =
      randomBytes(32).toString("base64");
    temporaryStorageEncryptionKeyForRedaction =
      temporaryStorageEncryptionKey;
    const childEnv = buildCounterChildEnv(
      process.env,
      testDatabaseUrl,
      temporaryStorageEncryptionKey,
    );
    const secrets = [
      ...databaseUrlSecrets([
        configuredBaseUrl,
        testDatabaseUrl,
        process.env.DATABASE_URL ?? "",
      ]),
      temporaryStorageEncryptionKey,
    ];

    if (interruptedSignal) {
      throw new Error(`收到 ${interruptedSignal}，取消集成测试`);
    }
    migrationProject =
      await createTemporaryMigrationProject(schemaName);
    await runFullMigrations(
      childEnv,
      secrets,
      migrationProject.schemaPath,
      Math.max(1, runDeadline - Date.now()),
    );
    await migrationProject.cleanup();
    migrationProject = null;
    if (interruptedSignal) {
      throw new Error(`收到 ${interruptedSignal}，取消集成测试`);
    }
    await runVitest(
      childEnv,
      secrets,
      Math.max(1, runDeadline - Date.now()),
    );
  } catch (error) {
    errors.push(error);
  } finally {
    if (migrationProject) {
      try {
        await migrationProject.cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (created && prisma) {
      try {
        await prisma.$executeRawUnsafe(
          `DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`,
        );
        const remaining = await schemaCount(prisma, schemaName);
        if (remaining !== 0) {
          throw new Error(`schema 清理后仍存在 ${remaining} 个`);
        }
        const remainingPattern = await counterSchemaPatternCount(prisma);
        if (remainingPattern !== 0) {
          throw new Error(
            `crm_counter_test_% 清理后仍存在 ${remainingPattern} 个`,
          );
        }
        console.log(`CRM_COUNTER_SCHEMA_REMOVED=${schemaName}`);
        console.log("CRM_COUNTER_SCHEMA_PATTERN_REMAINING=0");
      } catch (error) {
        errors.push(error);
      }
    }

    if (prisma && publicBefore) {
      try {
        const publicAfter = await publicTableSnapshot(prisma);
        if (!snapshotsEqual(publicBefore, publicAfter)) {
          throw new Error("public 业务表在集成测试期间发生变化");
        }
        console.log("CRM_PUBLIC_BUSINESS_TABLES_UNCHANGED=true");
      } catch (error) {
        errors.push(error);
      }
    }

    if (parentEnvironmentChanged(parentEnvironment)) {
      errors.push(new Error("集成 runner 修改了受保护的父进程环境变量"));
    } else {
      console.log("CRM_TEST_ENV_RESTORED=true");
    }

    if (prisma) {
      try {
        await prisma.$disconnect();
      } catch (error) {
        errors.push(error);
      }
    }
    removeSignalHandlers();
  }

  if (errors.length > 0) {
    const messages = errors.map((error) =>
      error instanceof Error ? error.message : String(error),
    );
    throw new Error(messages.join("\n"));
  }
}

try {
  await main();
} catch (error) {
  const message = redactDatabaseOutput(
    error instanceof Error ? error.message : String(error),
    databaseUrlSecrets([
      process.env.DATABASE_URL ?? "",
      process.env.CRM_COUNTER_TEST_DATABASE_URL ?? "",
      process.env.STORAGE_ENCRYPTION_KEY ?? "",
      temporaryStorageEncryptionKeyForRedaction,
    ]),
  );
  console.error(`CRM PostgreSQL 集成测试失败：${message}`);
  process.exitCode = 1;
}
