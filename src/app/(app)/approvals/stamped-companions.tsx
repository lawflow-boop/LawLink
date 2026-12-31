"use client";
import {useSearchParams} from "next/navigation";
import {useState} from "react";
import type {listStampedCompanions} from "@/server/tasks/actions";
import {CompanionCloseDialog} from "@/components/matters/companion-close-dialog";

type Row = Awaited<ReturnType<typeof listStampedCompanions>>[number];
export function StampedCompanions({rows}:{rows:Row[]}) {
  const [row, select] = useState<Row|null>(null);
  const focus=useSearchParams().get("stamp");
  if(!rows.length)return null;
  return <details open={rows.some(r=>r.taskId===focus)} className="card mb-3 p-3 text-sm">
    <summary className="cursor-pointer font-semibold">用章手续待核验（{rows.length}）</summary>
    <p className="my-2 text-muted-foreground">请核对本人回填的盖章件与本次手续是否对应。同案有多项相同手续时，请先向经办人核实。</p>
    {rows.map(item=><div key={item.taskId} id={`stamp-${item.taskId}`} className="scroll-mt-24 target:bg-[var(--teal-bg)] flex flex-wrap items-center justify-between gap-2 border-t py-2">
      <span>{item.matter.internalCode} · {item.matter.title} · {item.label}</span>
      <button className="btn btn-secondary btn-sm" onClick={()=>select(item)}>核验盖章件</button>
    </div>)}
    {row && <CompanionCloseDialog target={{taskId:row.taskId,gate:"SEAL_BACKFILL",label:row.label}}
      evidence={{stampedSeals:row.stampedSeals,costs:[],documents:[]}} onClose={()=>select(null)}/>}
  </details>;
}
