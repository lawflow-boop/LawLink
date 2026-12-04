/**
 * SystemSetting 原子计数器（serializable 防并发冲突）+ 序列化失败重试。
 *
 * PostgreSQL 的 Serializable 隔离要求应用侧处理序列化冲突（错误码 40001，
 * Prisma 抛 P2034）并重试整个事务——此前发号器没有重试路径，并发建档时
 * 偶发冲突会直接把错误抛给用户（报告 P0-6 验证项发现）。
 * 这里统一为带重试的事务计数器，client / matters 发号器共用；
 * 重试次数有限并带抖动退避，避免恢复瞬间请求风暴。
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const SERIALIZATION_RETRY = Object.freeze({
  maxAttempts: 4,
  baseDelayMs: 25
});

function isSerializationConflict(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2034";
}

export async function nextSystemCounter(key: string): Promise<number> {
  let attempt = 0;
  for (;;) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const existing = await tx.systemSetting.findUnique({ where: { key } });
          const current = (existing?.value as { value?: number })?.value ?? 0;
          const incremented = current + 1;
          await tx.systemSetting.upsert({
            where: { key },
            update: { value: { value: incremented } },
            create: { key, value: { value: incremented } }
          });
          return incremented;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );
    } catch (err) {
      if (!isSerializationConflict(err) || ++attempt >= SERIALIZATION_RETRY.maxAttempts) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 25);
      await new Promise((r) => setTimeout(r, SERIALIZATION_RETRY.baseDelayMs * 2 ** attempt + jitter));
    }
  }
}

/**
 * 在调用方现有事务上原子递增 SystemSetting 计数器。
 *
 * 不得在此函数内开启事务：CRM 客户创建已经持有外层交互事务，受限连接池
 * 下嵌套获取第二个连接会自锁。INSERT ... ON CONFLICT 的单条语句由
 * PostgreSQL 行锁串行化，计数器回滚与调用方事务保持一致。
 */
export async function nextSystemCounterWithClient(
  tx: Prisma.TransactionClient,
  key: string
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ nextValue: number }>>(Prisma.sql`
    INSERT INTO "SystemSetting" ("key", "value", "updatedAt")
    VALUES (
      ${key},
      jsonb_build_object('value', 1),
      clock_timestamp()
    )
    ON CONFLICT ("key") DO UPDATE SET
      "value" = jsonb_build_object(
        'value',
        COALESCE(("SystemSetting"."value"->>'value')::integer, 0) + 1
      ),
      "updatedAt" = clock_timestamp()
    RETURNING
      COALESCE(("SystemSetting"."value"->>'value')::integer, 0)
        AS "nextValue"
  `);
  const nextValue = rows[0]?.nextValue;
  if (!Number.isSafeInteger(nextValue) || nextValue < 1) {
    throw new Error("系统计数器返回无效值");
  }
  return nextValue;
}
