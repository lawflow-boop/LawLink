"use client";

import { useEffect, useState } from "react";
import type { ApprovalAction, MatterCategory, SealType } from "@prisma/client";
import { AlertTriangle, CheckCircle2, GitBranch, Loader2, SkipForward } from "lucide-react";
import { previewApprovalChain, type ApprovalChainPreview } from "@/server/approvals/route-actions";

export function ApprovalChainPreviewCard({
  action,
  matterId,
  intakeId,
  matterCategory,
  sealTypes,
  sealDocTypeId,
  enabled = true,
  onValidityChange
}: {
  action: ApprovalAction;
  matterId?: string | null;
  intakeId?: string | null;
  matterCategory?: MatterCategory | null;
  sealTypes?: SealType[];
  sealDocTypeId?: string | null;
  enabled?: boolean;
  onValidityChange?: (valid: boolean) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<ApprovalChainPreview | null>(null);
  const sealKey = (sealTypes ?? []).join(",");

  useEffect(() => {
    if (!enabled) {
      setPreview(null);
      onValidityChange?.(true);
      return;
    }
    let cancelled = false;
    setLoading(true);
    onValidityChange?.(false);
    previewApprovalChain({
      action,
      matterId: matterId ?? null,
      intakeId: intakeId ?? null,
      matterCategory: matterCategory ?? null,
      sealTypes: sealTypes?.length ? sealTypes : undefined,
      sealDocTypeId: sealDocTypeId ?? null
    })
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        onValidityChange?.(res.ok);
      })
      .catch(() => {
        if (cancelled) return;
        setPreview({ ok: false, unified: true, error: "审批链预览加载失败，请稍后重试", steps: [] });
        onValidityChange?.(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, matterId, intakeId, matterCategory, sealKey, sealDocTypeId, enabled]);

  if (!enabled) return null;
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        正在预演审批链…
      </div>
    );
  }
  if (!preview || !preview.unified) return null;

  if (preview.ok && preview.selfConfirmed) {
    return <p role="status" className="rounded-lg border p-3 text-sm">
      本次单章申请可自确认，提交后直接进入待盖章。盖章后仍须由有权人员回填盖章件。
    </p>;
  }

  if (!preview.ok) {
    return (
      <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-destructive">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <div className="font-medium">当前无法提交审批</div>
          <div className="mt-0.5">{preview.error}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border bg-muted/20 p-3 text-xs">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <GitBranch className="h-3.5 w-3.5 text-primary" />
          送审审批链预览
        </span>
        <span className="text-[11px] text-muted-foreground">
          {preview.isTeamAffair ? `团队事务${preview.teamName ? ` · ${preview.teamName}` : ""}` : "所级事务"}
        </span>
      </div>
      <ol className="space-y-1.5">
        {preview.steps.map((step) => (
          <li key={step.stepOrder} className="flex flex-wrap items-center gap-1.5 rounded bg-background px-2.5 py-1.5">
            {step.status === "SKIPPED" ? (
              <SkipForward className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
            )}
            <span className="font-medium">第 {step.stepOrder} 步 · {step.stageLabel}</span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{step.signModeLabel}</span>
            <span className="text-foreground">{step.approvers.map((a) => a.name).join("、")}</span>
            {step.mergedTeamLeader && (
              <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-700">兼团队负责人与所级</span>
            )}
            {step.skipReason && (
              <span className="text-[11px] text-muted-foreground">（{step.skipReason}）</span>
            )}
            {step.itemLabels.length > 1 && (
              <span className="text-[11px] text-muted-foreground">覆盖：{step.itemLabels.join(" + ")}</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
