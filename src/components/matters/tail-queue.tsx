"use client";
import { useTransition } from "react";
import { toast } from "sonner";
import { actionErrorMessage } from "@/lib/action-error";
import { type getTailQueue, transferTail } from "@/server/archive/closure-actions";

export function TailQueue({ data }: { data: Awaited<ReturnType<typeof getTailQueue>> }) {
  const [busy, start] = useTransition();
  if (!data) return null;
  return <details id="tail-queue" className="card my-3 p-3 text-sm">
    <summary className="cursor-pointer font-semibold">归档后财务收尾 · 责任交接（{data.plans.length}）</summary>
    {data.plans.map(plan => <form key={plan.matterId + plan.revision}
      className="mt-2 flex flex-wrap items-center gap-2 border-t pt-2"
      onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        start(async () => {
          try {
            await transferTail({matterId:plan.matterId,revision:plan.revision,
              financeOwnerId:String(form.get("owner")),reason:String(form.get("reason"))});
            toast.success("已更新收尾责任人");
          } catch (err) { toast.error(actionErrorMessage(err)); }
        });
      }}>
      <span className="min-w-0 flex-1 basis-64">{plan.matter.internalCode} · {plan.matter.title}　{plan.financeOwner?.name ?? "未指定"}{plan.financeOwner?.active === false && "（已停用）"}</span>
      <select className="mo-toolbar-input" name="owner" aria-label="接任财务收尾人" required defaultValue="">
        <option value="" disabled>{plan.people.length ? "选择接任人" : "无合格接任人，请联系管理员"}</option>
        {plan.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <input className="mo-toolbar-input" name="reason" aria-label="交接原因" placeholder="交接原因" required maxLength={2000}/>
      <button disabled={busy || !plan.people.length} className="btn btn-secondary btn-sm">{plan.financeOwnerId ? "交接收尾" : "补指定收尾人"}</button>
    </form>)}
  </details>;
}
