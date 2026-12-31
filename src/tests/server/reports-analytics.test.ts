/**
 * v0.22: 报表 analytics 聚合算法测试（纯函数路径）
 *
 * getCaseCycleAnalysis 本身依赖 prisma，重写一个纯函数
 * 版本不现实；这里通过 mock prisma 测算法（中位数、空数据、JS 端聚合）。
 * （getReviewIssueAnalysis 已随 AI 文书审查下线删除，2026-12-25）
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { matterFindManyMock } = vi.hoisted(() => ({
  matterFindManyMock: vi.fn()
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    matter: { findMany: matterFindManyMock }
  }
}));

import { reportAccess } from "@/lib/roles/report-scope";
import { getCaseCycleAnalysis } from "@/server/reports/analytics";

const scope = reportAccess({ id: "u", role: "PRINCIPAL_LAWYER" });
const period = {
  label: "test",
  start: new Date(2026, 0, 1),
  end: new Date(2027, 0, 1)
};

beforeEach(() => {
  matterFindManyMock.mockReset();
});

describe("getCaseCycleAnalysis", () => {
  it("收案优先于建档，上海跨日按自然日计算", async () => {
    matterFindManyMock.mockResolvedValue([
      { category: "CIVIL_COMMERCIAL", intakeDate: new Date("2026-03-01T15:59Z"),
        createdAt: new Date("2026-03-05T00:00Z"), closedAt: new Date("2026-03-01T16:01Z") }
    ]);
    const result = await getCaseCycleAnalysis(period, scope);
    expect(result[0].avgDays).toBe(1);
  });
  it("空 → 空数组", async () => {
    matterFindManyMock.mockResolvedValue([]);
    const r = await getCaseCycleAnalysis(period, scope);
    expect(r).toEqual([]);
  });

  it("民事 5 条计算 avg/median/min/max", async () => {
    const d = (offset: number) => {
      const dt = new Date(2026, 0, 1);
      dt.setDate(dt.getDate() + offset);
      return dt;
    };
    matterFindManyMock.mockResolvedValue([
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(10) }, // 10
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(20) }, // 20
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(30) }, // 30
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(40) }, // 40
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(100) } // 100
    ]);
    const r = await getCaseCycleAnalysis(period, scope);
    expect(r).toHaveLength(1);
    expect(r[0].count).toBe(5);
    expect(r[0].avgDays).toBe(40); // (10+20+30+40+100)/5
    expect(r[0].medianDays).toBe(30); // 中间
    expect(r[0].minDays).toBe(10);
    expect(r[0].maxDays).toBe(100);
  });

  it("偶数样本：中位数取两中间均值", async () => {
    const d = (offset: number) => {
      const dt = new Date(2026, 0, 1);
      dt.setDate(dt.getDate() + offset);
      return dt;
    };
    matterFindManyMock.mockResolvedValue([
      { category: "CRIMINAL", createdAt: d(0), closedAt: d(10) },
      { category: "CRIMINAL", createdAt: d(0), closedAt: d(20) },
      { category: "CRIMINAL", createdAt: d(0), closedAt: d(30) },
      { category: "CRIMINAL", createdAt: d(0), closedAt: d(40) }
    ]);
    const r = await getCaseCycleAnalysis(period, scope);
    expect(r[0].medianDays).toBe(25); // (20+30)/2
  });

  it("多 category 按 count 倒序", async () => {
    const d = (offset: number) => {
      const dt = new Date(2026, 0, 1);
      dt.setDate(dt.getDate() + offset);
      return dt;
    };
    matterFindManyMock.mockResolvedValue([
      { category: "ADMINISTRATIVE", createdAt: d(0), closedAt: d(5) },
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(5) },
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(5) },
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(5) }
    ]);
    const r = await getCaseCycleAnalysis(period, scope);
    expect(r.map((x) => x.category)).toEqual(["CIVIL_COMMERCIAL", "ADMINISTRATIVE"]);
  });

  it("closedAt < createdAt 的脏数据被丢弃", async () => {
    const d = (offset: number) => {
      const dt = new Date(2026, 0, 1);
      dt.setDate(dt.getDate() + offset);
      return dt;
    };
    matterFindManyMock.mockResolvedValue([
      { category: "CIVIL_COMMERCIAL", createdAt: d(10), closedAt: d(5) }, // 脏：-5
      { category: "CIVIL_COMMERCIAL", createdAt: d(0), closedAt: d(10) }
    ]);
    const r = await getCaseCycleAnalysis(period, scope);
    expect(r[0].count).toBe(1);
    expect(r[0].avgDays).toBe(10);
  });
});
