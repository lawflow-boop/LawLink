// @vitest-environment node
// P1-05 回归：获业务管理授权的内置岗位律师，财务详情鉴权须透传 grants，
// 读取范围与财务列表一致（MANAGER_GRANTS finance.read:ALL → 全所可见）。
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: { matter: { findFirst: vi.fn(), count: vi.fn() } }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { assertCanAccessMatterFinance } from "@/lib/permissions/index";
import { MANAGER_GRANTS } from "@/lib/roles/catalog";

beforeEach(() => {
  vi.resetAllMocks();
  db.matter.findFirst.mockResolvedValue({ id: "m-other" });
  db.matter.count.mockResolvedValue(1);
});

describe("assertCanAccessMatterFinance grants 透传（P1-05）", () => {
  it("内置律师 + MANAGER_GRANTS：他人案件财务可访问（全所读取范围）", async () => {
    await expect(assertCanAccessMatterFinance("u1", "LAWYER", "m-other", MANAGER_GRANTS)).resolves.toBeUndefined();
    //  visibility filter 为空（hasAllScope finance.read）→ where 不含 OR 归属限制
    const where = db.matter.findFirst.mock.calls[0][0].where;
    expect(where).toEqual({ id: "m-other", deletedAt: null });
  });

  it("内置律师无 grants：他人案件财务不可访问（归属过滤生效）", async () => {
    db.matter.findFirst.mockResolvedValue(null); // 归属过滤后查不到
    await expect(assertCanAccessMatterFinance("u1", "LAWYER", "m-other")).rejects.toThrow("案件不存在");
    const where = db.matter.findFirst.mock.calls[0][0].where;
    expect(where.OR).toBeDefined(); // 含 ownerId/members 归属限制
  });

  it("独立律师 + MANAGER_GRANTS 同样透传", async () => {
    await expect(assertCanAccessMatterFinance("u2", "INDEPENDENT_LAWYER", "m-other", MANAGER_GRANTS)).resolves.toBeUndefined();
    expect(db.matter.findFirst.mock.calls[0][0].where).toEqual({ id: "m-other", deletedAt: null });
  });

  it("FINANCE 岗位不经 grants 分支（自身全所可见）", async () => {
    await expect(assertCanAccessMatterFinance("f1", "FINANCE", "m-other")).resolves.toBeUndefined();
    expect(db.matter.count).toHaveBeenCalled();
    expect(db.matter.findFirst).not.toHaveBeenCalled();
  });
});