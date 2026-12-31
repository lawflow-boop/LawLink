"use client";

import { RiskPanel, TeamPanel } from "./management";
import type { RiskReport } from "@/server/reports/risks";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import type { LucideIcon } from "lucide-react";
import { Wallet, Briefcase, Archive, CheckCircle2, Download, CircleAlert, Send, Loader2, Printer } from "lucide-react";
import { matterCategoryLabel, matterCategoryColor } from "@/lib/enums";
import type { ReportData } from "@/server/reports/queries";
import type { CycleStats } from "@/server/reports/analytics";
import { pushWeeklyReportToAll } from "@/server/reports/push-weekly";
import { triggerArchiveOverdueScanNow } from "@/server/cron/manual-triggers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn, formatCurrency } from "@/lib/utils";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { actionErrorMessage } from "@/lib/action-error";

type PeriodKey = "month" | "quarter" | "year" | "lastYear" | "custom";

const PERIOD_LABEL: Record<Exclude<PeriodKey, "custom">, string> = {
  month: "本月",
  quarter: "本季",
  year: "本年",
  lastYear: "上年"
};

export function ReportsView({
  periodKey,
  periodLabel,
  customStart,
  customEnd,
  resolveError,
  data,
  cycle, risk, canScan, canPush, canExport,
  presetLabels
}: {
  periodKey: PeriodKey;
  periodLabel: string;
  customStart?: string;
  customEnd?: string;
  resolveError?: string;
  data: ReportData;
  cycle: CycleStats[];
  risk: RiskReport;
  canScan: boolean;
  canPush: boolean;
  canExport: boolean;
  presetLabels: Record<Exclude<PeriodKey, "custom">, string>;
}) {
  const router = useRouter();
  const sp = useSearchParams();
  const [customOpen, setCustomOpen] = useState(periodKey === "custom");
  const [start, setStart] = useState(customStart ?? "");
  const [end, setEnd] = useState(customEnd ?? "");
  const [pushing, startPushing] = useTransition();
  const [scanning, startScanning] = useTransition();

  async function handleScanOverdue() {
    if (!(await confirmDialog({ title: "立即扫描归档逾期？", description: "扫描已结案超过 30 天未归档的案件，并给主办律师发送预警通知。", confirmText: "开始扫描" }))) return;
    startScanning(async () => {
      try {
        const r = await triggerArchiveOverdueScanNow();
        toast.success(
          `归档逾期扫描完成：${r.scanned} 候选 / ${r.notified} 通知 / ${r.suppressed} 抑制`
        );
      } catch (err) {
        toast.error("扫描失败", { description: actionErrorMessage(err) });
      }
    });
  }

  async function handlePushWeekly() {
    if (!(await confirmDialog({ title: "推送本周报告？", description: "立即给所有主任律师和律师推送本周报告，每人收到一条通知。", confirmText: "推送" }))) return;
    startPushing(async () => {
      try {
        const res = await pushWeeklyReportToAll();
        if (res.failed.length === 0) {
          toast.success(`已推送本周报告（${res.weekLabel}），共 ${res.succeeded} 人`);
        } else {
          toast.warning(
            `部分成功：${res.succeeded} 成功，${res.failed.length} 失败`,
            { description: res.failed.map((f) => f.error).slice(0, 3).join("；") }
          );
        }
      } catch (err) {
        toast.error("推送失败", { description: actionErrorMessage(err) });
      }
    });
  }

  function switchPreset(k: Exclude<PeriodKey, "custom">) {
    const next = new URLSearchParams(sp.toString());
    next.set("period", k);
    next.delete("start");
    next.delete("end");
    router.push(`/reports?${next.toString()}`);
    setCustomOpen(false);
  }

  function applyCustom() {
    if (!start || !end) return;
    const next = new URLSearchParams(sp.toString());
    next.set("period", "custom");
    next.set("start", start);
    next.set("end", end);
    router.push(`/reports?${next.toString()}`);
  }

  const maxCat = data.byCategory.reduce((m, c) => Math.max(m, c.count), 0);

  const exportHref = (() => {
    const q = new URLSearchParams();
    q.set("period", periodKey);
    if (periodKey === "custom" && customStart && customEnd) {
      q.set("start", customStart);
      q.set("end", customEnd);
    }
    return `/api/reports/export?${q.toString()}`;
  })();

  return (
    <div className="oa-reports space-y-4">
      <header className="ll-page-head flex-wrap">
        <div className="shrink-0">
          <h1 className="mo-ph-title">经营报表</h1>
          <p className="ll-page-sub">
            统计期：<span className="text-foreground">{periodLabel}</span>
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 ll-no-print">
          <div className="ll-segmented">
            {(["month", "quarter", "year", "lastYear"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => switchPreset(k)}
                className={cn(
                  "ll-seg shrink-0",
                  periodKey === k ? "ll-seg-active text-primary" : "text-muted-foreground hover:text-foreground"
                )}
                title={presetLabels[k]}
              >
                {PERIOD_LABEL[k]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setCustomOpen((v) => !v)}
              className={cn(
                "ll-seg shrink-0",
                periodKey === "custom" ? "ll-seg-active text-primary" : "text-muted-foreground hover:text-foreground"
              )}
            >
              自定义
            </button>
          </div>
          {canScan && <Button
            size="sm"
            variant="outline"
            onClick={handleScanOverdue}
            disabled={scanning}
            className="gap-1.5"
            title="扫描已结超过 30 天未归档的案件"
          >
            {scanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            扫描归档逾期
          </Button>}
          {canPush && <Button
            size="sm"
            variant="outline"
            onClick={handlePushWeekly}
            disabled={pushing}
            className="gap-1.5"
            title="给所有律师推送本周报告通知"
          >
            {pushing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            推送周报
          </Button>}
          <Button
            size="sm"
            variant="outline"
            onClick={() => window.print()}
            className="gap-1.5"
            title="Cmd/Ctrl+P 同样可触发，可以「另存为 PDF」"
          >
            <Printer className="h-3.5 w-3.5" />
            打印 / PDF
          </Button>
          {canExport && <Button asChild size="sm" className="gap-1.5">
            <Link href={exportHref} prefetch={false} title="按案件详情和导出权限生成，数量可能少于页面汇总">
              <Download className="h-3.5 w-3.5" />
              导出 xlsx
            </Link>
          </Button>}
        </div>
      </header>

      {customOpen && (
        <div className="ll-no-print ll-surface flex flex-wrap items-end gap-2 p-3 text-xs">
          <div>
            <label htmlFor="report-start" className="text-muted-foreground">起始（含）</label>
            <Input id="report-start"
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="mt-0.5 h-8 w-36 text-[12px]"
            />
          </div>
          <span className="pb-2 text-muted-foreground">~</span>
          <div>
            <label htmlFor="report-end" className="text-muted-foreground">结束（含）</label>
            <Input id="report-end"
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="mt-0.5 h-8 w-36 text-[12px]"
            />
          </div>
          <Button size="sm" onClick={applyCustom} disabled={!start || !end}>
            应用
          </Button>
          <span className="ml-2 text-[10px] text-muted-foreground">最大跨度 5 年</span>
        </div>
      )}

      {resolveError && (
        <div className="flex items-start gap-2 rounded-md border border-[var(--amber-line)] bg-[var(--amber-bg)] p-3 text-xs text-[var(--amber)]">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{resolveError}</span>
        </div>
      )}

      {/* KPI */}
      <div className="card oa-kpis">
        <Kpi icon={Briefcase} label="本期新收" hint="按收案日，缺失时用建档日" value={data.kpis.newIntake} color="#1E56C8" />
        <Kpi icon={Wallet} label="当前在办" value={data.kpis.inProgress} color="#96650B" />
        <Kpi icon={CheckCircle2} label="本期已结" hint={data.kpis.closed ? `截至今日已归档 ${data.kpis.archivedOfClosed} 件 · ${(data.kpis.archiveRate * 100).toFixed(1)}%` : undefined} value={data.kpis.closed} color="#1A7F45" />
        <Kpi
          icon={Archive}
          label="本期已归档"
          value={data.kpis.archived}
          color="#6C3FC5"
          hint="含往期结案、本期归档"
        />
      </div>

      <div className={data.financeReady && data.receiptMonths?.length ? "oa-analysis" : undefined}>
        {data.canFinance && data.financeReady && !!data.receiptMonths?.length &&
          <ReceiptGraph key={periodLabel} rows={data.receiptMonths} period={periodLabel} />}
        <RiskPanel risk={risk} />
      </div>
      <TeamPanel data={data} />
      {canExport && <p className="text-xs text-muted-foreground">报表按可见案件汇总，财务数据另按财务权限统计。导出限可查看详情且有导出权限的案件，数量可能少于页面汇总。</p>}

      {/* 类别分布 */}
      <section className="ll-surface p-5">
        <h3 className="mb-3 text-sm font-medium">本期新收 · 类别分布</h3>
        {data.byCategory.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">本期暂无新收案件</p>
        ) : (
          <ul className="space-y-2">
            {data.byCategory.map((c) => {
              const pct = maxCat > 0 ? (c.count / maxCat) * 100 : 0;
              const color = matterCategoryColor[c.category];
              return (
                <li key={c.category} className="flex items-center gap-3 text-xs">
                  <span className="w-16 shrink-0 text-foreground/80">
                    {matterCategoryLabel[c.category]}
                  </span>
                  <div className="flex-1">
                    <div
                      className="h-4 rounded"
                      style={{
                        width: `${pct}%`,
                        minWidth: c.count > 0 ? 8 : 0,
                        backgroundColor: `${color}99`
                      }}
                    />
                  </div>
                  <span className="w-10 shrink-0 font-mono text-right text-foreground">
                    {c.count}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* 客户来源渠道分布（P0-1 第三步） */}
        <section className="ll-surface p-4">
          <h3 className="mb-3 text-sm font-medium">客户来源 · 已关联可见案件</h3>
          {data.byClientSource.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">暂无客户数据</p>
          ) : (
            <ul className="space-y-2">
              {data.byClientSource.slice(0, 8).map((s) => {
                const max = data.byClientSource[0].count || 1;
                const pct = (s.count / max) * 100;
                return (
                  <li key={s.source} className="flex items-center gap-3 text-xs">
                    <span className="w-20 shrink-0 truncate text-foreground/80" title={s.source}>
                      {s.source}
                    </span>
                    <div className="flex-1">
                      <div className="h-4 rounded" style={{ width: `${pct}%`, minWidth: 8, backgroundColor: "#007B7F99" }} />
                    </div>
                    <span className="w-16 shrink-0 font-mono text-right text-foreground" title={`${s.count} 位客户 · 关联 ${s.intakeCount} 件案件`}>
                      {s.count} / {s.intakeCount}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">客户数 / 客户与案件关联次数 · 未记录来源的客户可在客户档案中补录</p>
        </section>

        {/* 律师产出 */}
        <section className="ll-surface p-4">
          <h3 className="mb-3 text-sm font-medium">律师产出 · 本期</h3>
          {data.byLawyer.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">本期无产出数据</p>
          ) : (
            <div className="overflow-x-auto rounded border border-border">
              <table data-stack="" className="w-full whitespace-nowrap text-xs">
                <thead className="bg-muted/30 text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-normal">律师</th>
                    <th className="px-2 py-1.5 text-right font-normal">新收</th>
                    <th className="px-2 py-1.5 text-right font-normal">已结</th>
                    {data.canFinance && <th className="px-2 py-1.5 text-right font-normal">净实收（元）</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.byLawyer.map((r) => (
                    <tr key={r.userId}>
                      <td data-label="律师" className="px-2 py-1.5">{r.name}</td>
                      <td data-label="新收" className="px-2 py-1.5 text-right font-mono">{r.ownedCount}</td>
                      <td data-label="已结" className="px-2 py-1.5 text-right font-mono">{r.closedCount}</td>
                      {data.canFinance && <td data-label="净实收（元）" className="px-2 py-1.5 text-right font-mono">
                        {r.receivedAmount.toLocaleString("zh-CN", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2
                        })}
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 客户应收 */}
        {data.canFinance && <section className="ll-surface min-w-0 p-4 md:col-span-2">
          <h3 className="mb-3 text-sm font-medium">{data.financeReady?"客户应收 · 当前余额":"客户应收 · 本期"}</h3>
          {data.byClientReceivable.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">暂无应收数据</p>
          ) : (
            <div className="overflow-x-auto rounded border border-border">
              <table data-stack="" className="w-full whitespace-nowrap text-xs">
                <thead className="bg-muted/30 text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-normal">客户</th>
                    <th className="px-2 py-1.5 text-right font-normal">应收</th>
                    <th className="px-2 py-1.5 text-right font-normal">{data.financeReady?"已核销":"已收"}</th>
                    <th className="px-2 py-1.5 text-right font-normal">余额</th>
                    {data.financeReady && <th className="px-2 py-1.5 text-right font-normal">其中逾期</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.byClientReceivable.map((r) => (
                    <tr key={r.clientId}>
                      <td data-label="客户" className="px-2 py-1.5">{r.name}</td>
                      <td data-label="应收" className="px-2 py-1.5 text-right font-mono">
                        {r.receivable.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}
                      </td>
                      <td data-label={data.financeReady?"已核销":"已收"} className="px-2 py-1.5 text-right font-mono text-[var(--green)]">
                        {r.received.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}
                      </td>
                      <td data-label="余额"
                        className={cn(
                          "px-2 py-1.5 text-right font-mono",
                          r.balance > 0 ? "text-foreground" : "text-muted-foreground"
                        )}
                      >
                        {r.balance.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}
                      </td>
                      {data.financeReady && <td data-label="其中逾期" className={cn("px-2 py-1.5 text-right tabular-nums", r.overdue > 0 && "text-destructive")}>
                        {r.overdue.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>}
      </div>

      {/* 办案周期分析 */}
      <section className="ll-surface p-5">
        <h3 className="mb-3 text-sm font-medium">办案周期 · 本期已结案件（收案 → 结案）</h3>
        {cycle.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">本期无已结案件</p>
        ) : (
          <div className="overflow-x-auto rounded border border-border">
            <table data-stack="" className="w-full whitespace-nowrap text-xs">
              <thead className="bg-muted/30 text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 text-left font-normal">类别</th>
                  <th className="px-2 py-1.5 text-right font-normal">样本数</th>
                  <th className="px-2 py-1.5 text-right font-normal">均值（天）</th>
                  <th className="px-2 py-1.5 text-right font-normal">中位数（天）</th>
                  <th className="px-2 py-1.5 text-right font-normal">最快（天）</th>
                  <th className="px-2 py-1.5 text-right font-normal">最慢（天）</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {cycle.map((r) => (
                  <tr key={r.category}>
                    <td data-label="类别" className="px-2 py-1.5">{matterCategoryLabel[r.category]}</td>
                    <td data-label="样本数" className="px-2 py-1.5 text-right font-mono">{r.count}</td>
                    <td data-label="均值（天）" className="px-2 py-1.5 text-right font-mono">{r.avgDays}</td>
                    <td data-label="中位数（天）" className="px-2 py-1.5 text-right font-mono">{r.medianDays}</td>
                    <td data-label="最快（天）" className="px-2 py-1.5 text-right font-mono text-[var(--green)]">{r.minDays}</td>
                    <td data-label="最慢（天）" className="px-2 py-1.5 text-right font-mono text-[var(--red)]">{r.maxDays}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  color,
  hint
}: {
  icon: LucideIcon;
  label: string;
  value: number;
  color: string;
  hint?: string;
}) {
  return (
    <div className="card p-3">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-muted-foreground">{label}</span>
        <span
          className="flex h-7 w-7 items-center justify-center rounded-md"
          style={{ backgroundColor: `${color}1F`, color }}
        >
          <Icon className="h-3.5 w-3.5" strokeWidth={1.8} />
        </span>
      </div>
      <div className="mt-1 font-mono text-2xl tabular text-foreground">{value}</div>
      {hint && <div className="mt-0.5 text-[10px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

function ReceiptGraph({rows, period}: {rows: ReportData["receiptMonths"]; period: string}) {
  const [month,setMonth] = useState<string>();
  const selected = rows.find(r => r.month === month);
  const max = Math.max(1,...rows.map(r => Math.abs(r.netReceived)));
  const negative = rows.some(r => r.netReceived < 0);
  return <section className="card oa-graph" aria-label="律师费净实收趋势">
    <div className="oa-line"><h2>律师费净实收</h2><span className="t-xs t-mute">元 · 点击月份核对</span></div>
    <div className="oa-months">
      <div className={cn("oa-bars",negative && "signed")} style={{ minWidth: rows.length * 72 }}>
        {rows.map(r => <button type="button" key={r.month} onClick={() => setMonth(r.month)}
          aria-label={r.month + " 净实收 " + formatCurrency(r.netReceived)} title={formatCurrency(r.netReceived)}>
          <span className="oa-scale">
            <i className={r.netReceived < 0 ? "refund" : undefined}
              style={{ height: Math.abs(r.netReceived) / max * (negative ? 42 : 83) + "%" }}>
              <b>{r.netReceived.toLocaleString("zh-CN",{maximumFractionDigits:2})}</b>
            </i>
          </span>
          <span>{r.month}</span>
        </button>)}
      </div>
    </div>
    <Sheet open={!!selected} onOpenChange={open=>{if(!open)setMonth(undefined);}}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetTitle>{selected?.month} 律师费收款核对</SheetTitle>
        <SheetDescription>统计范围 · {period}，只汇总所选期间内本月的记录。</SheetDescription>
        {selected && <dl className="oa-fields mt-4">
          <div><dt>确认收款</dt><dd>{selected.confirmedCount} 笔</dd></div>
          <div><dt>退款及冲销</dt><dd>{formatCurrency(selected.refundTotal)}</dd></div>
          <div><dt>净实收</dt><dd>{formatCurrency(selected.netReceived)}</dd></div>
        </dl>}
      </SheetContent>
    </Sheet>
  </section>;
}
