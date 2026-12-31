"use client";

/** 跟进记录：沟通、法院联系、已处置事项、快递与系统事件合成一条时间线；记录默认展示沟通、送达及快递 */
import { useState } from "react";
import { BookOpen, Plus, Truck, Send, MessageSquare, ChevronDown } from "lucide-react";
import { FOLLOWUP_KIND_LABEL, type FollowupItem, type FollowupKind } from "@/lib/matters/followups";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn, formatDateTime } from "@/lib/utils";

export type FollowupFilter = "records" | "all" | FollowupKind;

type RecordTools = {
  servicePanel?: React.ReactNode;
  registerService?: () => void;
  registerExpress?: () => void;
  fromExpress?: (key: string) => void;
  fromNote?: (item: FollowupItem) => void;
};

function matches(item: FollowupItem, filter: FollowupFilter) {
  if (filter === "records") return item.kind !== "settled" && item.kind !== "system";
  return filter === "all" || item.kind === filter;
}

const PAGE = 8;

export function FollowupLog({
  focusKey,
  viewSwitch,
  tools,
  items,
  filter,
  onFilterChange,
  onAdd
}: {
  focusKey?: string;
  items: FollowupItem[];
  viewSwitch?: React.ReactNode;
  tools?: RecordTools;
  filter: FollowupFilter;
  onFilterChange: (filter: FollowupFilter) => void;
  onAdd?: () => void;
}) {
  const [pageSize, setLimit] = useState(PAGE);
  const shown = items.filter((item) => matches(item, filter));
  const limit = Math.max(pageSize, focusKey ? shown.findIndex(item => item.key === focusKey) + 1 : 0);
  const filters = ([...(tools ? ["records"] : []), "all", ...Object.keys(FOLLOWUP_KIND_LABEL)] as FollowupFilter[])
    .map((key) => ({
      key,
      label: key === "all" ? "全部" : key === "records" ? "日常记录" : FOLLOWUP_KIND_LABEL[key],
      count: items.filter(item => matches(item, key)).length
    }))
    .filter(({ key, count }) => key === "all" || count > 0 || key === filter);
  const selectFilter = (key: FollowupFilter) => {
    onFilterChange(key);
    setLimit(PAGE);
  };

  return (
    <section className="card" id="matter-followups" aria-label={tools ? "记录" : "跟进记录"}>
      <div className="panel-head">
        <div className="panel-title">
          <BookOpen className="ic" strokeWidth={1.8} />
          {viewSwitch ?? (tools ? <>跟进记录 <span className="mo-count">{shown.length}</span></> : <>跟进记录 <span className="mo-count">{items.length}</span></>)}
        </div>
        {tools ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="btn btn-ghost btn-sm" aria-label="筛选记录">
                  {filters.find(f => f.key === filter)?.label}<ChevronDown />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {filters.map(({ key, label, count }) => (
                  <DropdownMenuItem key={key} onSelect={() => selectFilter(key)}>
                    {label}<span className="ml-auto pl-4 t-mute">{count}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {onAdd ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={onAdd}>
                <MessageSquare />记录沟通
              </button>
            ) : null}
            {tools.registerService ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={tools.registerService}>
                <Send />文书送达
              </button>
            ) : null}
            {tools.registerExpress ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={tools.registerExpress}>
                <Truck />登记快递
              </button>
            ) : null}
          </div>
        ) : onAdd ? (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onAdd}>
            <Plus />
            记录
          </button>
        ) : null}
      </div>
      {tools && (
        <div className="dos-log-hint">快递收发、法官沟通、客户联系、文书签收与提交</div>
      )}
      {tools?.servicePanel && (
        <div hidden={!(filter === "all" || filter === "records" || filter === "service")}>{tools.servicePanel}</div>
      )}
      {!tools && filters.length > 2 ? (
        <div className="dos-log-filters" role="group" aria-label="记录筛选">
          {filters.map(({ key, label, count }) => (
            <button
              key={key}
              type="button"
              className={cn("dos-filter", filter === key && "on")}
              aria-pressed={filter === key}
              onClick={() => selectFilter(key)}
            >
              {label}
              <span>{count}</span>
            </button>
          ))}
        </div>
      ) : null}
      {shown.length ? (
        shown.slice(0, limit).map((item) => (
          <article key={item.key} id={`followup-${item.key}`} tabIndex={-1} className="nd-log">
            <time dateTime={item.at.toISOString()}>{formatDateTime(item.at)}</time>
            <div className="min-w-0">
              <div className="t">{item.title}</div>
              {!tools && item.body ? <p className="b">{item.body}</p> : null}
            </div>
            {tools && item.body ? <p className="b">{item.body}</p> : null}
            <span className="m">
              {tools ? <><span className="dos-log-kind">{FOLLOWUP_KIND_LABEL[item.kind]}</span>{item.meta}</>
                : [item.meta, FOLLOWUP_KIND_LABEL[item.kind]].filter(Boolean).join(" · ")}
              {tools?.fromNote && (item.kind === "talk" || item.kind === "court") && (
                <button type="button" className="link-inline" onClick={() => tools.fromNote?.(item)}>据此新增期限</button>
              )}
              {tools?.fromExpress && item.kind === "express" && (
                <button type="button" className="link-inline" onClick={() => tools.fromExpress?.(item.key)}>登记送达</button>
              )}
            </span>
          </article>
        ))
      ) : (
        <div className="nd-empty">
          {tools && filter === "records" ? "暂无沟通、文书送达或快递记录" : "暂无相关记录"}
          {tools && filter !== "all" && items.length > 0 && (
            <button type="button" className="link-inline" onClick={() => selectFilter("all")}>查看全部</button>
          )}
        </div>
      )}
      {shown.length > limit ? (
        <button type="button" className="dos-more" onClick={() => setLimit(limit + PAGE * 2)}>
          显示更早的记录（还有 {shown.length - limit} 条）
        </button>
      ) : null}
    </section>
  );
}

/** 只读页：自管筛选状态 */
export function ReadOnlyFollowups({ items }: { items: FollowupItem[] }) {
  const [filter, setFilter] = useState<FollowupFilter>("all");
  return <FollowupLog items={items} filter={filter} onFilterChange={setFilter} />;
}
