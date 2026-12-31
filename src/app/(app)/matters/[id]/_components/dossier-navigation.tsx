"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { MatterNode } from "@/lib/matters/nodes";
import type { FollowupItem } from "@/lib/matters/followups";
import { FollowupLog, type FollowupFilter } from "./matter-followups";
import type { MatterProcedure } from "@prisma/client";
import { Search, Plus } from "lucide-react";
import { procedureTypeLabel } from "@/lib/enums";
import { cn, formatDate } from "@/lib/utils";
import { contactRoleLabels } from "./info-panel";
import "./matter-public.css";
import "./dossier-workspace.css";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

function locate(id: string, center = false) {
  requestAnimationFrame(() => {
    const target = document.getElementById(id);
    if (id === "matter-facts") {
      const first = target?.querySelector<HTMLElement>('[aria-label="案件信息"]');
      if (first) {
        first.tabIndex = -1;
        first.focus({ preventScroll: true });
        first.scrollIntoView?.({ block: "start" });
        return;
      }
    }
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: center ? "center" : "start" });
  });
}

const destinations: Record<string, string> = {
  archive: "matter-facts", work: "matter-view", finance: "matter-finance",
  approvals: "matter-approvals", papers: "matter-papers", log: "matter-followups"
};

/** 手动切换只更新当前历史项，从财务、审批返回时恢复同一程序。 */
export function useDossierLocation(canViewFinance = false, canViewApprovals = false) {
  const [view, changeView] = useState("archive");
  const [mine, setMine] = useState(false);
  const [selected, changeProcedure] = useState<string>();
  useEffect(() => {
    function restore() {
      const url = new URL(window.location.href);
      const target = url.hash.slice(1);
      const workTarget = target.startsWith("procedure-") || target === "matter-followups";
      const requested = workTarget ? "work" : target === "finance" ? "finance" : url.searchParams.get("view");
      const next = requested && Object.hasOwn(destinations, requested) &&
        (requested !== "finance" || canViewFinance) && (requested !== "approvals" || canViewApprovals)
        ? requested : "archive";
      changeView(next);
      changeProcedure(url.searchParams.get("procedure") ?? undefined);
      if (workTarget) { setMine(false); locate(target, true); }
      else if (requested && requested === next) locate(destinations[next]);
    }
    restore();
    window.addEventListener("popstate", restore);
    window.addEventListener("hashchange", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("hashchange", restore);
    };
  }, [canViewFinance, canViewApprovals]);

  function remember(next: string, procedure?: string) {
    const url = new URL(window.location.href);
    url.hash = "";
    if (next === "archive") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    if (procedure) url.searchParams.set("procedure", procedure);
    else url.searchParams.delete("procedure");
    window.history.replaceState(null, "", url);
  }
  return {
    view, selected, mine, setMine,
    setView(next: string) {
      if (next === "work") setMine(false);
      changeView(next);
      remember(next, selected);
      locate(destinations[next]);
    },
    select(id: string) { changeProcedure(id); remember(view, id); }
  };
}

const PROC_STATUS_LABEL: Record<string, string> = {
  PENDING: "未开始", NOT_STARTED: "未开始", IN_PROGRESS: "进行中", CONCLUDED: "已结", SUSPENDED: "中止"
};

type CardData = Pick<MatterProcedure, "id" | "type" | "customLabel" | "caseNumber" | "status" | "presidingJudge" | "handlingAgency" | "acceptedAt">;

export function ProcedureCards<T extends CardData>({ procedures, categoryKind, activeId, onSelect, onAdd, renderDelete }: {
  procedures: T[];
  categoryKind: string;
  activeId?: string;
  onSelect: (id: string) => void;
  onAdd?: () => void;
  renderDelete?: (procedure: T, label: string) => ReactNode;
}) {
  return (
    <section className="ds-procs" role="region" aria-label="程序">
      <div className="ds-procs-label">
        <span>{categoryKind === "litigation" ? "审理程序" : "服务程序"}</span>
      </div>
      <div className="ds-procs-list" role="tablist" aria-label="切换程序" onKeyDown={event => {
        if (!(event.target instanceof HTMLButtonElement) || event.target.getAttribute("role") !== "tab") return;
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const index = tabs.indexOf(event.target);
        const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const tab = tabs[(next + tabs.length) % tabs.length];
        tab.focus();
        tab.click();
      }}>
        {procedures.map((procedure) => {
          const active = activeId === procedure.id;
          const label = procedure.customLabel ?? procedureTypeLabel[procedure.type];
          const labels = contactRoleLabels(procedure.type);
          return (
            <div key={procedure.id} className={cn("ds-proc", active && "on")}>
              <button type="button" role="tab" tabIndex={active ? 0 : -1} aria-selected={active} title={[procedure.caseNumber, procedure.handlingAgency, procedure.presidingJudge].filter(Boolean).join(" · ")} className="ds-switch" onClick={() => onSelect(procedure.id)}>
                <span>{label} · {PROC_STATUS_LABEL[procedure.status] ?? "待核对"}</span>
                <span className="sr-only">{[procedure.caseNumber, procedure.handlingAgency,
                  procedure.presidingJudge && labels.lead + " " + procedure.presidingJudge,
                  procedure.acceptedAt && formatDate(procedure.acceptedAt)].filter(Boolean).join(" · ")}</span>
              </button>
              {renderDelete?.(procedure, label)}
            </div>
          );
        })}
        {onAdd ? (
          <button type="button" className="ds-add" onClick={onAdd}>
            <Plus className="h-4 w-4" />
            <span>新增程序</span>

          </button>
        ) : null}
        {procedures.length === 0 && !onAdd ? <span className="t-xs t-mute">暂无程序</span> : null}
      </div>
    </section>
  );
}

