"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { suggestCourtContacts } from "@/server/external-contacts/actions";

export function CourtContactInput({ label, value, className, onChange, onPick }: {
  label: string;
  value: string;
  className: string;
  onChange: (name: string) => void;
  onPick: (name: string, phone: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof suggestCourtContacts>>>([]);
  useEffect(() => {
    if (!open || !value.trim()) return;
    let live = true;
    const timer = setTimeout(() => {
      suggestCourtContacts(value).then(items => {
        if (live) setRows(items);
      }).catch(() => { if (live) setRows([]); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [open, value]);

  return <div onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => { if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
    <Input aria-label={label} value={value} className={className} placeholder="输入姓名、法院或电话"
      onFocus={() => setOpen(true)}
      onChange={e => { setRows([]); setOpen(true); onChange(e.target.value); }} />
    {open && rows.length > 0 && <div className="mt-1 max-h-40 overflow-auto rounded-md border bg-card" aria-label="法院名录">
      {rows.map(row => <button key={row.id} type="button"
        className="block w-full px-3 py-2 text-left text-xs hover:bg-muted focus:bg-muted"
        onClick={() => { onPick(row.name, row.phone ?? ""); setOpen(false); setRows([]); }}>
        {[row.name, row.organization, row.title, row.phone || "未登记电话"].filter(Boolean).join(" · ")}
      </button>)}
    </div>}
  </div>;
}
