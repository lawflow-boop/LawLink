"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Cloud, CloudOff, LoaderCircle, RefreshCw } from "lucide-react";
import {
  clearCrmOutbox,
  inspectCrmOutbox,
  removeCrmOutboxItem,
  type QueuedCrmActivity,
} from "@/lib/crm/outbox";

export function SyncStatus({
  showDetails = false,
  className,
}: {
  showDetails?: boolean;
  className?: string;
}) {
  const [pending, setPending] = useState<QueuedCrmActivity[]>([]);
  const [expiredCount, setExpiredCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState("");
  const syncingRef = useRef(false);

  const refresh = useCallback(async () => {
    const snapshot = await inspectCrmOutbox();
    setPending(snapshot.pending);
    if (snapshot.expired.length > 0) {
      setExpiredCount((count) => count + snapshot.expired.length);
      setMessage(
        `${snapshot.expired.length} 项断网记录已超过 7 天，未自动补交`,
      );
    }
    return snapshot.pending;
  }, []);

  const sync = useCallback(async () => {
    if (
      syncingRef.current ||
      typeof navigator === "undefined" ||
      !navigator.onLine
    ) {
      return;
    }
    const rows = await refresh();
    if (rows.length === 0) {
      setMessage("本机待同步记录为 0");
      return;
    }

    syncingRef.current = true;
    setSyncing(true);
    let succeeded = 0;
    let failed = 0;
    try {
      for (const row of rows) {
        try {
          const response = await fetch("/api/crm/operations/activity", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              salesLeadId: row.salesLeadId,
              ...row.payload,
              operationId: row.operationId,
            }),
          });
          if (!response.ok) {
            failed += 1;
            continue;
          }
          await removeCrmOutboxItem(row.operationId);
          succeeded += 1;
        } catch {
          failed += 1;
        }
      }
      await refresh();
      setMessage(
        failed > 0
          ? `已同步 ${succeeded} 项，${failed} 项仍待处理`
          : `已同步 ${succeeded} 项`,
      );
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [refresh]);

  useEffect(() => {
    void refresh();
    if (typeof navigator !== "undefined" && navigator.onLine) {
      void sync();
    }
    const onOnline = () => {
      if (document.visibilityState === "visible") void sync();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void refresh();
        if (navigator.onLine) void sync();
      }
    };
    const onOutboxChanged = () => {
      void refresh();
      if (navigator.onLine) void sync();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("lawlink:crm-outbox-changed", onOutboxChanged);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener(
        "lawlink:crm-outbox-changed",
        onOutboxChanged,
      );
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, sync]);

  const count = pending.length + expiredCount;
  return (
    <section
      className={`rounded-[12px] border border-[var(--bd-default)] bg-card p-4 ${className ?? ""}`}
      aria-label="断网同步状态"
    >
      <div className="flex items-center gap-3">
        <span
          className={`flex size-10 shrink-0 items-center justify-center rounded-full ${
            count > 0
              ? "bg-[var(--amber-bg)] text-[var(--amber)]"
              : "bg-[var(--green-bg)] text-[var(--green)]"
          }`}
        >
          {typeof navigator !== "undefined" && !navigator.onLine ? (
            <CloudOff aria-hidden="true" size={19} />
          ) : (
            <Cloud aria-hidden="true" size={19} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">
            {count > 0 ? `${count} 项等待同步` : "跟进已同步"}
          </div>
          <p className="mt-0.5 text-xs text-[var(--t-muted)]">
            {message || "客户页面不缓存；断网时仅保存跟进摘要。"}
          </p>
        </div>
        {pending.length > 0 ? (
          <button
            type="button"
            onClick={() => void sync()}
            disabled={syncing}
            className="flex min-h-11 items-center gap-1 rounded-[9px] border border-[var(--bd-default)] px-3 text-xs font-medium"
          >
            {syncing ? (
              <LoaderCircle
                aria-hidden="true"
                className="animate-spin"
                size={14}
              />
            ) : (
              <RefreshCw aria-hidden="true" size={14} />
            )}
            立即同步
          </button>
        ) : null}
      </div>
      {showDetails ? (
        <div className="mt-4 flex items-center justify-between border-t border-[var(--bd-hair)] pt-3 text-xs text-[var(--t-muted)]">
          <span>断网记录最多保留 7 天</span>
          {count > 0 ? (
            <button
              type="button"
              className="min-h-11 px-2 text-[var(--red)]"
              onClick={async () => {
                await clearCrmOutbox();
                setPending([]);
                setExpiredCount(0);
                setMessage("已清空本机队列");
              }}
            >
              清空本机队列
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
