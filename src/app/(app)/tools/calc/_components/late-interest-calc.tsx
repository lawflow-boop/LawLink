"use client";

import { useId, useState } from "react";
import { Calculator, Coins, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { numberToChinese } from "@/lib/legal-calc";
import { RadioChips } from "@/components/ui/radio-chips";
import { calculateLateInterest, LATE_INTEREST_RULE, lateInterestInputSchema, type LateInterestCalculation, type LateInterestInput } from "@/lib/calculations/late-interest";

export function LateInterestCalc() {
  const prefix = useId();
  const [input, setInput] = useState<LateInterestInput>({ principal: "", startDate: "", endDate: "", baseChanges: [], exclusions: [], ordinaryInterest: null });
  const [ordinaryMode, setOrdinaryMode] = useState<"pending" | "none" | "amount">("pending");
  const [result, setResult] = useState<LateInterestCalculation | null>(null);
  const [error, setError] = useState("");

  function change(next: LateInterestInput) {
    setInput(next);
    setResult(null);
    setError("");
  }
  function compute() {
    const parsed = lateInterestInputSchema.safeParse(input);
    if (!parsed.success) {
      const { path, message } = parsed.error.issues[0];
      const group = path[0] === "baseChanges" ? "基数变更" : path[0] === "exclusions" ? "不计息期间" : "";
      setError(group ? `${group}第 ${Number(path[1]) + 1} 项：${message}` : message);
      return;
    }
    setError("");
    setResult(calculateLateInterest(parsed.data));
  }

  return (
    <section className="ll-surface min-w-0 rounded-lg border border-border p-4">
      <header className="mb-4 flex items-center gap-2">
        <Coins className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.8} />
        <h2 className="text-base font-semibold">迟延履行债务利息</h2>
      </header>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
        加倍部分 = 未清偿计息基数 × 日万分之一点七五 × 计息天数。基数按生效法律文书确定，剔除一般债务利息。请核对文书及履行记录，首末日均计入，同日计一天。
      </p>
      <fieldset className="min-w-0 space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor={`${prefix}-principal`}>初始加倍部分计息基数（元）</Label>
            <Input id={`${prefix}-principal`} inputMode="decimal" value={input.principal} onChange={e => change({ ...input, principal: e.target.value })} className="mt-1 font-mono" placeholder="不含一般债务利息" />
          </div>
          <div>
            <Label htmlFor={`${prefix}-start`}>首个计息日（含当日）</Label>
            <Input id={`${prefix}-start`} type="date" min="2014-08-01" value={input.startDate} onChange={e => change({ ...input, startDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label htmlFor={`${prefix}-end`}>最后计息日（含当日）</Label>
            <Input id={`${prefix}-end`} type="date" min={input.startDate || "2014-08-01"} value={input.endDate} onChange={e => change({ ...input, endDate: e.target.value })} className="mt-1" />
          </div>
        </div>

        <details className="rounded-md border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">分次履行与不计息期间
            {(input.baseChanges.length + input.exclusions.length > 0) && (
              <span className="ml-1 text-xs text-muted-foreground">（变更 {input.baseChanges.length} 项，排除 {input.exclusions.length} 项）</span>
            )}
          </summary>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">分次履行的相应部分计至该次履行完毕日。请核定抵充顺序，填写新基数开始计息的日期。不计息期间需有对应文书或法律依据，重叠日只扣一次。</p>
          {input.baseChanges.map((row, index) => (
            <div key={index} className="mt-3 space-y-2 rounded border border-border p-2">
              <div className="flex items-center justify-between gap-2"><span className="text-xs font-medium">基数变更 {index + 1}</span><Button variant="ghost" size="icon" aria-label={`移除基数变更${index + 1}`} onClick={() => change({ ...input, baseChanges: input.baseChanges.filter((_, i) => i !== index) })}><X className="h-3 w-3" /></Button></div>
              <Label htmlFor={`${prefix}-change-date-${index}`}>新基数自该日起生效（含）</Label>
              <Input id={`${prefix}-change-date-${index}`} type="date" value={row.effectiveDate} onChange={e => change({ ...input, baseChanges: input.baseChanges.map((r, i) => i === index ? { ...r, effectiveDate: e.target.value } : r) })} />
              <Label htmlFor={`${prefix}-change-amount-${index}`}>剩余计息基数（元）</Label>
              <Input id={`${prefix}-change-amount-${index}`} inputMode="decimal" value={row.remainingPrincipal} onChange={e => change({ ...input, baseChanges: input.baseChanges.map((r, i) => i === index ? { ...r, remainingPrincipal: e.target.value } : r) })} />
              <Input aria-label={`基数变更${index + 1}的依据`} placeholder="变更依据：付款记录、冲抵口径等" value={row.reason} onChange={e => change({ ...input, baseChanges: input.baseChanges.map((r, i) => i === index ? { ...r, reason: e.target.value } : r) })} />
            </div>
          ))}
          <Button variant="outline" size="sm" className="mt-3 gap-1" disabled={input.baseChanges.length >= 100} onClick={() => change({ ...input, baseChanges: [...input.baseChanges, { effectiveDate: "", remainingPrincipal: "", reason: "" }] })}><Plus className="h-3 w-3" />基数变更</Button>
          {input.exclusions.map((row, index) => (
            <div key={index} className="mt-3 space-y-2 rounded border border-border p-2">
              <div className="flex items-center justify-between gap-2"><span className="text-xs font-medium">不计息期间 {index + 1}</span><Button variant="ghost" size="icon" aria-label={`移除不计息期间${index + 1}`} onClick={() => change({ ...input, exclusions: input.exclusions.filter((_, i) => i !== index) })}><X className="h-3 w-3" /></Button></div>
              <Label htmlFor={`${prefix}-exclude-start-${index}`}>不计息起日（含）</Label>
              <Input id={`${prefix}-exclude-start-${index}`} type="date" value={row.startDate} onChange={e => change({ ...input, exclusions: input.exclusions.map((r, i) => i === index ? { ...r, startDate: e.target.value } : r) })} />
              <Label htmlFor={`${prefix}-exclude-end-${index}`}>不计息止日（含）</Label>
              <Input id={`${prefix}-exclude-end-${index}`} type="date" value={row.endDate} onChange={e => change({ ...input, exclusions: input.exclusions.map((r, i) => i === index ? { ...r, endDate: e.target.value } : r) })} />
              <Input aria-label={`不计息期间${index + 1}的依据`} placeholder="不计息依据及对应文书" value={row.reason} onChange={e => change({ ...input, exclusions: input.exclusions.map((r, i) => i === index ? { ...r, reason: e.target.value } : r) })} />
            </div>
          ))}
          <Button variant="outline" size="sm" className="ml-2 mt-3 gap-1" disabled={input.exclusions.length >= 100} onClick={() => change({ ...input, exclusions: [...input.exclusions, { startDate: "", endDate: "", reason: "" }] })}><Plus className="h-3 w-3" />不计息期间</Button>
        </details>

        <div className="space-y-2">
          <Label>一般债务利息（依生效文书另计）</Label>
          <RadioChips<typeof ordinaryMode> size="sm" items={[{ value: "pending", label: "尚未核定" }, { value: "none", label: "文书未确定给付" }, { value: "amount", label: "已核定金额" }]} value={ordinaryMode} onChange={mode => {
            if (ordinaryMode === mode) return;
            setOrdinaryMode(mode);
            change({ ...input, ordinaryInterest: mode === "pending" ? null : mode === "none" ? { amount: "0", basis: "生效法律文书未确定给付一般债务利息，依解释第一条不予计算" } : { amount: "", basis: "" } });
          }} />
          {ordinaryMode === "amount" && <>
            <Input aria-label="已核定一般债务利息金额" inputMode="decimal" placeholder="金额（元）" value={input.ordinaryInterest?.amount ?? ""} onChange={e => change({ ...input, ordinaryInterest: { amount: e.target.value, basis: input.ordinaryInterest?.basis ?? "" } })} />
            <Textarea aria-label="一般债务利息依据" placeholder="生效文书条款、起止日、利率及计算方法" value={input.ordinaryInterest?.basis ?? ""} onChange={e => change({ ...input, ordinaryInterest: { amount: input.ordinaryInterest?.amount ?? "", basis: e.target.value } })} />
          </>}
        </div>
        <Button onClick={compute} className="gap-1.5"><Calculator className="h-3.5 w-3.5" />计算</Button>
      </fieldset>

      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      {result && <div className="mt-4 min-w-0 space-y-3" aria-live="polite">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <ResultCard label="计息天数" value={`${result.interestDays} 天`} />
          <ResultCard label="加倍部分债务利息" value={`${result.doubledInterest} 元`} />
        </div>
        <p className="text-xs text-muted-foreground">加倍部分大写：{numberToChinese(result.doubledInterest)}</p>
        <p className="text-xs text-muted-foreground">共 {result.calendarDays} 个日历日，扣除 {result.excludedDays} 天。一般债务利息：{result.ordinaryInterest === null ? "待核定" : `${result.ordinaryInterest} 元`}。</p>
        {result.totalInterest !== null && <p className="text-sm">两项利息合计：{result.totalInterest} 元</p>}
        {result.remainingPrincipalAndInterest !== null && <p className="text-sm">末段计息基数与两项利息之和（未扣期末付款）：<strong className="font-mono tabular-nums">{result.remainingPrincipalAndInterest} 元</strong></p>}
        <div className="overflow-x-auto rounded border border-border">
          <table className="w-full whitespace-nowrap text-left text-xs">
            <caption className="sr-only">加倍部分分段计算明细</caption>
            <thead className="bg-muted/30">
              <tr>
                <th className="p-2">期间（含首末日）</th>
                <th className="p-2">基数（元）</th>
                <th className="p-2">计息天数</th>
                <th className="p-2">利息（元）</th>
              </tr>
            </thead>
            <tbody>
              {result.segments.map(row => (
                <tr key={row.startDate} className="border-t border-border">
                  <td className="p-2">
                    {row.startDate}<br />至 {row.endDate}
                    {row.excluded && <span className="block text-muted-foreground">不计息</span>}
                  </td>
                  <td className="p-2 font-mono">{row.principal}</td>
                  <td className="p-2">{row.interestDays}</td>
                  <td className="p-2 font-mono">{row.interestExact}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">{LATE_INTEREST_RULE.rounding}</p>
      </div>}
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">适用依据：<a href={LATE_INTEREST_RULE.url} target="_blank" rel="noreferrer" className="text-primary underline">法释〔2014〕8号第一至四条、第七条</a>。仅计算人民币金钱债务。2014-08-01 前期间按旧规则另行处理。</p>
    </section>
  );
}

function ResultCard({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-md border border-border bg-muted/20 p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 break-all font-mono text-lg font-medium tabular-nums">{value}</div></div>;
}
