import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { formatCurrency, cn } from "@/lib/utils";
import type { RiskReport } from "@/server/reports/risks";
import type { ReportData } from "@/server/reports/queries";

export function RiskPanel({ risk }: { risk: RiskReport }) {
  const params = useSearchParams();
  const { selected, visible, index, pages } = risk;
  function url(key: string, page = 1) {
    const q = new URLSearchParams(params);
    q.set("risk", key);
    q.set("page", String(page));
    return "/reports?" + q.toString();
  }
  return (
    <section className="ll-surface p-4" aria-label="风险跟进">
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-semibold">风险跟进</h2>
        <span className="text-xs text-muted-foreground">截至 {risk.date} · 不随统计期变化</span>
      </div>
      <nav aria-label="风险分类" className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:flex">
        {risk.categories.map(c => (
          <Link key={c.key} href={url(c.key)} scroll={false} prefetch={false}
            aria-current={selected.key === c.key ? "true" : undefined}
            className={cn("flex flex-1 items-center justify-between gap-1 rounded-md px-3 py-2 text-xs hover:bg-muted",
              selected.key === c.key ? "bg-primary/10 font-medium text-primary ring-1 ring-primary/40" : "bg-muted/50")}>
            {c.label}
            <span className={cn("shrink-0 text-base font-semibold tabular-nums", c.count > 0 && c.key === "overdue" && "text-destructive")}>
              {c.count}<span className="ml-1 text-xs font-normal">{c.unit}</span>
            </span>
          </Link>
        ))}
      </nav>
      <p className="my-3 text-xs leading-5 text-muted-foreground">{selected.hint}</p>
      {selected.key === "approval" ? (
        <div className="flex flex-wrap items-center gap-3 border-t pt-3 text-xs">
          {risk.approvals.map(([label, count]) => <span key={label}>{label} {count} 单</span>)}
          {!selected.count && "暂无等待满 2 天的审批单"}
          <Link className="ml-auto text-primary hover:underline" href="/approvals?tab=pending&focus=aged">查看我待审满 2 天的事项 →</Link>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-xs text-muted-foreground">
            <span>{selected.count ? `统计范围内 ${selected.count} ${selected.unit} · 可查看明细 ${visible} ${selected.unit}` : "暂无此类风险"}</span>
            {visible > 0 && <span>{["soon", "overdue"].includes(selected.key) ? "期限责任人" : "主办律师"} · 点击记录查看案件</span>}
          </div>
          {selected.count > visible && <p className="pb-2 text-xs text-muted-foreground">其余仅计入汇总，查看明细须具备对应案件及业务权限。</p>}
          <ul className="divide-y divide-border">
            {risk.rows.map((row, i) => (
              <li key={row.href + i}>
                <Link href={row.href} prefetch={false} className="grid items-center gap-1 py-2 text-xs hover:text-primary md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_7rem] md:gap-3">
                  <span className="break-words font-medium"><span className="mr-2 text-muted-foreground">{row.code}</span>{row.title}</span>
                  <span className="break-words text-muted-foreground">{row.context}</span>
                  <span className="break-words md:text-right">{row.owner} →</span>
                </Link>
              </li>
            ))}
          </ul>
          {pages > 1 && <nav aria-label="风险明细翻页" className="mt-2 flex items-center justify-end gap-3 text-xs">
            {index > 1 && <Link scroll={false} href={url(selected.key, index - 1)}>上一页</Link>}
            {index} / {pages}
            {index < pages && <Link scroll={false} href={url(selected.key, index + 1)}>下一页</Link>}
          </nav>}
        </>
      )}
    </section>
  );
}

export function TeamPanel({ data }: { data: ReportData }) {
  const { business: b, financeReady } = data;
  const summaries = [
    ["本期律师费净实收", b.netReceived],
    ["本期退款及冲销", b.refundTotal],
    ["当前未收律师费", b.outstanding],
    ["其中已逾期", b.overdue]
  ] as const;
  return (
    <section className="ll-surface p-4">
      <h2 className="text-sm font-semibold">团队经营</h2>
      {financeReady && <dl className="my-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        {summaries.map(([label, value]) => <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={cn("mt-1 break-all text-base font-semibold tabular-nums", label === "其中已逾期" && value > 0 && "text-destructive")}>{formatCurrency(value)}</dd>
        </div>)}
      </dl>}
      <p className="my-2 text-xs leading-5 text-muted-foreground">
        按主办人当前有效团队归集，调岗后历史业务随之调整。
        {financeReady && "净实收按收付款发生日统计，已扣退款及冲销，不含待确认款。未收按有效应收减已核销计算，未定到期日或条件未满足的款项不计逾期。"}
      </p>
      {financeReady && b.unallocated > 0 && (
        <p className="mb-3 text-xs leading-5 text-[var(--amber)]">
          已到账尚未分配 {formatCurrency(b.unallocated)}，催收前请核对相关款项。
          <Link href="/finance/reconciliation" className="ml-2 text-primary hover:underline">核对应收与收款分配 →</Link>
        </p>
      )}
      {b.teams.length ? <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
          <thead className="bg-muted/40 text-muted-foreground"><tr>
            {["团队", "本期新收", "本期结案", "当前在办", ...(financeReady ? ["本期净实收", "当前未收", "其中逾期"] : [])].map(s =>
              <th key={s} className="px-2 py-2 font-normal first:text-left">{s}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-border">
            {b.teams.map(t => <tr key={t.name}>
              <td className="max-w-48 whitespace-normal break-words px-2 py-2 text-left">{t.name}</td>
              {[t.fresh, t.closed, t.active].map((n,i) => <td key={i} className="px-2 py-2">{n}</td>)}
              {financeReady && [t.received, t.outstanding, t.overdue].map((n,i) => (
                <td key={i} className={cn("px-2 py-2", i === 2 && n > 0 && "text-destructive")}>{formatCurrency(n)}</td>
              ))}
            </tr>)}
          </tbody>
        </table>
      </div> : <p className="text-xs text-muted-foreground">当前范围暂无团队经营数据</p>}
    </section>
  );
}
