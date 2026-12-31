"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ListChecks, TriangleAlert } from "lucide-react";
import type { DeskItem } from "@/server/dashboard/operations";
import { cn } from "@/lib/utils";

type View = "mine" | "procedures" | "exceptions";

export function DeskList({ rows, view, initialFilter = "全部" }: { rows: DeskItem[]; view: View; initialFilter?: "全部" | "今日及逾期" | "待承接" }) {
  const [filter, setFilter] = useState<string>(initialFilter);
  const [index, setIndex] = useState(0);
  const filters = view === "mine" ? ["全部", "今日及逾期", "待承接"]
    : ["全部", ...new Set(rows.map(r=>r.label))];
  const current = filters.includes(filter) ? filter : "全部";
  const group = (name:string) => rows.filter(r=>name==="全部" || (name==="今日及逾期" ? r.overdue || r.today :
    name==="待承接" ? r.invitation : r.label===name));
  const matches = group(current);
  const size = view === "exceptions" ? 6 : 4;
  const pages = Math.max(1,Math.ceil(matches.length/size));
  const page = Math.min(index,pages-1);
  const empty = view==="procedures" ? "暂无需要跟进或核验的手续" : "暂无未办事项";
  return <>
    {rows.length > 0 && filters.length > 1 && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--bd-hair)] px-4 py-2">
      {filters.map(name=><button type="button" key={name} aria-pressed={current===name}
        className={cn("py-0.5 text-xs hover:underline",current===name?"font-semibold text-[var(--teal-deep)]":"t-mute")}
        onClick={()=>{setFilter(name);setIndex(0);}}>{name} {group(name).length}</button>)}
    </div>}
    <div className="flex min-w-0 flex-1 flex-col">
      {!matches.length && <div className="empty mo-empty-compact my-auto"><div className="mo-empty-title">{rows.length ? "该条件下暂无事项" : empty}</div></div>}
      {matches.slice(page*size,(page+1)*size).map(r=>
        <Link className="todo-item items-center" key={r.key} href={r.href} prefetch={false} title={[r.title,r.context,r.date].filter(Boolean).join(" · ")}>
          <span className={cn("type-ic",r.overdue?"t-red":r.invitation?"t-amber":"t-teal")} aria-hidden>
            {view==="exceptions"?<TriangleAlert/>:<ListChecks/>}
          </span>
          <span className="min-w-0 flex-1">
            <span className="todo-title block truncate">{r.title}</span>
            <span className="todo-meta min-w-0"><span className="min-w-0 truncate">{r.context}</span></span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className={cn("due-pill",r.overdue?"d-red":r.invitation || view==="exceptions"?"d-amber":undefined)}>{r.label}</span>
            {r.date && <span className="t-xs t-mute">{r.date}</span>}
          </span>
        </Link>)}
    </div>
    <div className="panel-foot flex flex-wrap items-center justify-between gap-2">
      <span className="t-xs t-mute">{view==="mine"?"接收前仍由原责任人负责":view==="procedures"?"点开对应手续核对凭证":"仅列有权查看的未结事项"}</span>
      {pages>1 ? <span className="inline-flex items-center gap-1 text-xs">
        <button type="button" aria-label="上一页" className="p-1 disabled:opacity-30" disabled={!page} onClick={()=>setIndex(page-1)}><ChevronLeft size={15}/></button>
        {page+1} / {pages}
        <button type="button" aria-label="下一页" className="p-1 disabled:opacity-30" disabled={page+1>=pages} onClick={()=>setIndex(page+1)}><ChevronRight size={15}/></button>
      </span> : view!=="procedures" && <Link className="t-sm t-teal" href="/schedule#handover">事项责任与交接 →</Link>}
    </div>
  </>;
}

export function ManagementWatch({scope, rows}:{scope:string;rows:DeskItem[]}) {
  if (!scope || !rows.length) return null;
  return <details className="card group min-w-0">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 text-sm">
      <TriangleAlert size={16} className="t-amber" aria-hidden/>
      <b>异常跟进 · {rows.length}</b><span className="t-xs t-mute">{scope}</span>
      <span className="ml-auto inline-flex items-center gap-2 text-xs">
        {rows.some(r=>r.overdue) && <b className="t-red">已过期 {rows.filter(r=>r.overdue).length}</b>}
        <span className="group-open:hidden">查看清单</span><span className="hidden group-open:inline">收起</span>
        <ChevronDown size={15} className="group-open:rotate-180"/>
      </span>
    </summary>
    <DeskList rows={rows} view="exceptions"/>
  </details>;
}
