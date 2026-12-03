import Link from "next/link";
import {
  ArrowLeft,
  Clock3,
  Inbox,
  RotateCcw,
  ShieldAlert,
  Users,
} from "lucide-react";
import { getCrmAnalytics } from "@/server/crm/analytics";

function monthBounds(now = new Date()) {
  const shanghai = new Date(now.getTime() + 8 * 3_600_000);
  const from = new Date(
    Date.UTC(shanghai.getUTCFullYear(), shanghai.getUTCMonth(), 1) -
      8 * 3_600_000,
  );
  return { from, to: now };
}

function percent(value: number | null) {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

export default async function CrmAnalyticsPage() {
  const { from, to } = monthBounds();
  const data = await getCrmAnalytics({ from, to });
  const intentTotal =
    data.intentDistribution.A +
    data.intentDistribution.B +
    data.intentDistribution.C;
  const cards = [
    { label: "新销售机会", value: data.newLeads },
    { label: "当前公海", value: data.currentlyPooled },
    { label: "7 日内预警", value: data.warningsNextSevenDays },
    { label: "自动回收", value: data.automaticReclaims },
    { label: "主动退回", value: data.manualReturns },
    { label: "公海领取", value: data.claims },
    { label: "主管分配", value: data.managerAssignments },
    { label: "24 小时首响", value: percent(data.firstResponseRate) },
    {
      label: "平均滞留公海",
      value:
        data.averagePoolToClaimHours === null
          ? "—"
          : `${data.averagePoolToClaimHours.toFixed(1)} 小时`,
    },
    {
      label: "公海转收案",
      value: percent(data.poolToIntakeConversionRate),
    },
  ];

  return (
    <main className="mx-auto max-w-5xl space-y-5">
      <Link
        href="/crm"
        className="inline-flex min-h-11 items-center gap-1 text-sm text-[var(--teal)] no-underline"
      >
        <ArrowLeft aria-hidden="true" size={16} />
        返回客户经营
      </Link>

      <header>
        <p className="text-xs font-medium text-[var(--teal)]">经营分析</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">
          客户转化与公海效率
        </h1>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          {data.scope === "ALL" ? "全所" : "本人"}范围 ·{" "}
          {new Date(data.from).toLocaleDateString("zh-CN")} 至{" "}
          {new Date(data.to).toLocaleDateString("zh-CN")}
        </p>
      </header>

      <section aria-label="核心经营指标" className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {cards.map((card) => (
          <div
            key={card.label}
            className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4"
          >
            <p className="text-xs text-[var(--t-muted)]">{card.label}</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
              {card.value}
            </p>
          </div>
        ))}
      </section>

      <section className="grid gap-3 lg:grid-cols-3">
        <div className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4 lg:col-span-2">
          <div className="flex items-center gap-2">
            <Users aria-hidden="true" size={17} className="text-[var(--teal)]" />
            <h2 className="text-sm font-semibold text-foreground">意向等级分布</h2>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {(["A", "B", "C"] as const).map((level) => {
              const count = data.intentDistribution[level];
              return (
                <div
                  key={level}
                  className="rounded-[10px] bg-[var(--bg-sunken)] p-3"
                >
                  <div className="text-xs text-[var(--t-muted)]">
                    {level} 级意向
                  </div>
                  <div className="mt-1 text-xl font-semibold text-foreground">
                    {count}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--t-faint)]">
                    占已评级 {percent(
                      intentTotal === 0 ? null : (count / intentTotal) * 100,
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
          <div className="flex items-center gap-2">
            <ShieldAlert
              aria-hidden="true"
              size={17}
              className="text-[var(--amber)]"
            />
            <h2 className="text-sm font-semibold text-foreground">执行提醒</h2>
          </div>
          <ul className="mt-3 space-y-2 text-xs leading-5 text-[var(--t-secondary)]">
            <li className="flex gap-2">
              <Clock3 aria-hidden="true" className="mt-0.5 shrink-0" size={14} />
              首响按新机会 24 小时内首次有效跟进计算。
            </li>
            <li className="flex gap-2">
              <RotateCcw aria-hidden="true" className="mt-0.5 shrink-0" size={14} />
              公海滞留时间按最近一次回收到领取的时间计算。
            </li>
            <li className="flex gap-2">
              <Inbox aria-hidden="true" className="mt-0.5 shrink-0" size={14} />
              转化率分子为已关联收案的公海机会。
            </li>
          </ul>
        </div>
      </section>

      <section className="overflow-hidden rounded-[14px] border border-[var(--bd-default)] bg-card">
        <div className="border-b border-[var(--bd-hair)] px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">来源转化</h2>
          <p className="mt-1 text-xs text-[var(--t-muted)]">
            按本期新建销售机会统计，收案以已关联记录为准。
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <caption className="sr-only">
              客户来源的新增销售机会与收案转化统计
            </caption>
            <thead className="bg-[var(--bg-sunken)] text-xs text-[var(--t-muted)]">
              <tr>
                <th className="px-4 py-3 font-medium">来源</th>
                <th className="px-4 py-3 text-right font-medium">新机会</th>
                <th className="px-4 py-3 text-right font-medium">已转收案</th>
                <th className="px-4 py-3 text-right font-medium">转化率</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--bd-hair)]">
              {data.sources.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="px-4 py-8 text-center text-sm text-[var(--t-muted)]"
                  >
                    本期暂无来源数据
                  </td>
                </tr>
              ) : (
                data.sources.map((source) => (
                  <tr key={source.id}>
                    <th scope="row" className="px-4 py-3 font-medium text-foreground">
                      {source.name}
                    </th>
                    <td className="px-4 py-3 text-right tabular-nums text-[var(--t-secondary)]">
                      {source.leads}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-[var(--t-secondary)]">
                      {source.intakes}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-[var(--t-secondary)]">
                      {percent(source.conversionRate)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
