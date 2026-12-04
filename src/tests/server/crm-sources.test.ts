// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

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

const expectedUpsertArgs = {
  where: { normalizedName: "老客户介绍" },
  create: {
    name: "老客户介绍",
    normalizedName: "老客户介绍",
    category: "EXISTING_CLIENT",
    createdById: "user-1",
  },
  update: { active: true },
};

describe("ensureClientSource", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.clientSource.upsert.mockResolvedValue({
      id: "source-default",
    });
  });

  it("可在创建事务内复用 Prisma 事务客户端", async () => {
    const tx: Pick<Prisma.TransactionClient, "clientSource"> = {
      clientSource: {
        upsert: vi.fn().mockResolvedValue({ id: "source-tx" }),
      } as Pick<Prisma.TransactionClient, "clientSource">["clientSource"],
    };

    await expect(
      ensureClientSource("老客户介绍", "user-1", tx),
    ).resolves.toEqual({ id: "source-tx" });

    expect(tx.clientSource.upsert).toHaveBeenCalledOnce();
    expect(tx.clientSource.upsert).toHaveBeenCalledWith(expectedUpsertArgs);
    expect(mocks.prisma.clientSource.upsert).not.toHaveBeenCalled();
  });

  it("未传入数据库客户端时仍回退到全局 Prisma", async () => {
    await expect(
      ensureClientSource("老客户介绍", "user-1"),
    ).resolves.toEqual({ id: "source-default" });

    expect(mocks.prisma.clientSource.upsert).toHaveBeenCalledOnce();
    expect(mocks.prisma.clientSource.upsert).toHaveBeenCalledWith(
      expectedUpsertArgs,
    );
  });
});
