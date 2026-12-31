import { CheckCircle2, Circle, Clock3, SkipForward, XCircle } from "lucide-react";
import { SIGN_MODE_LABELS, STEP_STAGE_LABELS } from "@/lib/approvals/unified-types";
import type { ApprovalTimelineView } from "@/server/approvals/runtime";
import { formatDateTime } from "@/lib/utils";
import type { ApprovalSignMode, ApprovalStepStage } from "@prisma/client";

const STEP_STATUS_TEXT: Record<string, string> = {
  WAITING: "等待中",
  ACTIVE: "待审批",
  APPROVED: "已通过",
  REJECTED: "已驳回",
  RETURNED: "已退回",
  SKIPPED: "已跳过",
  CANCELLED: "已撤回"
};

const ASSIGNEE_STATUS_TEXT: Record<string, string> = {
  PENDING: "待处理",
  APPROVED: "已通过",
  REJECTED: "已驳回",
  RETURNED: "退回补正",
  SKIPPED: "已跳过"
};

export function ApprovalTimeline({ timeline }: { timeline: ApprovalTimelineView | null | undefined }) {
  if (!timeline) return null;

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <span className="font-semibold text-foreground">审批链 · {timeline.code}</span>
        <span className="text-muted-foreground">
          {timeline.isTeamAffair ? `团队事务${timeline.teamName ? `（${timeline.teamName}）` : ""}` : "所级事务"}
        </span>
      </div>

      {timeline.items.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {timeline.items.map((it) => (
            <span key={it.id} className="rounded-md border bg-muted/40 px-2 py-0.5 text-[11px]">
              {it.label}
              {it.routeName ? ` · ${it.routeName}` : ""}
            </span>
          ))}
        </div>
      )}

      <ol className="space-y-2">
        {timeline.steps.map((step) => {
          const Icon =
            step.status === "APPROVED"
              ? CheckCircle2
              : step.status === "REJECTED" || step.status === "RETURNED"
              ? XCircle
              : step.status === "SKIPPED"
              ? SkipForward
              : step.status === "ACTIVE"
              ? Clock3
              : Circle;
          const iconTone =
            step.status === "APPROVED"
              ? "text-emerald-600"
              : step.status === "REJECTED" || step.status === "RETURNED"
              ? "text-destructive"
              : step.status === "ACTIVE"
              ? "text-amber-600"
              : "text-muted-foreground";
          const stageLabel = STEP_STAGE_LABELS[step.stage as ApprovalStepStage] ?? step.stage;
          const modeLabel =
            step.assignees.length <= 1
              ? "单人审批"
              : SIGN_MODE_LABELS[step.signMode as ApprovalSignMode] ?? step.signMode;

          return (
            <li key={step.id} className="rounded-lg border bg-card p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} />
                  <span>第 {step.stepOrder} 步 · {stageLabel}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-normal text-muted-foreground">
                    {modeLabel}
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground">{STEP_STATUS_TEXT[step.status] ?? step.status}</span>
              </div>

              {step.skipReason && (
                <p className="mt-1 text-[11px] text-muted-foreground">{step.skipReason}</p>
              )}
              {step.itemLabels.length > 1 && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  覆盖事项：{step.itemLabels.join(" + ")}
                </p>
              )}

              <ul className="mt-1.5 space-y-1">
                {step.assignees.map((a) => (
                  <li key={a.userId} className="flex flex-wrap items-baseline justify-between gap-2 rounded bg-muted/30 px-2 py-1">
                    <span className="font-medium text-foreground">{a.userName}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {ASSIGNEE_STATUS_TEXT[a.status] ?? a.status}
                      {a.decidedAt ? ` · ${formatDateTime(a.decidedAt)}` : ""}
                    </span>
                    {a.note && <p className="w-full text-[11px] text-muted-foreground">意见：{a.note}</p>}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
