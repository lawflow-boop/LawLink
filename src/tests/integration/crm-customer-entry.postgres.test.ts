// @vitest-environment node

import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextSystemCounterWithClient } from "@/lib/system-counter";
import { resolveCounterPostgresConfig } from "@/tests/integration/counter-schema-postgres-config";

const postgresConfig = resolveCounterPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;

let prisma: PrismaClient;
const counterKeys = new Set<string>();

function newCounterKey() {
  const key = `client-code-counter-integration-${randomUUID()}`;
  counterKeys.add(key);
  return key;
}

function readCounterValue(value: Prisma.JsonValue) {
  const parsed = value as { value?: unknown };
  if (
    typeof parsed.value !== "number" ||
    !Number.isSafeInteger(parsed.value)
  ) {
    throw new Error("测试计数器值不是安全整数");
  }
  return parsed.value;
}

beforeAll(() => {
  if (!testDatabaseUrl) return;
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
});

afterAll(async () => {
  if (!prisma) return;
  try {
    const keys = [...counterKeys];
    if (keys.length > 0) {
      await prisma.systemSetting.deleteMany({
        where: { key: { in: keys } },
      });
      const remaining = await prisma.systemSetting.count({
        where: { key: { in: keys } },
      });
      if (remaining !== 0) {
        throw new Error(`计数器测试键清理失败：剩余 ${remaining} 条`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}, 120_000);

if (postgresConfig.mode === "fail") {
  describe("CRM 客户编号 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "CRM 客户编号事务集成",
  () => {
    it("事务回滚不消耗编号，后续事务从同一持久化值继续", async () => {
      const key = newCounterKey();
      const rollbackMarker = randomUUID();
      await prisma.systemSetting.create({
        data: {
          key,
          value: { value: 10 },
          updatedAt: new Date("2000-01-01T00:00:00.000Z"),
        },
      });

      await expect(
        prisma.$transaction(
          async (tx) => {
            await expect(
              nextSystemCounterWithClient(tx, key),
            ).resolves.toBe(11);
            throw new Error(rollbackMarker);
          },
          { timeout: 5_000 },
        ),
      ).rejects.toThrow(rollbackMarker);

      const rolledBack = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(readCounterValue(rolledBack.value)).toBe(10);

      await expect(
        prisma.$transaction(
          (tx) => nextSystemCounterWithClient(tx, key),
          { timeout: 5_000 },
        ),
      ).resolves.toBe(11);

      const committed = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(committed.value).toEqual({ value: 11 });
    }, 15_000);

    it("同一事务连续递增，JSONB 保持对象并刷新 updatedAt", async () => {
      const key = newCounterKey();
      const originalUpdatedAt = new Date("2000-01-01T00:00:00.000Z");
      await prisma.systemSetting.create({
        data: {
          key,
          value: { value: 0 },
          updatedAt: originalUpdatedAt,
        },
      });

      const values = await prisma.$transaction(
        async (tx) => [
          await nextSystemCounterWithClient(tx, key),
          await nextSystemCounterWithClient(tx, key),
        ],
        { timeout: 5_000 },
      );

      expect(values).toEqual([1, 2]);
      const stored = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(stored.value).toEqual({ value: 2 });
      expect(stored.updatedAt.getTime()).toBeGreaterThan(
        originalUpdatedAt.getTime(),
      );
    }, 15_000);

    it("并发生成无重复且最终值等于成功事务数", async () => {
      const key = newCounterKey();
      const transactionCount = 12;
      const values = await Promise.all(
        Array.from({ length: transactionCount }, () =>
          prisma.$transaction(
            (tx) => nextSystemCounterWithClient(tx, key),
            { timeout: 15_000 },
          ),
        ),
      );

      expect([...values].sort((left, right) => left - right)).toEqual(
        Array.from(
          { length: transactionCount },
          (_, index) => index + 1,
        ),
      );
      const stored = await prisma.systemSetting.findUniqueOrThrow({
        where: { key },
      });
      expect(stored.value).toEqual({ value: transactionCount });
    }, 30_000);

    it("connection_limit=1 时事务内计数不申请第二个连接", async () => {
      const singleConnectionUrl = new URL(testDatabaseUrl!);
      singleConnectionUrl.searchParams.set("connection_limit", "1");
      const singleConnectionPrisma = new PrismaClient({
        datasources: { db: { url: singleConnectionUrl.toString() } },
      });
      const key = newCounterKey();

      try {
        const nextValue = await singleConnectionPrisma.$transaction(
          async (tx) => {
            const value = await nextSystemCounterWithClient(tx, key);
            const probe = await tx.$queryRaw<Array<{ probe: number }>>(
              Prisma.sql`SELECT 1::integer AS "probe"`,
            );
            expect(probe).toEqual([{ probe: 1 }]);
            return value;
          },
          { timeout: 5_000, maxWait: 5_000 },
        );

        expect(nextValue).toBe(1);
        const stored =
          await singleConnectionPrisma.systemSetting.findUniqueOrThrow({
            where: { key },
          });
        expect(stored.value).toEqual({ value: 1 });
      } finally {
        await singleConnectionPrisma.$disconnect();
      }
    }, 15_000);
  },
);
