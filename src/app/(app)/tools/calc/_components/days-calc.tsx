"use client";

import { useId, useState } from "react";
import { CalendarDays, ArrowRight, Calculator } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioChips } from "@/components/ui/radio-chips";
import { daysBetween, addDays } from "@/lib/legal-calc";
import { shDayKey, civilFromKey, civilKey } from "@/lib/ui/sh-time";

type Mode = "between" | "add";

function validDate(key: string) {
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(key) && civilKey(civilFromKey(key)) === key;
}

export function DaysCalc() {
  const id = useId();
  const [error, setError] = useState("");
  const [mode, setMode] = useState<Mode>("between");

  // 模式 1：两日期之间（日历日一律用「上海日键 + 本地正午」载体，与浏览器时区无关）
  const todayKey = shDayKey(new Date());
  const [dateA, setDateA] = useState(todayKey);
  const [dateB, setDateB] = useState(todayKey);
  const [excludeWeekend, setExcludeWeekend] = useState(false);

  const [between, setBetween] = useState<number | null>(null);
  function computeBetween() {
    if (!validDate(dateA) || !validDate(dateB)) {
      setError("请填写有效的起始日和截止日");
      setBetween(null);
      return;
    }
    setBetween(daysBetween(civilFromKey(dateA), civilFromKey(dateB), excludeWeekend));
  }

  // 模式 2：加减天数
  const [baseDate, setBaseDate] = useState(todayKey);
  const [offset, setOffset] = useState("15");
  const [targetDate, setTargetDate] = useState<Date | null>(null);
  function clearResult() {
    setTargetDate(null);
    setBetween(null);
    setError("");
  }
  function computeTarget() {
    if (!validDate(baseDate) || !/^[+-]?\d+$/.test(offset)) {
      setError("请填写有效的基准日和整数天数");
      return;
    }
    try {
      setTargetDate(addDays(civilFromKey(baseDate), Number(offset)));
    } catch {
      setError("加减天数须为整数，目标年份应在 1000 至 9999 年之间");
    }
  }

  return (
    <section className="ll-surface rounded-lg border border-border p-5">
      <header className="mb-4 flex items-center gap-2">
        <CalendarDays className="h-4 w-4 text-primary" strokeWidth={1.8} />
        <h2 className="text-lg">天数计算</h2>
        <span className="ml-2 text-[10px] text-muted-foreground">
          普通日历运算
        </span>
      </header>

      <RadioChips
        size="sm"
        items={[
          { value: "between", label: "两日期之间" },
          { value: "add", label: "加减天数" }
        ]}
        value={mode}
        onChange={(v) => { clearResult(); setMode(v as Mode); }}
      />

      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        {mode === "between" ? "不含较早日，含较晚日。倒序时取相反数。" : "按自然日加减，零天为当日。"}
        未考虑放假、调休及期限顺延，不能直接确定诉讼期限届满日。
      </p>
      {mode === "between" ? (
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <Label htmlFor={id + "-dateA"} className="text-[11px]">起始日</Label>
              <Input id={id + "-dateA"}
                type="date"
                value={dateA}
                onChange={(e) => { clearResult(); setDateA(e.target.value); }}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor={id + "-dateB"} className="text-[11px]">截止日</Label>
              <Input id={id + "-dateB"}
                type="date"
                value={dateB}
                onChange={(e) => { clearResult(); setDateB(e.target.value); }}
                className="mt-1"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Checkbox
                checked={excludeWeekend}
                onCheckedChange={(v) => { clearResult(); setExcludeWeekend(v === true); }}
              />
              仅计周一至周五
            </label>
            <Button onClick={computeBetween} className="h-9 gap-1.5">
              <Calculator className="h-3.5 w-3.5" />
              计算
            </Button>
          </div>

          {between !== null && (
            <div className="rounded-lg border border-border bg-muted/20 p-4">
              <div className="text-[10px] tracking-wider text-muted-foreground">间隔天数</div>
              <div className="mt-1 font-mono text-[26px] font-medium tabular text-primary">
                {between >= 0 ? between : `-${Math.abs(between)}`} 天
              </div>
              {between < 0 && (
                <p className="mt-1 text-[11px] text-muted-foreground">截止日早于起始日</p>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <Label htmlFor={id + "-baseDate"} className="text-[11px]">基准日</Label>
              <Input id={id + "-baseDate"}
                type="date"
                value={baseDate}
                onChange={(e) => { clearResult(); setBaseDate(e.target.value); }}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor={id + "-offset"} className="text-[11px]">加减天数（可负）</Label>
              <Input id={id + "-offset"}
                type="number"
                value={offset}
                onChange={(e) => { clearResult(); setOffset(e.target.value); }}
                className="mt-1 font-mono"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button onClick={computeTarget} className="h-9 gap-1.5">
              <Calculator className="h-3.5 w-3.5" />
              计算
            </Button>
          </div>

          {targetDate && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/20 p-4">
              <div className="text-center">
                <div className="text-[10px] tracking-wider text-muted-foreground">基准日</div>
                <div className="mt-1 font-mono text-[14px] tabular text-foreground">
                  {baseDate}
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-muted-foreground" />
              <div className="text-center">
                <div className="text-[10px] tracking-wider text-muted-foreground">
                  目标日（{Number(offset) >= 0 ? "+" : ""}{Number(offset)} 天）
                </div>
                <div className="mt-1 font-mono text-[20px] font-medium tabular text-primary">
                  {civilKey(targetDate)}
                </div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">
                  星期{["日", "一", "二", "三", "四", "五", "六"][targetDate.getDay()]}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
    </section>
  );
}
