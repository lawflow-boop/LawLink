"use client";

/** 设计稿 02「待办与跟进」：事项 / 审批 / 手续 / 提醒 分段（提醒=保全到期与法院短信，原工作台告警不丢失） */
import { useState } from "react";
import Link from "next/link";
import type { ApprovalAction } from "@prisma/client";
import { AlertTriangle, SquareCheck, Stamp } from "lucide-react";
import { ACTION_LABELS } from "@/lib/approvals/rules";
import { APPROVAL_STATUS_LABELS, approvalHref } from "@/lib/approvals/workspace";
import { DeskList } from "./desk-list";
import { cn } from "@/lib/utils";
import type { WorkQueue } from "@/server/dashboard/actions";
import type { AlertItem } from "./alerts-list";


type Seg = "approvals" | "mine" | "procedures" | "alerts";

export function WorkQueueCard({ queue, alerts, approvalsOnly = false }: { queue: WorkQueue; alerts: AlertItem[]; approvalsOnly?: boolean }) {
  const reminders = alerts.filter((a) => a.source !== "approval");
  const { mine, procedures } = queue.desk;
  const follow = queue.followUp;
  const [group,setGroup] = useState<"own"|"returned"|"waiting">(!queue.approvalTotal && follow?.returned ? "returned"
    : !queue.approvalTotal && follow?.waiting ? "waiting" : "own");
  const preview = group==="returned" ? follow?.returns : follow?.pending;
  const ownApprovals = queue.approvals.slice(0, 4);
  const alertPreview = reminders.slice(0, 4);
  const total = group==="own" ? queue.approvalTotal : follow?.[group] ?? 0;
  const destination = group==="own" ? "/approvals" : "/approvals?tab=mine&focus=" + group;
  const firstFilter = mine.some(r=>r.today || r.overdue) ? "今日及逾期" : mine.some(r=>r.invitation) ? "待承接" : "全部";
  const [seg, setSeg] = useState<Seg>(approvalsOnly ? "approvals" : mine.length ? "mine" : procedures.length ? "procedures" : reminders.length || queue.unread ? "alerts" : "mine");
  const items: [Seg, string, number | string][] = [
    ["mine", "事项", mine.length],

    ["procedures", "手续", procedures.length],
    ["alerts", "提醒", reminders.length || ""]
  ];
  return (
    <div className="card desk-queue min-w-0" style={{ display: "flex", flexDirection: "column" }}>
      <div className="panel-head flex-wrap gap-2">
        <div className="panel-title">
          <SquareCheck className="ic" strokeWidth={1.8} />
          {approvalsOnly ? "审批与申请" : "待办与跟进"}
        </div>
        {approvalsOnly ? <Link className="link" href="/approvals">审批中心 →</Link> : <div className="segmented" style={{ padding: 2 }} role="tablist">
          {items.map(([k, label, n]) => (
            <button key={k} type="button" role="tab" aria-selected={seg === k} className={cn("seg", seg === k && "active")} style={{ padding: "5px 7px", fontSize: 11.5 }} onClick={() => setSeg(k)}>
              {label} {n!=="" && <span className="count">{n}</span>}
            </button>
          ))}
        </div>}
      </div>

      {seg === "mine" || seg === "procedures" ? <DeskList key={seg+firstFilter} initialFilter={seg==="mine"?firstFilter:"全部"} view={seg} rows={queue.desk[seg]} /> : <>
      <div className="flex flex-1 flex-col">
        {seg === "approvals" ? (
          <>
          {follow && <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--bd-hair)] px-4 py-2">
            {([["own","待我办理",queue.approvalTotal],["returned","退回与驳回",follow.returned],["waiting","等待他人",follow.waiting]] as const)
              .map(([key,label,count])=><button key={key} type="button" aria-pressed={group===key} onClick={()=>setGroup(key)}
                className={cn("py-0.5 text-xs hover:underline",group===key?"font-semibold text-[var(--teal-deep)]":"t-mute")}>
                {label} {count}
              </button>)}
          </div>}
          {group!=="own" ? preview?.length ? preview.map(r=>{
            const path = approvalHref(r.action,r.id);
            return <Link key={r.action+r.id} href={path.startsWith("/approvals?") ? path+"&tab=mine" : path}
              className="todo-item items-center" title={[r.title,r.matter,r.followUpNote].filter(Boolean).join(" · ")}>
              <span className="min-w-0 flex-1">
                <span className="todo-title block truncate">{ACTION_LABELS[r.action]} · {r.title}</span>
                <span className="todo-meta min-w-0"><span className="min-w-0 truncate">{[r.followUpNote, r.stepSummary, r.matter].filter(Boolean).join(" · ")}</span></span>
              </span>
              <span className={cn("badge shrink-0",group==="returned"?"b-amber":"b-teal")}>{APPROVAL_STATUS_LABELS[r.status]}</span>
            </Link>;
          }) : <div className="empty mo-empty-compact my-auto">暂无此类申请</div> :
          ownApprovals.length === 0 ? (
            <div className="empty mo-empty-compact my-auto"><div className="empty-ic"><SquareCheck /></div><div className="mo-empty-title">{queue.approvalUnavailable ? "审批加载失败，请进入审批工作台重试" : "暂无待你审批的申请"}</div></div>
          ) : (
            ownApprovals.map((a) => {
              const urgent = a.waitDays >= 2;
              return (
                <Link key={a.action + a.id} href={approvalHref(a.action as ApprovalAction, a.id)} className="todo-item items-center" title={[`${ACTION_LABELS[a.action as ApprovalAction]} · ${a.title}`, `申请人 ${a.requester}`, a.matter].filter(Boolean).join(" · ")}>
                  <span className={cn("type-ic", urgent ? "t-red" : "t-bronze")} aria-hidden>
                    <Stamp strokeWidth={2} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="todo-title truncate">{ACTION_LABELS[a.action as ApprovalAction]} · {a.title}</div>
                    <div className="todo-meta min-w-0">
                      <span className="shrink-0">申请人 {a.requester}</span>
                      {a.matter ? (<><span className="todo-sep shrink-0" /><span className="min-w-0 truncate">{a.matter}</span></>) : null}
                      <span className="todo-sep shrink-0" />
                      <span className="shrink-0">{a.task === "terminate" ? "待核实终止" : a.task === "issue" ? "待开票" : a.task === "stamp" ? "待盖章回填" : "待审批"}</span>
                    </div>
                  </div>
                  <span className={cn("due-pill", urgent && "d-red")}>{a.waitDays > 0 ? `等待 ${a.waitDays} 天` : "不足 1 天"}</span>
                </Link>
              );
            })
          )}
          </>
        ) : null}

        {seg === "alerts" && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--bd-hair)] px-4 py-2 text-xs">
          <Link className="text-primary" href="/notifications?view=unread">未读通知 {queue.unread ?? "—"} →</Link>
          <Link className="text-primary" href="/notifications?view=important">重要通知 →</Link>
        </div>}
        {seg === "alerts" ? (
          alertPreview.length === 0 ? (
            <div className="empty mo-empty-compact my-auto"><div className="mo-empty-title">暂无保全到期与法院短信提醒</div></div>
          ) : (
            alertPreview.map((a) => (
              <Link key={a.id} href={a.href} className="todo-item items-center" title={[a.title, a.detail].filter(Boolean).join(" · ")}>
                <span className={cn("type-ic", a.tone === "danger" ? "t-red" : a.tone === "warn" ? "t-amber" : "t-slate")} aria-hidden>
                  <AlertTriangle strokeWidth={2} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="todo-title truncate">{a.title}</div>
                  <div className="todo-meta min-w-0"><span className="min-w-0 truncate">{a.detail}</span></div>
                </div>
                <span className={cn("due-pill", a.tone === "danger" ? "d-red" : a.tone === "warn" ? "d-amber" : undefined)}>{a.source === "sms" ? "法院短信" : "保全"}</span>
              </Link>
            ))
          )
        ) : null}
      </div>

      <div className="panel-foot" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="t-xs t-mute">
          {seg === "approvals" ? (queue.approvalUnavailable ? "审批暂不可用" : `共 ${total} 件`) : (reminders.length ? `共 ${reminders.length} 条 · 保全到期 · 法院短信` : "保全到期 · 法院短信")}
        </span>
        <Link href={seg === "approvals" ? destination : "/inbox"} className="t-sm" style={{ color: "var(--teal-deep)", fontWeight: 550 }}>
          {seg === "approvals" ? group==="own" ? "进入审批工作台 →" : "查看全部申请 →" : "进入法院短信 →"}
        </Link>
      </div>
      </>}
    </div>
  );
}
