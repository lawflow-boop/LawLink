"use client";
import type {MergeCandidate} from "@/server/events/core";

export function RelatedDeliveries({rows,choice,onSelect}:{rows:MergeCandidate[];choice:string;onSelect:(value:string)=>void}) {
  if(!rows.length)return null;
  return <fieldset className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
    <legend className="font-medium">发现其他来源的相似送达，请核对</legend>
    <p>若为同次送达，请追加凭证，原期限不变。确属独立送达时另建记录。</p>
    {rows.map(r=><label key={r.id} className="mt-2 flex gap-2"><input type="radio" checked={choice===r.id} onChange={()=>onSelect(r.id)}/>
      追加到 {r.sourceLabel} · {r.docTypeLabel} · {r.dateKey??"日期待核"}{r.deadlineTitles?.length?" · "+r.deadlineTitles.join("、"):""}</label>)}
    <label className="mt-2 flex gap-2"><input type="radio" checked={choice==="DISTINCT"} onChange={()=>onSelect("DISTINCT")}/>确属独立送达，另建事件</label>
  </fieldset>;
}
