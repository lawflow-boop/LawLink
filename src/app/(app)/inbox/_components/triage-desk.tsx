"use client";
import {useTransition,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {dispatchNotice,type triageDesk} from "@/server/sms/triage";
import {formatDateTime} from "@/lib/utils";
import {Button} from "@/components/ui/button";
import {Textarea} from "@/components/ui/textarea";
import {actionErrorMessage} from "@/lib/action-error";
import {toast} from "sonner";

export function TriageDesk({data}:{data:Awaited<ReturnType<typeof triageDesk>>}){
  const [pending,start]=useTransition();
  const form=useRef<HTMLFormElement>(null);
  const router=useRouter();
  const [files,setFiles]=useState(0);
  return <section className="card space-y-3 p-4 text-sm">
    <h2 className="font-semibold">代收与转交</h2>
    <p className="text-muted-foreground">原文和附件送入接收人的私有待匹配区，不自动归案、提取链接或生成日程。</p>
    <form ref={form} className="space-y-3" onSubmit={event=>{
      event.preventDefault();
      const fd=new FormData(event.currentTarget);
      start(async()=>{try{await dispatchNotice(fd);toast.success("已转交通知");form.current?.reset();setFiles(0);router.refresh();}catch(e){toast.error(actionErrorMessage(e));}});
    }}>
      <Textarea aria-label="代收原文" placeholder="粘贴来件原文" name="text" required maxLength={10000}/>
      <Textarea aria-label="转交备注" placeholder="文种、办理提示等（选填）" name="note" maxLength={300}/>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="接收人" name="receiver" className="h-9 max-w-full rounded border bg-background" required>
          <option value="">选择接收人</option>{data.people.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
        <label className="btn btn-secondary cursor-pointer">选择附件{files?`（${files} 份）`:""}<input type="file" multiple name="files" className="sr-only" onChange={e=>setFiles(e.target.files?.length??0)}/></label>
        <Button disabled={pending||!data.people.length}>转交来件</Button>
      </div>
      {!data.people.length&&<p role="alert">暂无可接收人员，请管理员核对律师岗位与日程权限。</p>}
    </form>
    <details><summary className="cursor-pointer">本人最近转交记录（{data.history.length}）</summary>
      {data.history.map(h=><div key={h.id} className="flex flex-wrap gap-3 border-b py-2"><span>{formatDateTime(h.at)}</span><span>{h.name}</span><span>{h.status}</span></div>)}
    </details>
  </section>;
}
