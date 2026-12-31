"use client";
import {useState,useTransition,useEffect} from "react";
import {useRouter} from "next/navigation";
import {toast} from "sonner";
import {Dialog,DialogContent,DialogTitle,DialogHeader,DialogDescription,DialogFooter} from "@/components/ui/dialog";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {formatDateTime} from "@/lib/utils";
import {matchProceduresByCaseNumber,canInferProcedure} from "@/lib/sms/procedure-match";
import {noticeTime} from "@/lib/sms/event-time";
import {actionErrorMessage} from "@/lib/action-error";
import {procedureTypeLabel} from "@/lib/enums";
import {hearingOptions,decideSmsSuggestions} from "@/server/sms/confirm-actions";
import type {ReviewInstruction} from "@/server/sms/hearing-review";
import type {SmsRow} from "./sms-types";

type Option=Awaited<ReturnType<typeof hearingOptions>>[number];
type Proposal=SmsRow["suggestions"][number];
type Edit=ReviewInstruction & {include:boolean;procedureId:string;chosen:boolean};
const actions={NEW:"新增开庭",MOVE:"改期",ROOM:"仅变更地点",CANCEL:"取消开庭",REUSE:"同一场次，仅关联"};
function present(g:Proposal){
  return (g.payload??{}) as {title?:string;timeText?:string;dateText?:string;caseNumbers?:string[];room?:string;note?:string};
}
export function NoticeReview({sms,ids,initialProcedures,onClose}:{sms:SmsRow;ids:string[];initialProcedures:Record<string,string>;onClose:()=>void}){
  const rows=sms.suggestions.filter(g=>ids.includes(g.id));
  const procedures=sms.matchedMatter?.procedures??[];
  const router=useRouter();
  const [pending,start]=useTransition();
  const [error,setError]=useState("");
  const [active,setActive]=useState(rows[0]?.id);
  const [options,setOptions]=useState<Option[]|null>(null);
  const [edits,setEdits]=useState<Record<string,Edit>>(()=>Object.fromEntries(rows.map(g=>{
    const v=present(g);
    const numbers=v.caseNumbers?.length?v.caseNumbers:((sms.parsedJson as {caseNumbers?:string[]})?.caseNumbers??[]);
    const hit=matchProceduresByCaseNumber(procedures,numbers);
    return [g.id,{title:v.title??g.suggestedValue??"法院来件",include:true,chosen:false,
      dateText:v.dateText??"",timeText:v.timeText??"",room:v.room??"",mode:"NEW",
      procedureId:initialProcedures[g.id]??(hit.length===1?hit[0].id:canInferProcedure(procedures,numbers)?procedures[0].id:"")}];
  })));
  const hasHearing=rows.some(row=>row.kind==="HEARING");
  useEffect(()=>{
    let alive=true;
    if(hasHearing)hearingOptions(sms.id).then(v=>{if(alive)setOptions(v);}).catch(e=>{if(alive)setError(actionErrorMessage(e));});
    return ()=>{alive=false;};
  },[sms.id,hasHearing]);
  const selected=rows.filter(g=>edits[g.id]?.include);
  const patch=(id:string,data:Partial<Edit>)=>{setEdits(e=>({...e,[id]:{...e[id],...data}}));setError("");};
  const current=rows.find(g=>g.id===active)??rows[0];
  const file=sms.inboundFiles.find(f=>f.id===current?.fileId);
  const ref=file?.documentId?`/api/documents/${file.documentId}/download?inline=1${current?.sourcePage?"#page="+current.sourcePage:""}`:null;
  const submit=()=>start(async()=>{
    try {
      const reviews:Record<string,ReviewInstruction>={},procedureChoices:Record<string,string>={};
      for(const g of selected){
        if(!["HEARING","DEADLINE"].includes(g.kind))continue;
        const e=edits[g.id];
        if(!sms.matchedMatter || !e.procedureId)throw Error("请先核实关联案件及程序");
        if(g.kind==="HEARING"&&(!options||!e.chosen))throw Error("请明确选择开庭处理方式");
        if(e.mode==="NEW"||e.mode==="MOVE")noticeTime(g.kind,e);
        if(e.mode!=="NEW"&&(!e.hearingId||!e.reason?.trim()))throw Error("请选择原场次并注明依据");
        reviews[g.id]={title:e.title,dateText:e.dateText,timeText:e.timeText,mode:e.mode,room:e.room,reason:e.reason,hearingId:e.hearingId,expectedAt:e.expectedAt,revision:e.revision};
        procedureChoices[g.id]=e.procedureId;
      }
      const result=await decideSmsSuggestions({decision:"ACCEPTED",ids:selected.map(r=>r.id),reviews,procedureChoices});
      toast.success(`已应用 ${result.count} 项，未选建议保留待处理`,{description:result.receipt?.join("；")});
      onClose();router.refresh();
    }catch(e){setError(actionErrorMessage(e));}
  });
  return <Dialog open onOpenChange={v=>{if(!v&&!pending)onClose();}}>
    <DialogContent className="max-w-6xl grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-4">
      <DialogHeader><DialogTitle>核对来件与办理结果</DialogTitle><DialogDescription>{sms.matchedMatter?.title??"请先核对案件归属"}　未选项目保留待处理，期限另行核实。</DialogDescription></DialogHeader>
      <div className="grid min-h-0 min-w-0 gap-3 overflow-auto md:grid-cols-2">
        <section className="min-w-0 space-y-2 text-sm md:overflow-auto">
          <h3 className="font-semibold">短信原文</h3><p className="whitespace-pre-wrap break-all">{sms.rawText}</p>
          {file&&<p className="break-all">{file.displayName||file.originalName}　{current.sourcePage?"第 "+current.sourcePage+" 页":"页码待核"}</p>}
          {current?.sourceExcerpt&&<p className="break-all rounded-md bg-muted p-3">来源线索　{current.sourceExcerpt}</p>}
          {ref&&<a className="text-primary underline" href={ref} target="_blank" rel="noreferrer">打开原件</a>}
          {ref&&file&&/^(application\/pdf|image\/(png|jpeg|webp|gif))$/.test(file.mimeType)&&<iframe key={ref} title="来件原件" src={ref} className="h-[35dvh] w-full rounded-md border md:h-[50dvh]"/>}
          {file&&!ref&&<p>附件尚未入卷，请先核对归属及原件。</p>}
        </section>
        <section className="min-w-0 space-y-3 text-sm md:overflow-auto">
          {rows.map(g=>{
            const e=edits[g.id]; if(!e)return null;
            const hearing=g.kind==="HEARING", event=hearing||g.kind==="DEADLINE";
            const candidates=(options??[]).filter(o=>o.procedureId===e.procedureId);
            return <fieldset key={g.id} disabled={pending} onFocus={()=>setActive(g.id)}
              className="min-w-0 space-y-2 rounded-lg border p-3">
              <label className="flex items-start gap-2 font-semibold"><input className="mt-1" type="checkbox" checked={e.include} onChange={ev=>patch(g.id,{include:ev.target.checked})}/><span className="break-all">{g.suggestedValue}</span></label>
              <button type="button" className="text-xs text-primary underline" onClick={()=>setActive(g.id)}>查看此项来源</button>
              {present(g).note&&<p className="break-words text-xs text-muted-foreground">识别说明　{present(g).note}</p>}
              {event&&e.include&&<>
                <select className="h-9 w-full rounded border bg-background" aria-label="办理程序" value={e.procedureId} onChange={ev=>patch(g.id,{procedureId:ev.target.value,chosen:false,hearingId:undefined})}>
                  <option value="">请选办理程序</option>{procedures.map(o=><option key={o.id} value={o.id}>{o.customLabel||procedureTypeLabel[o.type]} {o.caseNumber}</option>)}
                </select>
                {hearing?<select className="h-9 w-full rounded border bg-background" aria-label="开庭处理方式" value={e.chosen?e.mode:""} onChange={ev=>patch(g.id,{mode:ev.target.value as Edit["mode"],chosen:!!ev.target.value,hearingId:undefined})}>
                  <option value="">选择处理方式（已有 {candidates.length} 场）</option>{Object.entries(actions).map(([k,v])=><option disabled={k!=="NEW"&&!candidates.length} key={k} value={k}>{v}</option>)}
                </select>:<p>将生成待核期限，确认前请核对起算事实。</p>}
                {hearing&&e.chosen&&e.mode!=="NEW"&&<>
                  <select aria-label="原开庭场次" className="h-9 w-full rounded border bg-background" value={e.hearingId??""} onChange={ev=>{const h=candidates.find(v=>v.id===ev.target.value);patch(g.id,{hearingId:h?.id,revision:h?.responsibility?.revision,expectedAt:h?.updatedAt.toISOString()});}}>
                    <option value="">选择原开庭场次</option>{candidates.map(h=><option key={h.id} value={h.id}>{formatDateTime(h.startsAt)} {h.title} {h.room}</option>)}
                  </select>
                  <Input value={e.reason??""} placeholder="变更或关联依据（必填）" maxLength={500} onChange={ev=>patch(g.id,{reason:ev.target.value})}/>
                </>}
                {e.mode==="NEW"&&<Input aria-label="事项标题" value={e.title} onChange={ev=>patch(g.id,{title:ev.target.value})}/>}
                {["NEW","MOVE"].includes(e.mode)&&<div className="flex flex-wrap gap-2">
                  <Input aria-label="原文日期" type="date" className="min-w-0 flex-1" value={e.dateText} onChange={ev=>patch(g.id,{dateText:ev.target.value})}/>
                  <Input aria-label="原文时刻" type="time" className="w-32" value={e.timeText??""} onChange={ev=>patch(g.id,{timeText:ev.target.value})}/>
                  {!e.timeText&&<span className="text-xs text-amber-700">{hearing?"时刻待核，补全后才可登记":"仅有日期，未指定截止时刻"}</span>}
                </div>}
                {hearing&&e.mode!=="CANCEL"&&e.mode!=="REUSE"&&<Input aria-label="开庭地点" value={e.room??""} placeholder="开庭地点" onChange={ev=>patch(g.id,{room:ev.target.value})}/>}
              </>}
            </fieldset>;
          })}
        </section>
      </div>
      <DialogFooter>{error&&<p className="mr-auto text-sm text-destructive" role="alert">{error}</p>}
        <Button variant="outline" disabled={pending} onClick={onClose}>返回</Button>
        <Button disabled={pending||!selected.length} onClick={submit}>确认应用 {selected.length} 项</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
