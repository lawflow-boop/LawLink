"use client";

/**
 * 冲突放行待复核队列（2026-12-24）：律所指定的冲突放行复核人在「冲突预检」页集中处理
 * 全所未处理的高风险 / 阻塞命中——认定为非同一主体或签核书面豁免。承办人本人不能签核自己经办的收案 / 案件（超级管理员可自签，留痕）。
 * 书面豁免附件由承办人上传到本案材料后，复核人在此选择（队列内不提供上传）。
 */
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { ConflictWaiverPanel } from "@/components/conflict-waiver-panel";
import { formatDateTime } from "@/lib/utils";
import type { ReviewQueueItem } from "@/server/conflicts/review-queue";

export function ConflictReviewQueue({ items }: { items: ReviewQueueItem[] }) {
  if (!items.length) return null;
  return (
    <section className="card" style={{ marginBottom: 16 }} aria-label="冲突放行待复核队列">
      <div className="panel-head">
        <div className="panel-title">
          <ShieldAlert className="ic" />
          待放行复核 <span className="badge b-red" style={{ marginLeft: 2 }}>{items.length}</span>
        </div>
      </div>
      <div className="panel-body space-y-3">
        <p className="t-xs t-mute">
          以下收案 / 案件存在未处理的高风险或阻塞冲突命中，处理完毕前不能标记可承接、转正式案件或办理新增程序。
          由律所指定的冲突放行复核人处理（系统超级管理员默认具备），承办人本人不能自行签核；超级管理员可自签并留痕。
        </p>
        {items.map((item) => (
          <article key={item.key} className="rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className={item.kind === "INTAKE" ? "badge b-teal" : "badge b-slate"}>{item.kind === "INTAKE" ? "收案" : "案件"}</span>
              {item.href
                ? <Link href={item.href} className="font-medium underline-offset-2 hover:underline">{item.title}</Link>
                : <span className="font-medium">{item.title}</span>}
              {item.code && <span className="font-mono text-xs text-muted-foreground">{item.code}</span>}
              <span className="text-xs text-muted-foreground">承办：{item.handlerNames.join("、") || "未指定"}</span>
              <span className="ml-auto text-xs text-muted-foreground">检索于 {formatDateTime(new Date(item.checkedAt))}</span>
            </div>
            <div className="mt-2">
              <ConflictWaiverPanel
                checkId={item.checkId}
                highRisk
                waivers={item.waivers}
                canWaive={item.canSign}
                selfSign={item.selfSign}
                cannotSignReason={item.cannotSignReason}
                pendingHits={item.pendingHits}
                satisfied={false}
                documents={item.documents}
              />
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
