"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Bell } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  getNotifications,
  getUnreadCount,
  markNotificationRead,
  markAllNotificationsRead,
} from "@/server/notifications/actions";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { notificationLabel, notificationsChanged } from "@/lib/notifications/display";
import { toast } from "sonner";

const priorityColors: Record<string, string> = {
  URGENT: "text-[var(--red)]",
  HIGH: "text-[var(--amber)]",
  NORMAL: "",
  LOW: "text-muted-foreground",
};

export function NotificationPopover() {
  const [unread, setUnread] = useState(0);
  const [notifications, setNotifications] = useState<Awaited<ReturnType<typeof getNotifications>>>([]);
  const [open, setOpen] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const router = useRouter();

  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [canEnable,setCanEnable] = useState(false);
  const sequence = useRef({version:0});
  const latest = useRef<Date | null>(null);

  const poll = useCallback(async () => {
    const version = ++sequence.current.version;
    try {
      const [count,list] = await Promise.all([getUnreadCount(),getNotifications({limit:20,unreadFirst:true})]);
      if (version!==sequence.current.version) return;
      setFailed(false);
      setUnread(count);
      setNotifications(list);
      setTypeFilter(old=>list.some(n=>notificationLabel(n)===old) ? old : null);
      // 只提示首次同步后新收到的消息，旧未读翻入前 20 条不会重新弹出。
      const previous = latest.current;
      const newest = list.reduce((d,n)=>n.createdAt>d?n.createdAt:d, previous ?? new Date(0));
      latest.current = newest;
      if (previous && list.some(n=>!n.read && n.createdAt>previous) &&
          "Notification" in window && Notification.permission==="granted") {
        try {
          const popup = new Notification("LawLink 有新通知", {
            body:"请登录工作台查看。", tag:"lawlink-inbox", icon:"/favicon.ico"
          });
          popup.onclick = ()=>{window.focus();router.push("/notifications?view=unread");popup.close();};
        } catch {
          // 部分移动浏览器只支持服务工作线程通知，站内消息已经同步成功。
          toast.info("有新通知，请在站内查看");
        }
      }
    } catch {
      if (version===sequence.current.version) setFailed(true);
    }
  }, [router]);

  useEffect(()=>{
    const current = sequence.current;
    setCanEnable("Notification" in window && Notification.permission==="default");
    void poll();
    window.addEventListener(notificationsChanged,poll);
    const timer = setInterval(poll,60_000);
    return ()=>{
      current.version++;
      clearInterval(timer);
      window.removeEventListener(notificationsChanged,poll);
    };
  },[poll]);

  function handleOpen(value:boolean) {
    setOpen(value);
    if (value) { setTypeFilter(null); void poll(); }
  }

  async function read(row?:typeof notifications[number]) {
    if (busy) return;
    setBusy(true);
    try {
      if (!row) await markAllNotificationsRead();
      else if (!row.read) await markNotificationRead(row.id);
      if (!row?.read) {
        void poll();
        if (!row?.href) router.refresh();
      }
      if (row?.href) {
        setOpen(false);
        router.push(row.href);
      }
    } catch { toast.error("通知更新失败，请重试"); }
    finally { setBusy(false); }
  }
  async function enableDesktop() {
    try {
      const result = await Notification.requestPermission();
      setCanEnable(result==="default");
      if (result==="granted") toast.success("已开启桌面提醒");
      else toast.info("仍可在站内查看通知");
    } catch { toast.error("请检查浏览器的通知权限"); }
  }

  return (
    <Popover open={open} onOpenChange={handleOpen}>
      <PopoverTrigger asChild>
        <button
          className="btn btn-secondary btn-icon relative"
          aria-label={unread > 0 ? `通知（${unread} 条未读）` : "通知"}
        >
          <Bell strokeWidth={1.8} />
          {unread > 0 && (
            <span className="absolute right-[7px] top-[7px] h-[7px] w-[7px] rounded-full border-[1.5px] border-white bg-[var(--red)]" aria-hidden />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-24px)] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">通知 · 未读 {unread}</span>
          {unread > 0 && (
            <button
              disabled={busy} onClick={()=>void read()}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              全部已读
            </button>
          )}
        </div>
        {failed && <button className="px-3 py-2 text-xs text-destructive" onClick={()=>void poll()}>同步失败，点击重试</button>}
        {(() => {
          const presentTypes = Array.from(new Set(notifications.map(notificationLabel)));
          if (presentTypes.length <= 1) return null;
          return (
            <div className="flex flex-wrap gap-1 border-b px-3 py-1.5">
              <button
                onClick={() => setTypeFilter(null)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs transition-colors",
                  typeFilter === null
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:border-input hover:bg-muted hover:text-foreground"
                )}
              >
                全部
              </button>
              {presentTypes.map((t) => (
                <button
                  key={t}
                  onClick={() => setTypeFilter(t === typeFilter ? null : t)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-xs transition-colors",
                    typeFilter === t
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border text-muted-foreground hover:border-input hover:bg-muted hover:text-foreground"
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
          );
        })()}
        <div className="max-h-80 overflow-y-auto">
          {(() => {
            const list = typeFilter
              ? notifications.filter((n) => notificationLabel(n) === typeFilter)
              : notifications;
            if (list.length === 0) {
              return (
                <div className="px-3 py-8 text-center text-sm text-muted-foreground">
                  {typeFilter ? `没有「${typeFilter}」类通知` : "暂无通知"}
                </div>
              );
            }
            return list.map((n) => (
              <button
                key={n.id}
                disabled={busy} onClick={() => void read(n)}
                className={cn(
                  "flex w-full gap-2.5 border-b px-3 py-2.5 text-left transition-colors hover:bg-muted",
                  !n.read && "bg-primary/5"
                )}
              >
                <span className="badge b-slate shrink-0 self-start">{notificationLabel(n)}</span>
                <div className="min-w-0 flex-1">
                  <div className={cn("text-[13px] leading-snug", !n.read && "font-medium", priorityColors[n.priority])}>
                    {n.priority==="URGENT" ? "紧急 · " : n.priority==="HIGH" ? "重要 · " : ""}{n.title}
                  </div>
                  {n.content && (
                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                      {n.content}
                    </div>
                  )}
                  <div className="mt-0.5 text-[11px] text-muted-foreground/60">
                    {formatTime(n.createdAt)}
                  </div>
                </div>
                {!n.read && <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
              </button>
            ));
          })()}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
            {unread>0 && <Link href="/notifications?view=unread" className="text-xs text-primary" onClick={()=>setOpen(false)}>查看未读</Link>}
            {canEnable && <button className="text-xs t-mute" onClick={enableDesktop}>开启桌面提醒</button>}
            <Link href="/notifications" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen(false)}>
              查看全部通知
            </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function formatTime(date: Date | string): string {
  const d = new Date(date);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}天前`;
  return d.toLocaleDateString("zh-CN", { month: "short", day: "numeric", timeZone: "Asia/Shanghai" });
}
