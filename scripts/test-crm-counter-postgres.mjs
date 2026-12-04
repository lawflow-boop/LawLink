#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import prismaPackage from "@prisma/client";

const { PrismaClient } = prismaPackage;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vitestEntry = path.join(repoRoot, "node_modules", "vitest", "vitest.mjs");
const testFile = "src/tests/integration/crm-customer-entry.postgres.test.ts";
const counterSchemaPattern = /^crm_counter_test_[a-z0-9_]+$/;
const productionMarker = /(^|[-_.])(production|prod|live|shared)([-_.]|$)/i;

let activeChild = null;
let interruptedSignal = null;
const signalHandlers = new Map();

function registerSignalHandlers() {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const handler = () => {
      interruptedSignal = signal;
      if (activeChild && !activeChild.killed) {
        activeChild.kill(signal);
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
    throw new Error("拒绝非专用计数器测试 schema");
  }
}

function newCounterSchemaName() {
  const schemaName = `crm_counter_test_${randomBytes(8).toString("hex")}`;
  assertCounterSchemaName(schemaName);
  return schemaName;
}

function redactError(error, secrets) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret) {
      message = message.split(secret).join("<redacted-url>");
    }
  }
  return message.replace(
    /postgres(?:ql)?:\/\/[^\s]+/gi,
    "<redacted-postgres-url>",
  );
}

function databaseUrlSecrets(rawUrl) {
  const secrets = [rawUrl];
  try {
    const parsed = new URL(rawUrl);
    for (const value of [parsed.password, decodeURIComponent(parsed.password)]) {
      if (value) {
        secrets.push(value);
      }
    }
  } catch {
    // Invalid URLs are never echoed by the sanitized error path.
  }
  return secrets;
}

async function schemaCount(prisma, schemaName) {
  const rows = await prisma.$queryRawUnsafe(
    'SELECT count(*)::int AS "count" FROM pg_namespace WHERE nspname = $1',
    schemaName,
  );
  return Number(rows[0]?.count ?? -1);
}

async function runVitest(testDatabaseUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [vitestEntry, "run", testFile],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          CI: "true",
          CRM_COUNTER_TEST_DATABASE_URL: testDatabaseUrl,
          STORAGE_ENCRYPTION_KEY:
            process.env.STORAGE_ENCRYPTION_KEY ||
            Buffer.alloc(32, 1).toString("base64"),
        },
        stdio: "inherit",
      },
    );
    activeChild = child;
    child.once("error", (error) => {
      activeChild = null;
      reject(error);
    });
    child.once("close", (code, signal) => {
      activeChild = null;
      if (signal) {
        reject(new Error(`Vitest 因信号 ${signal} 退出`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

async function main() {
  registerSignalHandlers();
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
  let primaryError = null;

  try {
    prisma = new PrismaClient({
      datasources: { db: { url: configuredBaseUrl } },
    });
    if ((await schemaCount(prisma, schemaName)) !== 0) {
      throw new Error("拒绝已存在的计数器测试 schema");
    }

    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${quotedSchema}`);
    created = true;
    console.log(`CRM_COUNTER_SCHEMA=${schemaName}`);

    await prisma.$executeRawUnsafe(`
      CREATE TABLE ${quotedSchema}."SystemSetting" (
        "key" TEXT NOT NULL,
        "value" JSONB NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
      )
    `);

    const parsedTarget = new URL(configuredBaseUrl);
    parsedTarget.searchParams.set("schema", schemaName);
    testDatabaseUrl = parsedTarget.toString();
    const targetSchema = new URL(testDatabaseUrl).searchParams.get("schema");
    assertCounterSchemaName(targetSchema ?? "");

    if (interruptedSignal) {
      throw new Error(`收到 ${interruptedSignal}，取消集成测试`);
    }
    const testExit = await runVitest(testDatabaseUrl);
    if (testExit !== 0) {
      throw new Error(`Vitest 退出码 ${testExit}`);
    }
  } catch (error) {
    primaryError = error;
  } finally {
    if (created && prisma) {
      try {
        await prisma.$executeRawUnsafe(
          `DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`,
        );
        const remaining = await schemaCount(prisma, schemaName);
        if (remaining !== 0) {
          throw new Error(`schema 清理后仍存在 ${remaining} 个`);
        }
        console.log(`CRM_COUNTER_SCHEMA_REMOVED=${schemaName}`);
      } catch (error) {
        primaryError = error;
      }
    }
    if (prisma) {
      try {
        await prisma.$disconnect();
      } catch (error) {
        primaryError ??= error;
      }
    }
    removeSignalHandlers();
  }

  if (primaryError) {
    throw primaryError;
  }
}

try {
  await main();
} catch (error) {
  const message = redactError(
    error,
    databaseUrlSecrets(process.env.DATABASE_URL ?? ""),
  );
  console.error(`CRM 计数器 PostgreSQL 测试失败：${message}`);
  process.exitCode = 1;
}
