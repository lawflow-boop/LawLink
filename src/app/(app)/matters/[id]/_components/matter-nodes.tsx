"use client";

/**
 * 「节点与跟进」的节点清单：期限、开庭、保全到期与任务一张表，
 * 每个节点下显示用章、缴费、回执三类配套手续。概况页与只读页复用同一行组件。
 */
import { useState, useTransition } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarClock, Landmark, ListChecks, MoreHorizontal, Plus, Scale, Send, Shield } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { confirmDialog, promptDialog } from "@/components/patterns/confirm-dialog";
import { RenewPropertyDialog } from "@/app/(app)/preservation/_components/preservation-dialog";
import { confirmDeadline, dismissDeadlineDraft } from "@/server/deadlines/confirm";
import { toggleDeadlineCompleted } from "@/server/procedures/actions";
import { liftProperty } from "@/server/preservations/actions-v2";
import { toggleTaskCompleted } from "@/server/tasks/actions";
import { COMPANION_GATE_SHORT, COMPANION_STATE_LABEL, type MatterNode, type NodeCompanion } from "@/lib/matters/nodes";
import type { CompanionCloseGate } from "@/lib/service-events/companion-checklist";
import { actionErrorMessage } from "@/lib/action-error";
import { shDayKey, shTime } from "@/lib/ui/sh-time";
import { cn } from "@/lib/utils";
import { AdjustDeadlineDialog } from "./procedure-content";
import { CompanionCloseDialog, CompanionSetupDialog, LinkSubmissionDialog, type CompanionEvidence } from "./node-dialogs";

function whenText(node: MatterNode): { text: string; tone: "" | "red" | "amber" } {
  if (node.kind === "hearing" && node.reviewWorkId) return { text: "庭后待核", tone: "amber" };
  if (node.days === null) return { text: "未设日期", tone: "" };
  const text = node.days < 0 ? `逾期 ${-node.days} 天` : node.days === 0 ? "今天" : `剩 ${node.days} 天`;
  if (node.kind === "hearing") return { text: node.at ? `${text} · ${shTime(node.at)}` : text, tone: node.days <= 3 ? "amber" : "" };
  return { text, tone: node.days <= 3 ? "red" : node.days <= 7 ? "amber" : "" };
}

type Gates=Partial<Record<CompanionCloseGate,boolean>>;
function Companions({ node, onClose, gates }: {gates?:Gates; node: MatterNode; onClose?: (companion: NodeCompanion) => void }) {
  if (!node.companions.length) return null;
  return (
    <div className="nd-comps" aria-label="配套手续">
      {node.companions.map((companion) => {
        const text = `${COMPANION_GATE_SHORT[companion.gate]} ${COMPANION_STATE_LABEL[companion.state]}`;
        return companion.state === "OPEN" && onClose && gates?.[companion.gate]!==false ? (
          <button key={companion.code} id={companion.taskId ? `procedure-task-${companion.taskId}` : undefined} type="button" className="nd-comp is-open scroll-mt-36 target:ring-2 target:ring-[var(--teal-deep)]" title={`${companion.label}（${companion.gateLabel}）`} onClick={() => onClose(companion)}>
            <i aria-hidden />
            {text}
          </button>
        ) : (
          <span key={companion.code} className={cn("nd-comp", `is-${companion.state.toLowerCase()}`)} title={companion.label}>
            <i aria-hidden />
            {text}
          </span>
        );
      })}
    </div>
  );
}

function NodeRow({ gates,node, showProcedure, actions, onCloseCompanion, owner, onInspect }: {
  gates?:Gates;owner?: string; onInspect?: () => void; node: MatterNode; showProcedure: boolean; actions?: React.ReactNode; onCloseCompanion?: (companion: NodeCompanion) => void }) {
  const when = whenText(node);
  const meta = [showProcedure ? node.procedureLabel : null, node.meta].filter(Boolean).join(" · ");
  return (
    <div id={`procedure-${node.key}`} tabIndex={-1} className="nd-row scroll-mt-24 target:bg-[var(--teal-bg)]">
      <div className="nd-when">
        <div className="d">{node.at ? shDayKey(node.at) : "—"}</div>
        <div className={cn("l", when.tone)}>{when.text}</div>
      </div>
      <div className="nd-body">
        <div className="t">
          {onInspect ? <button className="ds-inspect" type="button" onClick={onInspect}>{node.title}</button> : node.title}
          <span className="ds-type">{{ deadline: "期限", task: "任务", hearing: "开庭", preservation: "保全" }[node.kind]}</span>
          {node.kind === "deadline" && node.pendingConfirm ? <span className="badge b-amber">待核</span> : null}
          {node.kind === "task" && node.urgent ? <span className="badge b-red">紧急</span> : null}
        </div>
        {/* 待核期限须对照依据核对，完整显示；其余最多两行 */}
        {meta ? <div className={cn("m", !(node.kind === "deadline" && node.pendingConfirm) && "clamp")} title={meta}>{meta}</div> : null}
        <Companions gates={gates} node={node} onClose={onCloseCompanion} />
      </div>
      {(owner || actions) && <div className="nd-acts">{owner && <span className="ds-owner">{owner}</span>}{actions}</div>}
    </div>
  );
}

