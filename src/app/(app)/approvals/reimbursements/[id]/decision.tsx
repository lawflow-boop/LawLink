"use client";
import {PaymentTaskPicker} from "@/components/matters/payment-task-picker";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { actionErrorMessage } from "@/lib/action-error";
import type { Decision } from "@/lib/approvals/reimbursements";
import { processReimbursement } from "@/server/reimbursements/actions";
import { shDayKey } from "@/lib/ui/sh-time";

const labels = {APPROVE:"批准报销",REJECT:"驳回报销",CANCELLED:"撤回申请",RETURN:"财务退回",TERMINATE:"终止付款",POST:"确认实付记账",REVERSE:"全额冲销"};
export function DecisionPanel({actions,id,summary,matterId,earliestPayment}:{earliestPayment:string|null;matterId?:string|null;actions:Decision["action"][];id:string;summary:string}) {
  const [taskId,setTask]=useState("");
  const [busy,start] = useTransition();
  const [error,setError] = useState("");
  const [note,setNote] = useState("");
  const [paid,setPaid] = useState("");
  const [receipt,setReceipt] = useState("");
  const router = useRouter();
  async function decide(action:Decision["action"]) {
    if (action==="POST" && (!paid || paid>shDayKey(new Date()) || !receipt.trim())) {
      setError("请填写实际付款日和付款凭证号，付款日不能晚于今天");
      return;
    }
    if (action==="POST" && (!earliestPayment || paid < earliestPayment)) {
      setError(earliestPayment ? "付款日不得早于费用发生日或批准日，最早可填 " + earliestPayment : "缺少批准日期，请先核对审批记录");
      return;
    }
    const hint = action==="POST"?"请确认已核验票据并完成实际付款。":action==="TERMINATE"||action==="RETURN"?"请确认尚未付款。":"";
    if (!await confirmDialog({title:labels[action],description:hint+summary+(action==="POST" ? " · "+paid+" · 凭证 "+receipt.trim() : ""),confirmText:"确认"})) return;
    setError("");
    start(async()=>{
      try {
        await processReimbursement({id,action,note,receipt,...(action==="POST"?{paid,taskId:taskId||undefined}:{})});
        router.refresh();
      } catch(err) {setError(actionErrorMessage(err));}
    });
  }
  return <section className="card grid gap-4 p-5 text-sm">
    {actions.includes("POST")&&matterId&&<PaymentTaskPicker matterId={matterId} value={taskId} change={setTask}/>}
    {actions.includes("POST") && <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5"><Label htmlFor="decision-paid">实际付款日</Label><Input id="decision-paid" type="date" min={earliestPayment ?? undefined} max={shDayKey(new Date())} value={paid} onChange={e=>{setPaid(e.target.value);setError("");}}/></div>
      <div className="space-y-1.5"><Label htmlFor="decision-receipt">付款凭证号</Label><Input id="decision-receipt" value={receipt} maxLength={100} onChange={e=>setReceipt(e.target.value)}/></div>
    </div>}
    {actions.includes("REVERSE") && <div className="space-y-1.5"><Label htmlFor="decision-reverse-receipt">冲销凭证号</Label><Input id="decision-reverse-receipt" value={receipt} maxLength={100} onChange={e=>setReceipt(e.target.value)}/></div>}
    <div className="space-y-1.5"><Label htmlFor="decision-note">处理意见</Label><Input id="decision-note" value={note} maxLength={500} onChange={e=>setNote(e.target.value)} placeholder={actions.includes("REVERSE")?"请填写冲销原因":"撤回、驳回、退回或终止须填写原因"}/></div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">{actions.map(action=><Button key={action} disabled={busy} variant={action==="POST"||action==="APPROVE"?"approve":"danger"} onClick={()=>decide(action)}>{labels[action]}</Button>)}</div>
  </section>;
}
