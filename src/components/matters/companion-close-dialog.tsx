"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { closeCompanionTask, receiptChoices } from "@/server/tasks/actions";
import { COMPANION_GATE_LABEL, type CompanionCloseGate } from "@/lib/service-events/companion-checklist";
import { actionErrorMessage } from "@/lib/action-error";

const NONE = "__none__";

export type CompanionEvidence = {
  /** 已盖章回填的用章单 */
  stampedSeals: { id: string; label: string }[];
  /** 本案支出（无财务查看权时为空） */
  costs: { id: string; label: string }[];
  /** 本案已实付报销单（可选） */
  paidReimbursements?: { id: string; label: string }[];
  includeEvents?: boolean;
  documents: { id: string; name: string }[];
};

/** 核验关闭：按责任岗位选择凭证，案件详情与财务页共用，权限由服务端校验 */
export function CompanionCloseDialog({
  target,
  evidence,
  onClose,
}: {
  target: { taskId: string; gate: CompanionCloseGate; label: string };
  evidence: CompanionEvidence;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [payer, setPayer] = useState("");
  const [amount, setAmount] = useState("");
  const [paidDay, setDay] = useState("");
  const [reuse, setReuse] = useState(false);
  const [reuseConfirmed, setConfirmed] = useState(false);
  const [picked, setPicked] = useState(NONE);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const { gate } = target;

  const [submissions, setSubmissions] = useState<Awaited<ReturnType<typeof receiptChoices>>>([]);
  useEffect(() => {
    if (gate !== "HANDLER_RECEIPT" || !evidence.includeEvents) return;
    let active = true;
    receiptChoices(target.taskId)
      .then((options) => {
        if (active) setSubmissions(options);
      })
      .catch(() => {
        if (active) toast.error("提交记录读取失败，请重试或手工核对凭证");
      });
    return () => {
      active = false;
    };
  }, [target.taskId, gate, evidence.includeEvents]);
  const financeOptions = [
    ...evidence.costs.map((c) => ({ id: `fee:${c.id}`, label: c.label })),
    ...(evidence.paidReimbursements ?? []).map((r) => ({ id: `reimb:${r.id}`, label: r.label })),
  ];

  const source = {
    SEAL_BACKFILL: {
      label: "已盖章的用章单",
      options: evidence.stampedSeals,
      empty: "本案还没有已盖章回填的用章单。请先完成用章和回填。",
      reference: null,
    },
    FINANCE_PAYMENT: {
      label: "本案支出流水或已实付报销单",
      options: financeOptions,
      empty: null,
      reference: "缴费凭证号",
    },
    HANDLER_RECEIPT: {
      label: submissions.length ? "本程序提交记录或回执文件" : "卷宗中的回执文件",
      options: [
        ...submissions.map((e) => ({ id: "event:" + e.id, label: "提交 · " + e.label })),
        ...evidence.documents.map((doc) => ({ id: doc.id, label: doc.name })),
      ],
      empty: null,
      reference: "回执或交邮单号",
    },
  }[gate];

  const value = picked === NONE ? null : picked;
  const ref = reference.trim() || null;

  function handleSubmit() {
    startTransition(async () => {
      try {
        const feeEntryId = gate === "FINANCE_PAYMENT" && value?.startsWith("fee:") ? value.slice(4) : null;
        const reimbursementId =
          gate === "FINANCE_PAYMENT" && value?.startsWith("reimb:") ? value.slice(6) : null;
        const event = submissions.find((e) => "event:" + e.id === value);
        await closeCompanionTask({
          taskId: target.taskId,
          ...(reuseConfirmed ? { reuseConfirmed } : {}),
          note: note.trim() || null,
          ...(gate === "SEAL_BACKFILL"
            ? { sealRequestId: value }
            : gate === "FINANCE_PAYMENT"
              ? {
                  feeEntryId,
                  ...(reimbursementId ? { reimbursementId } : {}),
                  ...(payer || amount || paidDay ? { payer, amount, paidDay } : {}),
                  paymentRef: ref,
                }
              : event
                ? { serviceEventId: event.id, eventVersion: event.version }
                : { documentId: value, receiptRef: ref }),
        });
        toast.success("已核验关闭");
        onClose();
        router.refresh();
      } catch (err) {
        if (actionErrorMessage(err).includes("确认共用")) setReuse(true);
        toast.error("关闭失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>核验并关闭</DialogTitle>
          <DialogDescription>
            {target.label}。{COMPANION_GATE_LABEL[gate]}。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {source.options.length ? (
            <div className="space-y-1.5">
              <Label>
                {source.label}
                {source.reference ? "" : " *"}
              </Label>
              <Select
                value={picked}
                onValueChange={(v) => {
                  setPicked(v);
                  setReuse(false);
                  setConfirmed(false);
                }}
              >
                <SelectTrigger aria-label={source.label}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>请选择</SelectItem>
                  {source.options.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : source.empty ? (
            <p className="text-[13px] text-muted-foreground">{source.empty}</p>
          ) : null}
          {source.reference ? (
            <div className="space-y-1.5">
              <Label htmlFor="companion-ref">
                {source.options.length ? `或填写${source.reference}` : `${source.reference} *`}
              </Label>
              <Input
                id="companion-ref"
                value={reference}
                maxLength={120}
                onChange={(e) => {
                  setReference(e.target.value);
                  setReuse(false);
                  setConfirmed(false);
                }}
              />
            </div>
          ) : null}
          {gate === "FINANCE_PAYMENT" && !value && ref && (
            <div className="grid gap-2 sm:grid-cols-3">
              <label>
                实际付款人
                <Input value={payer} maxLength={80} onChange={(e) => setPayer(e.target.value)} />
              </label>
              <label>
                付款日期
                <Input type="date" value={paidDay} onChange={(e) => setDay(e.target.value)} />
              </label>
              <label>
                金额（元）
                <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <p className="text-xs text-muted-foreground sm:col-span-3">
                当事人直接缴费只留存核对记录，不生成律所支出。
              </p>
            </div>
          )}
          {reuse && (
            <label className="flex items-center gap-2 text-sm text-destructive">
              <input
                type="checkbox"
                checked={reuseConfirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              该凭证曾用于其他手续。确认本次共用并在下方说明原因。
            </label>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="companion-note">说明</Label>
            <Textarea
              id="companion-note"
              rows={2}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button
            disabled={
              pending || (reuse && (!reuseConfirmed || !note.trim())) || !(value || (source.reference && ref))
            }
            onClick={handleSubmit}
          >
            核验关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
