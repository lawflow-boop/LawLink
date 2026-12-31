"use client";

import { useId, useState } from "react";
import { Scale, Calculator } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioChips } from "@/components/ui/radio-chips";
import { calcCourtFee, numberToChinese, type CourtFeeCaseType, type CourtFeeResult } from "@/lib/legal-calc";

const CASE_TYPES: { value: CourtFeeCaseType; label: string }[] = [
  { value: "PROPERTY", label: "财产案件" },
  { value: "DIVORCE", label: "离婚" },
  { value: "PERSONALITY", label: "人格权" },
  { value: "LABOR", label: "劳动争议" },
  { value: "IP", label: "知识产权" },
  { value: "OTHER", label: "其他非财产" }
];

const AMOUNT_LABELS: Partial<Record<CourtFeeCaseType, string>> = {
  PROPERTY: "诉讼请求金额或价额（元）",
  DIVORCE: "分割财产总额（元，不涉及分割填 0）",
  PERSONALITY: "损害赔偿金额（元，不涉及赔偿填 0）",
  IP: "争议金额或价额（元，无争议金额或价额填 0）"
};

export function CourtFeeCalc() {
  const id = useId();
  const [caseType, setCaseType] = useState<CourtFeeCaseType>("PROPERTY");
  const [amountInput, setAmountInput] = useState("");
  const [result, setResult] = useState<CourtFeeResult | null>(null);
  const [error, setError] = useState("");
  const label = AMOUNT_LABELS[caseType];
  const amount = /^\d{1,12}(?:\.\d{1,2})?$/.test(amountInput.trim()) ? Number(amountInput) : undefined;

  function change(value: string) {
    setAmountInput(value);
    setResult(null);
    setError("");
  }

  function compute() {
    if (label && amount === undefined) {
      setError("请输入非负金额，最多十二位整数、两位小数");
      return;
    }
    if (caseType === "PROPERTY" && !amount) {
      setError("财产案件的诉讼请求金额须大于零");
      return;
    }
    setResult(calcCourtFee({ caseType, amount }));
  }

  return (
    <section className="ll-surface min-w-0 rounded-lg border border-border p-4">
      <header className="mb-4 flex items-center gap-2">
        <Scale className="h-4 w-4 text-primary" strokeWidth={1.8} />
        <h2 className="text-base font-semibold">民事一审案件受理费估算</h2>
      </header>
      <RadioChips size="sm" items={CASE_TYPES} value={caseType} onChange={v => {
        if (v !== caseType) { setCaseType(v); change(""); }
      }} />
      {label && (
        <div className="mt-4">
          <Label htmlFor={id}>{label}</Label>
          <Input id={id} inputMode="decimal" value={amountInput} onChange={e => change(e.target.value)}
            className="mt-1 font-mono" placeholder="如 100000.00" />
          {amount !== undefined && amount > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">大写：{numberToChinese(amount)}</p>
          )}
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <Button onClick={compute} className="h-9 gap-1.5"><Calculator className="h-3.5 w-3.5" />计算</Button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      {result && (
        <div aria-live="polite">
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <ResultCard label="全额" min={result.fee} max={result.feeMax} />
            <ResultCard label="适用简易程序时减半" min={result.feeSimplified} max={result.feeSimplifiedMax} />
          </div>
          <p className="mt-3 text-xs leading-relaxed">{result.note}
            {result.fee !== result.feeMax && "幅度内的具体金额请核对当地标准。"}
          </p>
        </div>
      )}
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        <a href="https://www.court.gov.cn/zixun/xiangqing/5092.html" target="_blank" rel="noreferrer" className="text-primary underline">
          《诉讼费用交纳办法》第十三条、第十六条
        </a>。仅估算受理费，分别四舍五入至分。实际交费以法院通知为准。
      </p>
    </section>
  );
}

const currency = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

function ResultCard({ label, min, max }: { label: string; min: number; max: number }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-muted/20 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 break-all font-mono text-lg font-medium tabular-nums text-primary">
        {currency.format(min)}{min !== max && <> 至 {currency.format(max)}</>}
      </div>
    </div>
  );
}