/** 概况页摘要：最近两个节点，只读 */
export function NextNodesCard({ nodes, multiProcedure, onOpenAll }: { nodes: MatterNode[]; multiProcedure: boolean; onOpenAll: () => void }) {
  return (
    <section className="card" aria-label="接下来">
      <div className="panel-head">
        <div className="panel-title">
          <CalendarClock className="ic" strokeWidth={1.8} />
          接下来
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenAll}>
          全部节点{nodes.length ? ` ${nodes.length}` : ""}
        </button>
      </div>
      {nodes.length ? (
        nodes.slice(0, 2).map((node) => <NodeRow key={node.key} node={node} showProcedure={multiProcedure} />)
      ) : (
        <div className="panel-body t-sm t-mute">没有未办结的期限、开庭、保全到期或任务。</div>
      )}
    </section>
  );
}

export type NodeAddHandlers = {
  onRegisterService?: () => void;
  onAddTask?: () => void;
  onAddDeadline?: () => void;
  onAddHearing?: () => void;
  onAddPreservation?: () => void;
};

export function MatterNodesCard({
  addDialog,
  owners,
  mine = false,
  onMineChange,
  onShowSeals,renderActions,
  viewSwitch,
  nodes,
  settledCount,
  multiProcedure,
  canManage = false,
  canSchedule = canManage,
  closeGates,canCloseCompanion = false,
  evidence,
  add,
  onShowSettled,
  children
}: {
  mine?: boolean;
  onMineChange?: (value: boolean) => void;
  addDialog?: { open: boolean; onChange: (open: boolean) => void };
  owners?: Record<string, { name: string; mine: boolean }>;
  renderActions?:(node:MatterNode)=>React.ReactNode;
  onShowSeals?: () => void;
  nodes: MatterNode[];
  settledCount: number;
  multiProcedure: boolean;
  canManage?: boolean;
  canSchedule?: boolean;
  /** 用章人、财务可能不是经办人，因此与 canManage 分开；最终由服务端按责任岗位校验 */
  closeGates?:Gates;canCloseCompanion?: boolean;
  evidence?: CompanionEvidence;
  add?: NodeAddHandlers;
  viewSwitch?: React.ReactNode;
  onShowSettled?: () => void;
  /** 卡底内嵌折叠附属区（如已登记的送达事件、保全台账） */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [adjusting, setAdjusting] = useState<{ id: string; title: string; dueAt: Date } | null>(null);
  const [renewing, setRenewing] = useState<{ id: string; expiryDate: Date } | null>(null);
  const [setup, setSetup] = useState<MatterNode | null>(null);
  const [linking, setLinking] = useState<MatterNode | null>(null);
  const [closing, setClosing] = useState<{ taskId: string; gate: CompanionCloseGate; label: string } | null>(null);

  function run(action: () => Promise<unknown>, success: string) {
    startTransition(async () => {
      try {
        await action();
        toast.success(success);
        router.refresh();
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  async function completeDeadline(node: MatterNode) {
    if (!(await confirmDialog({ title: `办结「${node.title}」？`, description: node.companions.some(c=>c.taskId)?"未完成的手续将保留并单独跟进。办结仅停止本期限提醒。":"办结后不再提醒，并记入跟进记录。", confirmText: "办结" }))) return;
    run(() => toggleDeadlineCompleted(node.id), "期限已办结");
  }

  async function dismissDeadline(node: MatterNode) {
    const reason = await promptDialog({
      title: `忽略「${node.title}」？`,
      description: "忽略后取消该期限。已安排的手续保留在全案节点，请分别核对，必要时从日程取消。",
      label: "忽略理由（必填）",
      required: true,
      maxLength: 500,
      confirmText: "忽略"
    });
    if (reason) run(() => dismissDeadlineDraft({ id: node.id, reason }), "已忽略");
  }

  async function lift(node: MatterNode) {
    if (!(await confirmDialog({ title: `解除「${node.title}」？`, description: "解除后不再提醒该财产到期，且不能续封。未办手续将保留，请核对或从日程取消。", confirmText: "解除保全", danger: true }))) return;
    run(() => liftProperty(node.id), "已解除保全");
  }

  function rowActions(node: MatterNode) {
    if (node.kind === "task" && node.companion) {
      const { gate, label } = node.companion;
      return canCloseCompanion && closeGates?.[gate]!==false ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setClosing({ taskId: node.id, gate, label })}>
          核验关闭
        </button>
      ) : null;
    }
    if (node.kind === "hearing") {
      return canSchedule && node.reviewWorkId ? (
        <a className="btn btn-secondary btn-sm" href={`/schedule#work-${node.reviewWorkId}`}>去核对</a>
      ) : null;
    }
    if (node.kind === "preservation" ? !canManage : !canSchedule) return null;
    if (node.kind === "task") {
      return (
        <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={() => run(() => toggleTaskCompleted(node.id), "任务已办结")}>
          办结
        </button>
      );
    }
    const setupItem = node.companions.length ? <DropdownMenuItem onSelect={() => setSetup(node)}>安排配套手续</DropdownMenuItem> : null;
    if (node.kind === "preservation") {
      return (
        <>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => node.at && setRenewing({ id: node.id, expiryDate: node.at })}>
            续封
          </button>
          <RowMenu title={node.title} disabled={pending}>
            {setupItem}
            <DropdownMenuItem onSelect={() => void lift(node)}>解除保全</DropdownMenuItem>
          </RowMenu>
        </>
      );
    }
    return (
      <>
        {node.pendingConfirm ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={() => run(() => confirmDeadline({ id: node.id }), "期限已确认")}>
            确认
          </button>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={() => void completeDeadline(node)}>
            办结
          </button>
        )}
        <RowMenu title={node.title} disabled={pending}>
          {setupItem}
          <DropdownMenuItem onSelect={() => node.at && setAdjusting({ id: node.id, title: node.title, dueAt: node.at })}>改期</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setLinking(node)}>关联提交并办结</DropdownMenuItem>
          {node.pendingConfirm ? <DropdownMenuItem onSelect={() => void dismissDeadline(node)}>忽略草稿</DropdownMenuItem> : null}
        </RowMenu>
      </>
    );
  }

  const [inspectedKey, inspect] = useState<string>();
  const inspected = nodes.find(n => n.key === inspectedKey);
  const visible = mine ? nodes.filter(n => owners?.[n.key]?.mine || n.companions.some(item=>item.taskId&&owners?.["task-"+item.taskId]?.mine)) : nodes;
  const addItems = [
    { key: "task", label: viewSwitch ? "自定义节点" : "任务", hint: "可指派负责人，日期可空", icon: ListChecks, onSelect: add?.onAddTask },
    { key: "deadline", label: "期限", hint: "法定或约定期限", icon: Scale, onSelect: add?.onAddDeadline },
    { key: "hearing", label: "开庭", hint: "同时进入日程", icon: Landmark, onSelect: add?.onAddHearing },
    { key: "preservation", label: "财产保全", hint: "登记保全与到期日", icon: Shield, onSelect: add?.onAddPreservation }
  ].filter((item) => item.onSelect);

  return (
    <section className="card" aria-label={viewSwitch ? "重要时限" : "时限"}>
      <div className="panel-head">
        <div className="panel-title">
          <CalendarClock className="ic" strokeWidth={1.8} />
          {viewSwitch ?? <>{mine ? "我负责的节点" : "全案节点"} <span className="mo-count">{visible.length}</span></>}
          {owners && onMineChange && <button type="button" className="btn btn-ghost btn-sm" aria-pressed={mine}
            onClick={() => onMineChange(!mine)}>{mine ? "查看全案" : "我负责"}</button>}
        </div>
        {canManage ? (
          <div className="flex items-center gap-2">
            {add?.onRegisterService ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={add.onRegisterService}>
                <Send />
                登记送达
              </button>
            ) : null}
            {addDialog ? (
              <Dialog open={addDialog.open} onOpenChange={addDialog.onChange}>
                <DialogContent className="sm:max-w-md">
                  <DialogTitle>新增事项</DialogTitle>
                  <DialogDescription>选择本次要登记的事项类型</DialogDescription>
                  <div className="grid gap-1">
                    {addItems.map(({ key, label, hint, icon: Icon, onSelect }) => (
                      <button key={key} type="button" className="flex items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-muted"
                        onClick={() => { addDialog.onChange(false); onSelect?.(); }}>
                        <Icon className="size-5 text-[var(--teal)]" />
                        <span>{label}<span className="block text-xs text-muted-foreground">{hint}</span></span>
                      </button>
                    ))}
                  </div>
                </DialogContent>
              </Dialog>
            ) : addItems.length ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="btn btn-secondary btn-sm">
                    <Plus />
                    新增事项
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  {addItems.map(({ key, label, hint, icon: Icon, onSelect }) => (
                    <DropdownMenuItem key={key} onSelect={onSelect} className="items-start gap-2.5 py-2">
                      <Icon className="mt-0.5 h-4 w-4 text-[var(--t-muted)]" strokeWidth={1.8} />
                      <span className="flex flex-col">
                        <span className="text-[13px] font-medium">{label}</span>
                        <span className="text-[11px] text-muted-foreground">{hint}</span>
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </div>

      {visible.length ? (
        visible.map((node) => (
          <NodeRow
            key={node.key}
            node={node}
            showProcedure={multiProcedure}
            owner={node.kind === "task" && node.meta.startsWith("负责人 " + owners?.[node.key]?.name) ? undefined : owners?.[node.key]?.name}
            onInspect={owners ? () => inspect(node.key) : undefined}
            actions={rowActions(node)}
            gates={closeGates} onCloseCompanion={canCloseCompanion ? (companion) => companion.taskId && setClosing({ taskId: companion.taskId, gate: companion.gate, label: companion.label }) : undefined}
          />
        ))
      ) : (
        <div className="nd-empty">
          <span>{mine ? "暂无由我负责的未办节点" : "暂无未办结的期限、开庭、保全到期或任务"}</span>
        </div>
      )}
      {children}
      {settledCount > 0 && onShowSettled ? (
        <button type="button" className="dos-more" onClick={onShowSettled}>
          查看已处置事项（{settledCount}）
        </button>
      ) : null}

      {inspected && <Sheet open onOpenChange={open => { if (!open) inspect(undefined); }}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetTitle className="break-words pr-8">{inspected.title}</SheetTitle>
          <SheetDescription>{inspected.procedureLabel ?? "全案"} · {inspected.at ? shDayKey(inspected.at) + " · " : ""}{whenText(inspected).text}</SheetDescription>
          {owners?.[inspected.key] && <p className="mt-4 text-sm">责任人　{owners[inspected.key].name}</p>}
          <p className="my-4 whitespace-pre-wrap break-words text-sm">{inspected.meta}</p>
          {inspected.companions.map(item => <p key={item.code} className="flex justify-between gap-3 border-t py-3 text-sm">
            <span>{item.label}</span><span>{COMPANION_STATE_LABEL[item.state]}</span>
          </p>)}
          {renderActions?.(inspected)}
          {onShowSeals && inspected.companions.some(item => item.gate === "SEAL_BACKFILL") &&
            <button type="button" className="btn btn-secondary" onClick={() => { inspect(undefined); onShowSeals(); }}>查看本案用印记录</button>}
        </SheetContent>
      </Sheet>}
      {adjusting ? (
        <AdjustDeadlineDialog
          deadline={adjusting}
          onClose={() => {
            setAdjusting(null);
            router.refresh();
          }}
        />
      ) : null}
      {renewing ? <RenewPropertyDialog open onOpenChange={(open) => !open && setRenewing(null)} property={renewing} /> : null}
      {setup ? <CompanionSetupDialog node={setup} onClose={() => setSetup(null)} /> : null}
      {linking ? <LinkSubmissionDialog node={linking} onClose={() => setLinking(null)} /> : null}
      {closing && evidence ? <CompanionCloseDialog target={closing} evidence={evidence} onClose={() => setClosing(null)} /> : null}
    </section>
  );
}

function RowMenu({ title, disabled, children }: { title: string; disabled: boolean; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`更多操作：${title}`} disabled={disabled}>
          <MoreHorizontal />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
