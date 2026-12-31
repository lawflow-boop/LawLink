"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { actionErrorMessage } from "@/lib/action-error";
import { decideCoordination } from "@/server/conflicts/actions";
import type { CoordinationItem } from "@/server/conflicts/coordination-queue";

function CoordinationForm({item}:{item:CoordinationItem}) {
  const [note,setNote]=useState("");
  const [busy,start]=useTransition();
  const router=useRouter();
  function submit(agree:boolean) {
    if(!note.trim()) return toast.warning("请先填写核对意见");
    const action=item.review ? (agree?"ALLOW":"DENY") : (agree?"AGREE":"DISPUTE");
    start(async()=>{
      try {
        await decideCoordination({checkId:item.checkId,scope:item.scope,action,note});
        toast.success(action==="DISPUTE"?"已提交律所裁决":"已记录协调意见");
        router.refresh();
      } catch(error) { toast.error(actionErrorMessage(error)); }
    });
  }
  return <article className="min-w-0 space-y-2 border-t border-border py-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <b className="break-all">{item.subject}</b>
      <span className="badge b-amber">{item.label}</span>
      <span className="t-xs t-mute">原业务 {item.reference}</span>
    </div>
    <p>{item.relation} · 拟主办 {item.applicant} · 原主办 {item.originalName}</p>
    {item.approximate && <p>名称相似，请先核对是否为同一主体。</p>}
    {item.feedback && <p className="break-words">原主办异议 · {item.feedback}</p>}
    <textarea className="input w-full" rows={2} aria-label="核对意见" placeholder="填写核对依据及意见" maxLength={500}
      disabled={busy} value={note} onChange={e=>setNote(e.target.value)} />
    <div className="flex flex-wrap gap-2">
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={()=>submit(true)}>{item.review?"裁决同意承接":"同意承接"}</button>
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>submit(false)}>{item.review?"裁决不同意承接":"提出异议，转律所裁决"}</button>
    </div>
  </article>;
}

export function CoordinationQueue({items}:{items:CoordinationItem[]}) {
  if(!items.length) return null;
  return <section className="card mb-4 space-y-2 p-4" aria-label="所内业务冲突协调">
    <h2 className="font-semibold">所内业务冲突协调 · 待我处理 {items.length} 项</h2>
    <p className="t-xs t-mute">仅处理所内承办关系。高风险命中仍须另行复核。</p>
    {items.map(i=><CoordinationForm key={i.checkId+i.scope+i.label} item={i}/>)}
  </section>;
}
