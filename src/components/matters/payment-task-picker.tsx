"use client";
import { useEffect, useState } from "react";
import { paymentChoices } from "@/server/tasks/actions";
import { formatDate } from "@/lib/utils";

export function PaymentTaskPicker({
  matterId,
  value,
  change,
}: {
  matterId: string;
  value: string;
  change: (v: string) => void;
}) {
  const [options, setOptions] = useState<Awaited<ReturnType<typeof paymentChoices>>>([]);
  useEffect(() => {
    let active = true;
    change("");
    paymentChoices(matterId)
      .then((rows) => {
        if (active) setOptions(rows);
      })
      .catch(() => {
        if (active) setOptions([]);
      });
    return () => {
      active = false;
    };
  }, [matterId, change]);
  return options.length ? (
    <label className="block space-y-2 text-sm">
      关联并核验缴费手续（选填）
      <select
        value={value}
        onChange={(e) => change(e.target.value)}
        className="block w-full rounded-md border bg-background p-2"
      >
        <option value="">仅记录本次支出</option>
        {options.map((o, i) => (
          <option key={o.id} value={o.id}>
            {i + 1} · {o.label} · {o.dueAt ? formatDate(o.dueAt) : "日期未定"}
          </option>
        ))}
      </select>
    </label>
  ) : null;
}
