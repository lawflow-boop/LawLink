// @vitest-environment node

import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prismaTransaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: mocks.prismaTransaction,
  },
}));

import { nextSystemCounterWithClient } from "@/lib/system-counter";

function transactionClient(
  result: Array<{ nextValue: number }>,
) {
  return {
    $queryRaw: vi.fn().mockResolvedValue(result),
  } as unknown as Prisma.TransactionClient & {
    $queryRaw: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("事务局部 SystemSetting 计数器", () => {
  it("使用单条原子 Prisma.sql upsert 并在传入事务上返回下一个值", async () => {
    const tx = transactionClient([{ nextValue: 7 }]);

    await expect(
      nextSystemCounterWithClient(tx, "client-code-counter-2026"),
    ).resolves.toBe(7);

    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    const query = tx.$queryRaw.mock.calls[0][0];
    expect(query).not.toBeTypeOf("string");
    expect(query.text).toContain('INSERT INTO "SystemSetting"');
    expect(query.text).toContain("$1");
    expect(query.text).not.toContain("client-code-counter-2026");
    expect(query.text).toContain('"key", "value", "updatedAt"');
    expect(query.text).toContain(`jsonb_build_object('value', 1)`);
    expect(query.text).toContain("clock_timestamp()");
    expect(query.text).not.toContain("CURRENT_TIMESTAMP");
    expect(query.text).toContain('ON CONFLICT ("key") DO UPDATE SET');
    expect(query.text).toContain(
      `COALESCE(("SystemSetting"."value"->>'value')::integer, 0) + 1`,
    );
    expect(query.text).toContain("RETURNING");
    expect(query.text).toContain(
      `COALESCE(("SystemSetting"."value"->>'value')::integer, 0)`,
    );
    expect(query.text).toContain(`AS "nextValue"`);
    expect(query.values).toEqual(["client-code-counter-2026"]);
    expect(mocks.prismaTransaction).not.toHaveBeenCalled();
  });

  it("拒绝空结果或非正整数，避免写入无效客户编号", async () => {
    const empty = transactionClient([]);
    await expect(
      nextSystemCounterWithClient(empty, "empty"),
    ).rejects.toThrow("系统计数器返回无效值");

    const decimal = transactionClient([{ nextValue: 1.5 }]);
    await expect(
      nextSystemCounterWithClient(decimal, "decimal"),
    ).rejects.toThrow("系统计数器返回无效值");

    expect(mocks.prismaTransaction).not.toHaveBeenCalled();
  });
});
