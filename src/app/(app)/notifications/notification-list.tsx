"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Bell, CheckCheck, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Segmented, Pager } from "@/components/patterns/moan";
import { type getNotificationPage, markAllNotificationsRead, markNotificationRead } from "@/server/notifications/actions";
import { notificationLabel, notificationsChanged } from "@/lib/notifications/display";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { formatDateTime, cn } from "@/lib/utils";
import { actionErrorMessage } from "@/lib/action-error";

type Data = Awaited<ReturnType<typeof getNotificationPage>>;
type View = Parameters<typeof getNotificationPage>[0];
export function NotificationList({data,view}:{data:Data;view:View}) {
  const router = useRouter();
  const [pending,start] = useTransition();
  function read(row?:Data["rows"][number], follow=false) {
    start(async()=>{
      try {
        if (!row) await markAllNotificationsRead();
        else if (!row.read) await markNotificationRead(row.id);
        if (!row?.read) window.dispatchEvent(new Event(notificationsChanged));
        if (follow && row?.href) router.push(row.href);
        else router.refresh();
      } catch(e) { toast.error(actionErrorMessage(e)); }
    });
  }
  return <div className="mo-list">
    <PageHeader title="通知中心" sub="重要通知包含紧急和高优先级消息。标记已读不会办结事项。"
      actions={data.unread>0 && <button className="btn btn-secondary btn-sm" disabled={pending} onClick={async()=>{ if(await confirmDialog({title:"全部标为已读",description:"仅更新通知的阅读状态，不办结关联事项或审批。",confirmText:"标记已读"}))read(); }}>
        <CheckCheck/>全部标为已读（{data.unread}）
      </button>} />
    <Segmented className="mb-3" value={view} items={[
      {key:"all",label:"全部",count:data.all,href:"/notifications"},
      {key:"unread",label:"未读",count:data.unread,href:"/notifications?view=unread"},
      {key:"important",label:"重要",count:data.high,href:"/notifications?view=important"}
    ]}/>
    <section className="card overflow-hidden" aria-label="通知列表" aria-busy={pending}>
      {data.rows.map(row=>{
        const priority = row.priority==="URGENT" ? "紧急" : row.priority==="HIGH" ? "重要" : null;
        const message = <>
          <span className="flex flex-wrap items-center gap-2">
            <span className={cn("badge",row.read?"b-slate":"b-teal")}>{notificationLabel(row)}</span>
            {!row.read && <span className="text-xs font-medium text-[var(--teal-deep)]">未读</span>}
            {priority && <span className={cn("badge",row.priority==="URGENT"?"b-outline-red":"b-amber")}>{priority}</span>}
            <time className="text-xs t-mute">{formatDateTime(row.createdAt)}</time>
          </span>
          <span className={cn("mt-1 block break-words text-[13px]",!row.read&&"font-semibold")}>{row.title}</span>
          {row.content && <span className="mt-1 block whitespace-pre-wrap break-words text-xs leading-relaxed t-mute">{row.content}</span>}
        </>;
        return <div key={row.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--bd-hair)] px-4 py-3">
          {row.href ? <button className="min-w-0 flex-1 basis-56 text-left hover:text-[var(--teal-deep)]"
            disabled={pending} onClick={()=>read(row,true)}>{message}</button> : <div className="min-w-0 flex-1 basis-56">{message}</div>}
          <div className="ml-auto flex items-center">
            {!row.read && <button disabled={pending} className="btn btn-ghost btn-sm" onClick={()=>read(row)}>标为已读</button>}
            {row.href && <button disabled={pending} onClick={()=>read(row,true)} className="btn btn-ghost btn-sm">查看<ChevronRight/></button>}
          </div>
        </div>;
      })}
      {!data.rows.length && <div className="empty"><Bell/><div className="mo-empty-title">
        {view==="unread"?"暂无未读通知":view==="important"?"暂无重要通知":"暂无通知"}
      </div></div>}
      {data.total>0 && <Pager page={data.page} totalPages={data.pages} summary={`共 ${data.total} 条 · 第 ${data.page} / ${data.pages} 页`}
        hrefFor={p=>`/notifications?view=${view}&page=${p}`}/>}
    </section>
  </div>;
}
