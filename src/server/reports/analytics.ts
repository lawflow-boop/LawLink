/**
 * v0.22: 报表深入分析
 *
 * - 办案周期：本期已结案件的 结案日减收案日 天数，按 category 统计
 * （AI 审查问题统计已随文书审查下线删除，2026-12-25）
 */
import { shDayKey } from "@/lib/ui/sh-time";
import type { ReportAccess } from "@/lib/roles/report-scope";
import { prisma } from "@/lib/prisma";
import type { MatterCategory } from "@prisma/client";
import type { ReportPeriod } from "./queries";

export type CycleStats = {
  category: MatterCategory;
  count: number;
  avgDays: number;
  medianDays: number;
  minDays: number;
  maxDays: number;
};

/**
 * 计算"收案→结案"周期。本期 closedAt 落入的案件为口径。
 * 用 JS 端排序算中位数（prisma groupBy 不支持中位数）。
 */
export async function getCaseCycleAnalysis(period: ReportPeriod, access: ReportAccess): Promise<CycleStats[]> {
  const closed = await prisma.matter.findMany({
    where: {
      closedAt: { gte: period.start, lt: period.end },
      deletedAt: null, AND: [access.matters]
    },
    select: { category: true, intakeDate: true, createdAt: true, closedAt: true }
  });

  // 按 category 聚合 days 数组
  const byCat = new Map<MatterCategory, number[]>();
  for (const m of closed) {
    if (!m.closedAt) continue;
    const days = (Date.parse(shDayKey(m.closedAt)) - Date.parse(shDayKey(m.intakeDate ?? m.createdAt))) / 86400_000;
    if (days < 0) continue;
    if (!byCat.has(m.category)) byCat.set(m.category, []);
    byCat.get(m.category)!.push(days);
  }

  const out: CycleStats[] = [];
  for (const [cat, arr] of byCat) {
    arr.sort((a, b) => a - b);
    const sum = arr.reduce((s, v) => s + v, 0);
    const avg = arr.length > 0 ? sum / arr.length : 0;
    const median =
      arr.length === 0
        ? 0
        : arr.length % 2 === 1
          ? arr[(arr.length - 1) / 2]
          : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2;
    out.push({
      category: cat,
      count: arr.length,
      avgDays: Math.round(avg * 10) / 10,
      medianDays: Math.round(median * 10) / 10,
      minDays: arr[0],
      maxDays: arr[arr.length - 1]
    });
  }
  return out.sort((a, b) => b.count - a.count);
}
