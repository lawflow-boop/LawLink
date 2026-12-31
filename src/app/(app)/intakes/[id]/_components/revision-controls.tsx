'use client';
import {useState} from 'react';
import {useRouter} from 'next/navigation';
import {toast} from 'sonner';
import {Dialog,DialogContent,DialogTitle,DialogHeader,DialogDescription} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {IntakeWizard,type ClientOption} from '../../_components/intake-wizard';
import {getIntakeEditForm,withdrawIntake} from '@/server/intakes/revision-actions';
import {resubmitIntake,voidIntake} from '@/server/intakes/actions';
import {listClients} from '@/server/clients/actions';
import {listActiveColleagues} from '@/server/users/actions';
import { actionErrorMessage } from "@/lib/action-error";
export function RevisionControls({id,status,suggestedNumber,gaps,conflictHint,attachments}:{
  id:string; status:string; suggestedNumber:string; gaps:string[]; conflictHint:string;
  attachments:{id:string; name:string}[];
}){
 const [firmCaseNo,setFirmCaseNo]=useState(suggestedNumber);
 const [submitError,setSubmitError]=useState("");
 const router=useRouter(),[busy,setBusy]=useState(false),[open,setOpen]=useState(false),[withdraw,setWithdraw]=useState(false),[voiding,setVoiding]=useState(false),[reason,setReason]=useState('');
 const [data,setData]=useState<Awaited<ReturnType<typeof getIntakeEditForm>>|null>(null),[clients,setClients]=useState<ClientOption[]>([]),[people,setPeople]=useState<Awaited<ReturnType<typeof listActiveColleagues>>>([]);
 async function edit(){setBusy(true);try{const [form,c,u]=await Promise.all([getIntakeEditForm(id),listClients({pageSize:100}),listActiveColleagues()]);setSubmitError("");setData(form);setClients(c.items.map(x=>({id:x.id,name:x.name,type:x.type})));setPeople(u);setOpen(true);}catch(e){toast.error(e instanceof Error ? actionErrorMessage(e) :'无法打开补正');}finally{setBusy(false);}}
 async function submit(){
   if (!firmCaseNo.trim()) {setSubmitError("请填写所案号"); return;}
   setBusy(true);
   setSubmitError("");
   try {
     const result=await resubmitIntake(id,firmCaseNo);
     if(!result.ok) setSubmitError(result.message);
     else toast.success("本轮申请已固定并送审");
     router.refresh();
   } catch(e) {
     setSubmitError(actionErrorMessage(e) || "送审失败");
     router.refresh();
   } finally { setBusy(false); }
 }
 return <div className="flex flex-wrap items-center gap-2">{['INTAKE','NEEDS_REVISION'].includes(status)&&<><button disabled={busy} className="btn btn-secondary btn-sm" onClick={()=>void edit()}>编辑收案资料</button>
 <label className="inline-flex items-center gap-2 text-sm">
   <span className="shrink-0 text-xs font-medium text-[var(--t-secondary)]">所案号 *</span>
   <Input aria-label="所案号" className="h-[29px] w-52 font-mono text-[12.5px]" required maxLength={100} value={firmCaseNo} onChange={e=>{setFirmCaseNo(e.target.value);setSubmitError("");}} />
 </label>
 <button disabled={busy || gaps.length > 0} className="btn btn-primary btn-sm" onClick={()=>void submit()}>复核并送审</button>
 {(gaps.length > 0 || conflictHint) && <div className="order-last flex basis-full flex-wrap gap-3 text-xs">
   {gaps.length > 0 && <button disabled={busy} className="text-destructive underline" onClick={()=>void edit()}>{gaps.join("，")} · 去补正</button>}
   {conflictHint && <a className="text-primary underline" href="#intake-conflict">{conflictHint} →</a>}
 </div>}
 {attachments.length > 0 && <details className="order-last basis-full text-xs">
   <summary className="cursor-pointer">已上传 {attachments.length} 份附件 · 展开核对</summary>
   <ul className="mt-1 space-y-1">{attachments.map(file => <li className="break-words" key={file.id}>{file.name}</li>)}</ul>
 </details>}
 {submitError && <p className="basis-full text-sm text-destructive" role="alert">{submitError}</p>}</>}{status==='PENDING_CONFIRMATION'&&<button className="btn btn-secondary btn-sm" onClick={()=>setWithdraw(true)}>撤回补正</button>}
 {/* P2-6：草稿态唯一出边此前只有送审，弃置草稿永久滞留收案中页签——作废为终态出口，须填原因并先处置紧急事项 */}
 {status==='INTAKE'&&<button className="btn btn-secondary btn-sm" onClick={()=>{setReason('');setVoiding(true);}}>作废草稿</button>}
 {data&&<IntakeWizard key={`${id}-${data.revision}`} open={open} onOpenChange={setOpen} editing={{id,...data,attachments}} clientOptions={clients} colleagues={people} onSubmitted={()=>router.refresh()}/>}
 <Dialog open={withdraw} onOpenChange={setWithdraw}><DialogContent><DialogHeader><DialogTitle>撤回补正</DialogTitle><DialogDescription>原送审内容保留。撤回成功后才能编辑资料和补充材料。</DialogDescription></DialogHeader><Textarea aria-label="撤回原因" value={reason} onChange={e=>setReason(e.target.value)}/><button disabled={busy||!reason.trim()} className="btn btn-primary" onClick={async()=>{setBusy(true);try{await withdrawIntake(id,reason);setWithdraw(false);router.refresh();}catch(e){toast.error(e instanceof Error ? actionErrorMessage(e) :'撤回失败');}finally{setBusy(false);}}}>撤回申请</button></DialogContent></Dialog>
 <Dialog open={voiding} onOpenChange={setVoiding}><DialogContent><DialogHeader><DialogTitle>作废收案草稿</DialogTitle><DialogDescription>作废后不再出现在「收案中」页签，记录与审计保留可追溯。如有紧急事项须先处置。</DialogDescription></DialogHeader><Textarea aria-label="作废原因" value={reason} onChange={e=>setReason(e.target.value)} placeholder="如：重复登记／当事人放弃委托"/><button disabled={busy||!reason.trim()} className="btn btn-danger" onClick={async()=>{setBusy(true);try{await voidIntake({id,reason});setVoiding(false);toast.success('草稿已作废');router.refresh();}catch(e){toast.error(e instanceof Error ? actionErrorMessage(e) :'作废失败');}finally{setBusy(false);}}}>确认作废</button></DialogContent></Dialog></div>;
}
