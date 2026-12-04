// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    clientSource: {
      upsert: vi.fn(),
    },
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { ensureClientSource } from "@/server/crm/sources";

describe("ensureClientSource", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.clientSource.upsert.mockResolvedValue({
      id: "source-default",
    });
  });

  it("可在创建事务内复用 Prisma 事务客户端", async () => {
    const tx = {
      clientSource: {
        upsert: vi.fn().mockResolvedValue({ id: "source-tx" }),
      },
    };

    await expect(
      ensureClientSource("老客户介绍", "user-1", tx as never),
    ).resolves.toEqual({ id: "source-tx" });

    expect(tx.clientSource.upsert).toHaveBeenCalledOnce();
    expect(mocks.prisma.clientSource.upsert).not.toHaveBeenCalled();
  });

  it("未传入数据库客户端时仍回退到全局 Prisma", async () => {
    await expect(
      ensureClientSource("老客户介绍", "user-1"),
    ).resolves.toEqual({ id: "source-default" });

    expect(mocks.prisma.clientSource.upsert).toHaveBeenCalledOnce();
  });
});
