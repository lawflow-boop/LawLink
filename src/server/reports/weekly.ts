import { newMatterWhere } from "./intake-date";
import { matterReadVisibilityFilter, matterFinanceVisibilityFilter, enabledUserWhere } from "@/lib/permissions";
import { resolveRoleUser } from "@/lib/roles/service";
import { getFinanceFacts, periodReceipts, sumAmounts } from "@/server/finance/facts";
/**
 * v0.21: 律师周报数据聚合（per-user 视角）
 *
 * 周定义：周一 00:00:00 → 下周一 00:00:00（半开区间）
 */
import { prisma } from "@/lib/prisma";
import { shDayKey, civilFromKey, civilKey } from "@/lib/ui/sh-time";
import type { ReportPeriod } from "./queries";

export function weekPeriod(now = new Date()): ReportPeriod {
  // 周一 = 0；周界按上海日历日取（容器为 UTC 时本地取日会差一天），半开区间
  const mondayCivil = civilFromKey(shDayKey(now));
  mondayCivil.setDate(mondayCivil.getDate() - (mondayCivil.getDay() + 6) % 7);
  const nextMondayCivil = new Date(mondayCivil);
  nextMondayCivil.setDate(mondayCivil.getDate() + 7);
  const monday = new Date(`${civilKey(mondayCivil)}T00:00:00+08:00`);
  const nextMonday = new Date(`${civilKey(nextMondayCivil)}T00:00:00+08:00`);
  return {
    label: `${civilKey(mondayCivil)} ~ ${civilKey(new Date(nextMondayCivil.getTime() - 86_400_000))}`,
    start: monday,
    end: nextMonday
  };
}

export type LawyerWeeklyDigest = {
  userId: string;
  userName: string;
  period: ReportPeriod;
  newIntake: number;
  closed: number;
  archived: number;
  receivedAmount: number;
};

/**
 * 单个律师本周摘要。复用单条查询，调用方循环。
 */
export async function getLawyerWeeklyDigest(input: {
  userId: string;
  userName: string;
  period?: ReportPeriod;
}): Promise<LawyerWeeklyDigest> {
  const actor = await prisma.user.findFirstOrThrow({ where: { id: input.userId, ...enabledUserWhere }, select: { role: true } });
  const access = await resolveRoleUser(input.userId, actor.role);
  if (!access.enabled) throw new Error("账号或岗位已停用");
  const detail = matterReadVisibilityFilter(input.userId, actor.role, access.rolePermissions);
  const finance = { ownerId: input.userId, deletedAt: null, AND: [detail, matterFinanceVisibilityFilter(input.userId, actor.role, access.rolePermissions)] };
  const period = input.period ?? weekPeriod();

  const [newIntake, closed, archived, fees] = await Promise.all([
    prisma.matter.count({
      where: {
        ...newMatterWhere(period, detail), ownerId: input.userId
      }
    }),
    prisma.matter.count({
      where: {
        ownerId: input.userId, AND: [detail],
        closedAt: { gte: period.start, lt: period.end },
        deletedAt: null
      }
    }),
    prisma.matter.count({
      where: {
        ownerId: input.userId, AND: [detail],
        archivedAt: { gte: period.start, lt: period.end },
        deletedAt: null
      }
    }),
    prisma.feeEntry.aggregate({
      where: {
        type: "RECEIVED",
        confirmState: "CONFIRMED",
        occurredAt: { gte: period.start, lt: period.end },
        matter: finance
      },
      _sum: { amount: true }
    })
  ]);

  const facts=await getFinanceFacts(finance);
  return {
    userId: input.userId,
    userName: input.userName,
    period,
    newIntake,
    closed,
    archived,
    receivedAmount: facts ? sumAmounts(periodReceipts(facts,period.start,period.end)) : fees._sum.amount ? Number(fees._sum.amount) : 0
  };
}

export function formatWeeklyDigestContent(d: LawyerWeeklyDigest): string {
  const parts = [
    `新收 ${d.newIntake} 件`,
    `已结 ${d.closed} 件`,
    `已归档 ${d.archived} 件`,
    `收款 ${d.receivedAmount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 元`
  ];
  return parts.join(" · ");
}
