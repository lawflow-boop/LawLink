"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { MatterNode } from "@/lib/matters/nodes";
import { arrangePaymentNotice } from "@/server/tasks/actions";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDate } from "@/lib/utils";
import type { CaseFile } from "./matter-formalities";
import { SealRequestButton } from "./approvals-panel";

export function NodeProcedureActions({
  node,
  nodes,
  matterId,
  title,
  files,
  canRequest,
  canSchedule,
  canFinance,
  register,
  statuses,
}: {
  node: MatterNode;
  nodes: MatterNode[];
  matterId: string;
  title: string;
  files: CaseFile[];
  canRequest: boolean;
  canSchedule: boolean;
  canFinance: boolean;
  register: (id: string) => void;
  statuses: Record<string, string>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [choice, setChoice] = useState("");
  const open =
    node.kind === "task" && node.companion
      ? [{ ...node.companion, taskId: node.id }]
      : node.companions.filter((t) => t.taskId);
  const seal = open.find((t) => t.gate === "SEAL_BACKFILL");
  const payment = open.find((t) => t.gate === "FINANCE_PAYMENT");
  const alternatives = nodes
    .filter((n) => n.procedureId === node.procedureId && n.id !== node.id)
    .flatMap((n) =>
      n.companions.flatMap((t) =>
        t.gate === "FINANCE_PAYMENT" && t.taskId ? [{ id: t.taskId, title: n.title }] : [],
      ),
    );
  const docs = files.filter(
    (f) =>
      !f.sealAttachment && f.mimeType === "application/pdf" &&
      f.isLatest !== false &&
      (!f.procedureId || !node.procedureId || f.procedureId === node.procedureId),
  );
  return (
    <div className="my-3 flex flex-col items-start gap-3 text-sm">
      {open.map(
        (t) =>
          statuses[t.taskId!] && (
            <p key={t.code}>
              {t.label} · {statuses[t.taskId!]}
            </p>
          ),
      )}
      {canRequest && seal?.taskId && statuses[seal.taskId] !== "已申请用印" && (
        <SealRequestButton
          matterId={matterId}
          matterTitle={title}
          companion={{
            id: seal.taskId,
            label: node.kind === "task" ? node.title : seal.label + " · " + node.title,
            files: docs,
          }}
        />
      )}
      {canSchedule &&
        node.kind === "deadline" &&
        node.procedureId &&
        open.some((t) => t.gate === "HANDLER_RECEIPT") && (
          <button className="btn btn-secondary" onClick={() => register(node.procedureId!)}>
            登记提交与回执
          </button>
        )}
      {payment && !canFinance && (
        <p className="text-xs text-muted-foreground">
          办理计划日期可在日程中核对。未收到通知时请勿按上诉日期推定缴费截止日。
        </p>
      )}
      {payment && (
        <p>
          {canFinance ? (
            <a className="underline" href={"/finance#payment-" + payment.taskId}>
              前往财务核验付款
            </a>
          ) : (
            "等待财务核对付款或外部凭证"
          )}
        </p>
      )}
      {canSchedule && node.kind === "deadline" && node.paymentNotice && !node.pendingConfirm && node.at && (
        <div className="space-y-2 border-t pt-3">
          <label>
            按本通知日期安排缴费 · {formatDate(node.at)}
            <select
              className="mt-1 w-full rounded-md border bg-background p-2"
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
            >
              <option value="">请选择对应事项</option>
              <option value="new">独立生成缴费待办</option>
              {alternatives.map((a) => (
                <option key={a.id} value={a.id}>
                  关联并调整日期 · {a.title}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn btn-secondary"
            disabled={!choice || pending}
            onClick={() =>
              start(async () => {
                try {
                  await arrangePaymentNotice({
                    deadlineId: node.id,
                    date: new Date(node.at!).toISOString(),
                    taskId: choice === "new" ? undefined : choice,
                  });
                  toast.success("缴费手续已安排，未记账");
                  router.refresh();
                } catch (err) {
                  toast.error(actionErrorMessage(err));
                }
              })
            }
          >
            确认安排缴费
          </button>
        </div>
      )}
    </div>
  );
}
