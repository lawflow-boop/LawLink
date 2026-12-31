'use client';
import { CalendarCheck, ClipboardCheck, Wallet, Archive, FileCheck2 } from "lucide-react";
import {useState,useTransition} from 'react';import {useRouter} from 'next/navigation';import {toast} from 'sonner';
import {getClosureBoard,saveClosure} from '@/server/archive/closure-actions';import {ArchiveWizardDialog} from '@/app/(app)/matters/[id]/_components/archive-wizard';import {Button} from '@/components/ui/button';import {Input} from '@/components/ui/input';import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';import {Textarea} from '@/components/ui/textarea';import {formatDate} from '@/lib/utils';import {shDayKey} from '@/lib/ui/sh-time';
import { actionErrorMessage } from "@/lib/action-error";
export function MatterClosurePanel({matterId,data,onSaved,canExportArchive}:{canExportArchive:boolean;onSaved?:()=>void;matterId:string;data:Awaited<ReturnType<typeof getClosureBoard>>}){
 const router=useRouter(),[pending,start]=useTransition(),[open,setOpen]=useState(false),[reason,setReason]=useState(data?.plan?.reason??''),[date,setDate]=useState(data?.plan?shDayKey(new Date(data.plan.serviceCompletedAt)):shDayKey(new Date())),[owner,setOwner]=useState(data?.plan?.financeOwnerId??'');
 if(!data)return null;
 const archived = data.status === "ARCHIVED";
 const status = archived ? "卷宗已归档" : data.blockers.length ? "仍有待处置事项" : !data.plan
   ? "待保存收尾安排" : !data.plan.current ? "待重新核对"
   : data.financeOpen && !data.plan.financeOwnerId ? "待指定财务收尾人" : "已保存收尾安排";
 const checks = [
   { icon: CalendarCheck, label: "程序与事项", value: data.blockers.length ? "未完成" : "已处置", done: !data.blockers.length },
   { icon: FileCheck2, label: "律师服务", value: data.plan ? formatDate(data.plan.serviceCompletedAt) : "未确认", done: !!data.plan },
   { icon: Wallet, label: "财务", value: data.financeOpen ? "有未结事项" : "已结清", done: !data.financeOpen },
   { icon: Archive, label: "卷宗", value: archived ? "已归档" : "待归档", done: archived }
 ];
 return <section className="card dos-closure">
   <h2><ClipboardCheck size={16}/>结案与归档核对 <span className="badge b-slate">{status}</span></h2>
   <div className="space-y-3">
     <div className="dos-checks">
       {checks.map(({icon: Icon, label, value, done}) => (
         <div key={label} data-done={done}>
           <Icon aria-hidden size={17}/><span>{label}</span><strong>{value}</strong>
         </div>
       ))}
     </div>
     {data.blockers.length > 0 && <ul className="dos-blockers">{data.blockers.map(b => <li key={b}>{b}</li>)}</ul>}
     {data.finance && <details className="dos-balances">
       <summary>财务收尾明细</summary>
       <dl>
         {[["未结应收",data.finance.outstanding], ["未分配收款",data.finance.unallocated],
           ["未结分成",data.finance.commissionBalance], ["发票未关联收款",data.finance.invoiceOutstanding]]
           .map(([label,value]) => <div key={label}><dt>{label}</dt><dd className="mono">¥{value}</dd></div>)}
       </dl>
     </details>}
 {data.plan&&!data.plan.current&&(data.status==='ARCHIVED'
   ?<p className="text-muted-foreground">归档后清单随收尾业务自然变化，属正常现象；如需变更财务收尾人请办理收尾交接，原归档包不受影响。</p>
   :<p className="text-amber-700">清单已变化，请重新核对并保存收尾安排。已送审申请须退回后重新提交。</p>)}
 <p className="t-xs t-mute">{archived ? "原归档包保持固定，后续材料单独补充归档。" : "未结款可指定财务收尾人。未完事项须办结、取消，或落实到关联新案并记录移交。"}</p>
 {data.canSave && data.financeOpen && !data.people.length && <p role="alert" className="text-sm text-amber-700">本案尚无可指定的财务收尾人，请管理员核对在岗人员、财务查看范围和本案访问权限。</p>}
 {data.canSave&&<div className="grid gap-3 sm:grid-cols-2"><label className="space-y-1 block">服务完成日期<Input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label><div className="space-y-1"><span className="block">财务收尾负责人</span><Select value={owner||"__NONE__"} onValueChange={v=>setOwner(v==="__NONE__"?"":v)}><SelectTrigger aria-label="财务收尾负责人"><SelectValue placeholder="无未结财务时可不指定"/></SelectTrigger><SelectContent><SelectItem value="__NONE__">无未结财务时可不指定</SelectItem>{data.people.map(p=><SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select></div><label className="sm:col-span-2 space-y-1 block">服务完成说明及收尾安排<Textarea value={reason} onChange={e=>setReason(e.target.value)}/></label><Button variant="outline" className="w-fit" disabled={pending} onClick={()=>start(async()=>{try{await saveClosure({matterId,revision:data.plan?.revision??null,financeOwnerId:owner||null,serviceCompletedAt:new Date(`${date}T00:00:00+08:00`),reason});toast.success('收尾核对已保存');router.refresh();onSaved?.();}catch(e){toast.error(e instanceof Error ? actionErrorMessage(e) :'保存失败');}})}>{onSaved ? "保存并继续归档" : "保存核对结果"}</Button></div>}
 {data.status==='ARCHIVED'&&data.canSupplement&&!data.archives.some(a=>a.status==='PENDING_REVIEW')&&<Button variant="outline" onClick={()=>setOpen(true)}>提交补充归档</Button>}
 {canExportArchive&&data.archives.filter(a=>a.status==="APPROVED").length>1&&<a className="block underline" href={`/api/archive/${matterId}/export?scope=all`}>导出合卷及总目录</a>}
 {data.archives.map(a=><div key={a.id} className="flex gap-3"><span>{a.archiveNo} · {a.status==='APPROVED'?'已批准':a.status==='REJECTED'?'已驳回':'待审批'}</span>{canExportArchive&&a.status==='APPROVED'&&<a className="underline" href={`/api/archive/${matterId}/export?archiveId=${a.id}`}>导出本次固定卷宗</a>}</div>)}
 <ArchiveWizardDialog matterId={matterId} open={open} onOpenChange={setOpen}/>
 </div></section>;
}