export type SearchHit = { title: string; context: string; open: () => void };

export function DossierViews({ setView, canViewFinance, pending, hits }: {
  setView: (value: string) => void;
  canViewFinance?: boolean;
  pending?: number;
  hits: SearchHit[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[()\s]/g, "");
  const found = !open ? [] : hits.filter(hit => normalize(hit.title + " " + hit.context).includes(normalize(query)));
  return (
    <div className="ds-links" role="navigation" aria-label="案内定位">
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setQuery(""); setOpen(true); }}>
        <Search aria-hidden />案内搜索
      </button>
      <select aria-label="案内定位" value="" onChange={e => setView(e.target.value)}>
        <option value="" disabled>案内定位</option>
        <option value="archive">案件档案</option>
        <option value="work">全案节点</option>
        {pending !== undefined && <option value="papers">手续与卷宗</option>}
        {canViewFinance && <option value="finance">委托与财务</option>}
        <option value="log">跟进记录</option>
        {pending !== undefined && <option value="approvals">审批与用印{pending ? " · " + pending : ""}</option>}
      </select>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl">
          <DialogTitle>案内搜索</DialogTitle>
          <DialogDescription>检索本页可见的程序、节点、手续和跟进记录</DialogDescription>
          <Input autoFocus value={query} placeholder="输入案号、事项、文件名或单号" aria-label="检索本案" onChange={e => setQuery(e.target.value)} />
          <div className="max-h-[52vh] overflow-auto">
            {!found.length && <p className="nd-empty">本案没有匹配记录</p>}
            {found.map((hit, i) => (
              <button type="button" key={i} className="block w-full break-words border-b px-2 py-3 text-left hover:bg-muted"
                onClick={() => { setOpen(false); requestAnimationFrame(hit.open); }}>
                <b>{hit.title}</b><span className="mt-1 block text-xs text-muted-foreground">{hit.context}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function dossierHits(
  procedures: CardData[], select: (id: string) => void, nodes: MatterNode[], followups: FollowupItem[],
  openLog: (item: FollowupItem) => void, clearScope?: () => void
): SearchHit[] {
  return [
    ...procedures.map(p => ({
      title: p.customLabel ?? procedureTypeLabel[p.type],
      context: [p.caseNumber, p.handlingAgency, p.presidingJudge].filter(Boolean).join(" · "),
      open: () => { select(p.id); locate("matter-facts"); }
    })),
    ...nodes.map(n => ({
      title: n.title, context: [n.procedureLabel, n.at && formatDate(n.at), n.meta].filter(Boolean).join(" · "),
      open: () => { clearScope?.(); locate("procedure-" + n.key, true); }
    })),
    ...followups.map(item => ({
      title: item.title, context: [formatDate(item.at), item.meta, item.body].filter(Boolean).join(" · "),
      open: () => openLog(item)
    }))
  ];
}

// 只读页面只接收服务端已筛选的程序卡字段与渲染内容，不传递整案数据。
export function ReadOnlyDossier({ procedures, categoryKind, nodes, followups, team, work, archive }: {
  procedures: (CardData & { facts: ReactNode })[];
  categoryKind: string;
  nodes: MatterNode[];
  followups: FollowupItem[];
  hot: boolean;
  team: ReactNode;
  work: ReactNode;
  archive: ReactNode;
}) {
  const { setView, selected, select } = useDossierLocation();
  const current = procedures.find(p => p.id === selected) ?? procedures.find(p => p.status !== "CONCLUDED") ?? procedures[0];
  const [focusKey, setFocusKey] = useState<string>();
  const [filter, setFilter] = useState<FollowupFilter>("all");
  return (
    <>
      <div className="ds-strip">
        <ProcedureCards procedures={procedures} categoryKind={categoryKind} activeId={current?.id} onSelect={select} />
        <DossierViews setView={setView} hits={dossierHits(procedures, select, nodes, followups, item => {
          setFocusKey(item.key);
          setFilter(item.kind);
          locate("followup-" + item.key, true);
        })} />
      </div>
      <div className="dos-work">
        <div className="dos-main" tabIndex={-1} id="matter-view">
          {work}
          <FollowupLog focusKey={focusKey} items={followups} filter={filter} onFilterChange={setFilter} />
        </div>
        <aside className="dos-rail">
          <div id="matter-facts" tabIndex={-1} className="ds-facts">{current?.facts ?? archive}</div>
          {team}
        </aside>
      </div>
    </>
  );
}
