// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: queryRaw,
  },
}));

import { GET } from "@/app/api/ready/route";

describe("GET /api/ready", () => {
  beforeEach(() => {
    queryRaw.mockReset();
  });

  it("数据库可用时返回 ready 且禁止缓存", async () => {
    queryRaw.mockResolvedValueOnce([{ "?column?": 1 }]);

    const response = await GET();
    const sql = Array.from(
      queryRaw.mock.calls[0]?.[0] as TemplateStringsArray,
    ).join("");

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sql).toContain("SELECT 1");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      status: "ready",
      database: "ok",
    });
  });

  it("数据库不可用时返回 503 且不泄漏内部错误", async () => {
    queryRaw.mockRejectedValueOnce(new Error("connection refused at 10.0.0.5"));

    const response = await GET();

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      status: "not_ready",
      database: "unavailable",
    });
  });
});
