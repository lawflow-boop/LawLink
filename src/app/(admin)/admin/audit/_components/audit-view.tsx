"use client";

import { useTransition } from "react";
import { auditActionLabel, auditTargetLabel } from "@/lib/audit-labels";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { AdminPageHeader } from "@/components/layout/admin-page-header";
import { formatDateTime } from "@/lib/utils";
import type { listAuditLogs } from "@/server/settings/actions";

type Filters = { action: string; userId: string; targetUserId: string; days: string };

const actionColor: Record<string, string> = {
  LOGIN: "#1E56C8",
  MATTER_CREATE: "#1A7F45",
  MATTER_CLOSE: "#96650B",
  MATTER_ARCHIVE: "#6C3FC5",
  MATTER_DELETE: "#B42318",
  CLIENT_CREATE: "#1A7F45",
  CLIENT_DELETE: "#B42318",
  CONFLICT_CHECK_RUN: "#96650B",
  FEE_ENTRY_CREATE: "#1A7F45",
  USER_CREATE: "#1A7F45",
  USER_DEACTIVATE: "#B42318",
  USER_PASSWORD_RESET: "#96650B"
};

function colorFor(action: string) {
  if (actionColor[action]) return actionColor[action];
  if (action.endsWith("_CREATE") || action.endsWith("_ADD")) return "#1A7F45";
  if (action.endsWith("_DELETE") || action.endsWith("_DEACTIVATE")) return "#B42318";
  if (action.endsWith("_UPDATE") || action.endsWith("_EDIT")) return "#96650B";
  if (action.endsWith("_VIEW")) return "#98A3AD";
  return "#1E56C8";
}

export function AuditView({
  items, distinctActions, userOptions, initialFilters, page, limit, total
}: Awaited<ReturnType<typeof listAuditLogs>> & { initialFilters: Filters }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { action, userId, targetUserId, days } = initialFilters;
  function updateUrl(next: Partial<Filters>, nextPage = 1) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...initialFilters, ...next })) {
      if (value !== "ALL" && !(key === "days" && value === "30")) params.set(key, value);
    }
    if (nextPage > 1) params.set("page", String(nextPage));
    startTransition(() => router.replace(params.size ? `/admin/audit?${params}` : "/admin/audit"));
  }

  function accountFilter(key: "userId" | "targetUserId", label: string) {
    return <Select disabled={pending} value={initialFilters[key]} onValueChange={value => updateUrl({ [key]: value })}>
      <SelectTrigger aria-label={label} className="h-9 w-48 bg-background">
        <span className="shrink-0 text-muted-foreground">{label}</span><SelectValue placeholder="未知账号" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="ALL">全部</SelectItem>
        {userOptions.map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
      </SelectContent>
    </Select>;
  }

  return (
    <div className="space-y-4">
      <AdminPageHeader title="审计日志" sub={<>当前筛选下 <b>{total}</b> 条 · 可分别追溯谁执行了操作、哪个账号发生了变更</>} />

      <div className="flex flex-wrap items-center gap-3 card p-3">
        <Select disabled={pending} value={action} onValueChange={value => updateUrl({ action: value })}>
          <SelectTrigger aria-label="操作类型" className="h-9 w-56 bg-background"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">全部操作</SelectItem>
            {[...new Set(action === "ALL" ? distinctActions : [action, ...distinctActions])].map(a =>
              <SelectItem key={a} value={a}>{auditActionLabel(a)}</SelectItem>)}
          </SelectContent>
        </Select>
        {accountFilter("userId", "操作人")}
        {accountFilter("targetUserId", "被操作账号")}
        <Select disabled={pending} value={days} onValueChange={value => updateUrl({ days: value })}>
          <SelectTrigger aria-label="时间范围" className="h-9 w-32 bg-background">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">近 7 天</SelectItem>
            <SelectItem value="30">近 30 天</SelectItem>
            <SelectItem value="90">近 90 天</SelectItem>
            <SelectItem value="365">近 1 年</SelectItem>
          </SelectContent>
        </Select>

        {(action !== "ALL" || targetUserId !== "ALL" || page > 1 || userId !== "ALL" || days !== "30") && (
          <Button variant="ghost" size="sm" onClick={() => updateUrl({ action: "ALL", days: "30", userId: "ALL", targetUserId: "ALL" })} className="gap-1">
            <RotateCcw className="h-3.5 w-3.5" />
            重置
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card py-16 text-center">
          <p className="text-sm text-muted-foreground">没有匹配的审计记录</p>
        </div>
      ) : (
        <ul className="space-y-1.5">
          {items.map((it) => {
            const color = colorFor(it.action);
            return (
              <li
                key={it.id}
                className="flex items-start gap-3 rounded-md border border-border bg-card px-4 py-2.5"
              >
                <span
                  className="mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: color, boxShadow: `0 0 6px ${color}` }}
                />
                <div className="flex-1 overflow-hidden">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className="font-mono text-[10px]"
                      style={{ borderColor: `${color}50`, color }}
                    >
                      {auditActionLabel(it.action)}
                    </Badge>
                    {it.targetType && (
                      <span className="font-mono text-xs text-muted-foreground">
                        {auditTargetLabel(it.targetType)} {it.targetName}
                      </span>
                    )}
                    {it.targetId && (
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {it.targetId.slice(0, 8)}
                      </span>
                    )}
                  </div>
                  {it.summary && <p className="mt-1 text-xs">{it.summary}</p>}
                  <details className="mt-1 text-xs text-muted-foreground">
                    <summary className="cursor-pointer">技术详情</summary>
                    <pre className="mt-1 max-h-48 overflow-auto font-mono text-[10px]">
                      {JSON.stringify({ action: it.action, targetType: it.targetType }, null, 2)}
                    </pre>
                  </details>
                </div>
                <div className="text-right text-xs">
                  <div>{it.user?.name ?? "—"}</div>
                  <div className="font-mono text-[10px] text-muted-foreground tabular">
                    {formatDateTime(it.createdAt)}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {(total > limit || page > 1) && <div className="flex items-center justify-end gap-3 text-xs">
        <Button size="sm" variant="outline" disabled={pending || page <= 1} onClick={() => updateUrl({}, page - 1)}>上一页</Button>
        第 {page} 页 · 共 {Math.max(1, Math.ceil(total / limit))} 页
        <Button size="sm" variant="outline" disabled={pending || page * limit >= total} onClick={() => updateUrl({}, page + 1)}>下一页</Button>
      </div>}
    </div>
  );
}
