// @vitest-environment node

import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  nextSystemCounter: vi.fn(),
  nextSystemCounterWithClient: vi.fn(),
  shParts: vi.fn(),
}));

vi.mock("@/lib/system-counter", () => ({
  nextSystemCounter: mocks.nextSystemCounter,
  nextSystemCounterWithClient: mocks.nextSystemCounterWithClient,
}));

vi.mock("@/lib/ui/sh-time", () => ({
  shParts: mocks.shParts,
}));

import {
  generateClientCode,
  generateClientCodeWithClient,
} from "@/server/clients/code-generator";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.shParts.mockReturnValue({
    y: 2026,
    m: 12,
    d: 5,
    h: 4,
    minute: 0,
  });
});

describe("客户编号生成器", () => {
  it("同事务生成器只调用事务局部计数器并使用上海年份格式", async () => {
    const tx = {} as Prisma.TransactionClient;
    mocks.nextSystemCounterWithClient.mockResolvedValue(12);

    await expect(generateClientCodeWithClient(tx)).resolves.toBe(
      "KH-2026-0012",
    );

    expect(mocks.nextSystemCounterWithClient).toHaveBeenCalledWith(
      tx,
      "client-code-counter-2026",
    );
    expect(mocks.nextSystemCounter).not.toHaveBeenCalled();
  });

  it("既有非事务生成器保持原契约供其他调用方使用", async () => {
    mocks.nextSystemCounter.mockResolvedValue(3);

    await expect(generateClientCode()).resolves.toBe("KH-2026-0003");
    expect(mocks.nextSystemCounter).toHaveBeenCalledWith(
      "client-code-counter-2026",
    );
    expect(mocks.nextSystemCounterWithClient).not.toHaveBeenCalled();
  });
});
