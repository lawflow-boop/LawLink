"use client";

/** 节点清单用到的弹窗：添加任务、安排配套手续、核验关闭配套手续、关联提交并办结 */
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { completeDeadlineWithSubmission } from "@/server/deadlines/confirm";
import { listServiceEvents } from "@/server/events/actions";
import type { ServiceEventView } from "@/server/events/core";
import { createCompanionTasks, createTask } from "@/server/tasks/actions";
import type { CompanionItemCode } from "@/lib/service-events/companion-checklist";
import { serviceEventDocTypeLabel } from "@/lib/service-events/vocab";
import { COMPANION_STATE_LABEL, type MatterNode } from "@/lib/matters/nodes";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDateTime } from "@/lib/utils";
export { CompanionCloseDialog, type CompanionEvidence } from "@/components/matters/companion-close-dialog";

const NONE = "__none__";

function useSubmit(onDone: () => void) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const submit = (action: () => Promise<string>, failure: string) =>
    startTransition(async () => {
      try {
        toast.success(await action());
        onDone();
        router.refresh();
      } catch (err) {
        toast.error(failure, { description: actionErrorMessage(err) });
      }
    });
  return { pending, submit };
}

export function AddTaskDialog({ matterId, users, onClose }: { matterId: string; users: { id: string; name: string }[]; onClose: () => void }) {
  const { pending, submit } = useSubmit(onClose);
  const [title, setTitle] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [priority, setPriority] = useState("0");
  const [assigneeId, setAssigneeId] = useState(NONE);
  const [description, setDescription] = useState("");

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>添加任务</DialogTitle>
          <DialogDescription>指派后，负责人会收到通知。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="node-task-title">任务标题 *</Label>
            <Input id="node-task-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="如：领取盖章后的上诉状" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="node-task-due">截止日期</Label>
              <Input id="node-task-due" type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>优先级</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger aria-label="优先级"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">普通</SelectItem>
                  <SelectItem value="1">高</SelectItem>
                  <SelectItem value="2">紧急</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>负责人</Label>
            <Select value={assigneeId} onValueChange={setAssigneeId}>
              <SelectTrigger aria-label="负责人"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>暂不指派</SelectItem>
                {users.map((user) => <SelectItem key={user.id} value={user.id}>{user.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="node-task-desc">说明</Label>
            <Textarea id="node-task-desc" rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={pending}>取消</Button>
          <Button
            disabled={pending || !title.trim()}
            onClick={() =>
              submit(async () => {
                await createTask({
                  matterId,
                  title: title.trim(),
                  description,
                  dueAt: dueAt ? new Date(`${dueAt}T00:00:00+08:00`) : undefined,
                  priority: Number(priority),
                  assigneeId: assigneeId === NONE ? "" : assigneeId
                });
                return "任务已添加";
              }, "添加失败")
            }
          >
            添加
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CompanionSetupDialog({ node, onClose }: { node: MatterNode; onClose: () => void }) {
  const { pending, submit } = useSubmit(onClose);
  const [checked, setChecked] = useState<CompanionItemCode[]>(node.companions.filter((c) => c.state === "NONE").map((c) => c.code));

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>安排配套手续</DialogTitle>
          <DialogDescription>「{node.title}」：勾选后生成待办。系统不自动发起审批，也不自动记账。</DialogDescription>
        </DialogHeader>
        <div>
          {node.companions.map((companion) => (
            <label key={companion.code} className="flex items-start gap-2.5 border-t border-[var(--bd-hair)] py-2.5 text-[13px] first:border-t-0">
              <Checkbox
                className="mt-0.5"
                disabled={companion.state === "OPEN"}
                checked={companion.state === "OPEN" || checked.includes(companion.code)}
                onCheckedChange={(value) => setChecked((prev) => (value === true ? [...prev, companion.code] : prev.filter((code) => code !== companion.code)))}
              />
              <span>
                <span className="block font-medium">{companion.label}</span>
                <span className="block text-[11.5px] text-muted-foreground">
                  {[companion.state === "NONE" ? null : COMPANION_STATE_LABEL[companion.state], companion.gateLabel].filter(Boolean).join(" · ")}
                </span>
              </span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={pending}>取消</Button>
          <Button
            disabled={pending || !checked.length}
            onClick={() =>
              submit(async () => {
                const res = await createCompanionTasks({
                  sourceType: node.kind === "preservation" ? "PRESERVATION_PROPERTY" : "DEADLINE",
                  sourceId: node.id,
                  itemCodes: checked
                });
                return res.createdIds.length ? `已生成 ${res.createdIds.length} 项待办` : "所选手续已在办理中，未重复生成";
              }, "生成失败")
            }
          >
            生成待办
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LinkSubmissionDialog({ node, onClose }: { node: MatterNode; onClose: () => void }) {
  const { pending, submit } = useSubmit(onClose);
  const [events, setEvents] = useState<ServiceEventView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [eventId, setEventId] = useState("");
  const [note, setNote] = useState("");
  const { procedureId } = node;
  const receipt=node.companions.find(item=>item.gate==="HANDLER_RECEIPT"&&item.state==="OPEN");
  const [alsoClose,setAlsoClose]=useState(false);

  useEffect(() => {
    if (!procedureId) return;
    let live = true;
    listServiceEvents(procedureId)
      .then((rows) => live && setEvents(rows.filter((event) => event.kind === "OUR_SUBMISSION" && !event.meta.voided)))
      .catch((err) => live && setError(actionErrorMessage(err) || "读取失败"));
    return () => {
      live = false;
    };
  }, [procedureId]);

  const selected = events?.find((event) => event.id === eventId);

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>关联提交并办结</DialogTitle>
          <DialogDescription>「{node.title}」：选择我方提交事件。该事件须有提交时间，并有交邮凭证或回执。</DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="text-[13px] text-destructive">{error}</p>
        ) : !events ? (
          <p className="text-[13px] text-muted-foreground">读取中…</p>
        ) : !events.length ? (
          <p className="text-[13px] text-muted-foreground">还没有我方提交事件。请先点「登记送达」，事件类型选「我方提交」。</p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>提交事件</Label>
              <Select value={eventId} onValueChange={setEventId}>
                <SelectTrigger aria-label="提交事件"><SelectValue placeholder="请选择" /></SelectTrigger>
                <SelectContent>
                  {events.map((event) => (
                    <SelectItem key={event.id} value={event.id}>
                      {[
                        serviceEventDocTypeLabel[event.meta.docType],
                        event.submittedAt ? formatDateTime(new Date(event.submittedAt)) : "无提交时间",
                        event.meta.source.receiptRef ? `回执 ${event.meta.source.receiptRef}` : "无凭证"
                      ].join(" · ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              {receipt?.taskId&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={alsoClose} onChange={e=>setAlsoClose(e.target.checked)}/>同时核验「{receipt.label}」</label>}
              <Label htmlFor="link-note">处理说明</Label>
              <Textarea id="link-note" rows={2} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={pending}>取消</Button>
          <Button
            disabled={pending || !selected}
            onClick={() =>
              selected &&
              submit(async () => {
                await completeDeadlineWithSubmission({ ...(alsoClose&&receipt?.taskId?{receiptTaskId:receipt.taskId}:{}),deadlineId: node.id, eventId: selected.id, expectedEventVersion: selected.meta.version, note: note.trim() });
                return "已关联提交并办结";
              }, "办结失败")
            }
          >
            关联并办结
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
