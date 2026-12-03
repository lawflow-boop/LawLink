"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, LockKeyhole, Waves } from "lucide-react";
import { ActionError, actionErrorMessage } from "@/lib/action-error";
import {
  formatCrmDateTime,
  maskPhone,
  SOURCE_CATEGORY_LABELS,
} from "@/lib/crm/display";
import { claimSalesLead } from "@/server/crm/claims";

export function PoolLeadCard({
  lead,
  canClaim,
  firstFollowUpHours,
}: {
  lead: {
    id: string;
    clientName: string;
    title: string;
    phone?: string | null;
    intentLevel?: "A" | "B" | "C" | null;
    sourceName?: string | null;
    sourceCategory?: string | null;
    lastEffectiveFollowUpAt?: string | null;
    poolEnteredAt?: string | null;
    returnReason?: string | null;
  };
  canClaim: boolean;
  firstFollowUpHours: number;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [operationId, setOperationId] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function claim() {
    const nextOperationId = operationId || crypto.randomUUID();
    setOperationId(nextOperationId);
    setError("");
    startTransition(async () => {
      try {
        await claimSalesLead({
          salesLeadId: lead.id,
          operationId: nextOperationId,
        });
        router.refresh();
      } catch (caught) {
        setError(
          caught instanceof ActionError
            ? caught.message
            : actionErrorMessage(caught) || "领取失败，请稍后重试",
        );
      }
    });
  }

  return (
    <article className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-foreground">
            {lead.clientName}
          </h2>
          <p className="mt-0.5 truncate text-sm text-[var(--t-secondary)]">
            {lead.title}
          </p>
        </div>
        {lead.intentLevel ? (
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--teal-soft)] text-sm font-bold text-[var(--teal)]">
            {lead.intentLevel}
          </span>
        ) : null}
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
        <div>
          <dt className="text-[var(--t-faint)]">联系电话</dt>
          <dd className="mt-0.5 flex items-center gap-1 text-[var(--t-secondary)]">
            <LockKeyhole aria-hidden="true" size={12} />
            {maskPhone(lead.phone)}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--t-faint)]">来源</dt>
          <dd className="mt-0.5 text-[var(--t-secondary)]">
            {lead.sourceName ??
              SOURCE_CATEGORY_LABELS[lead.sourceCategory ?? "OTHER"] ??
              "其他"}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--t-faint)]">最后有效跟进</dt>
          <dd className="mt-0.5 text-[var(--t-secondary)]">
            {formatCrmDateTime(lead.lastEffectiveFollowUpAt)}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--t-faint)]">入公海时间</dt>
          <dd className="mt-0.5 text-[var(--t-secondary)]">
            {formatCrmDateTime(lead.poolEnteredAt)}
          </dd>
        </div>
      </dl>
      {lead.returnReason ? (
        <p className="mt-3 rounded-[9px] bg-[var(--bg-sunken)] p-2.5 text-xs leading-5 text-[var(--t-muted)]">
          入海原因：{lead.returnReason}
        </p>
      ) : null}

      {error ? (
        <p className="mt-3 text-xs text-[var(--red)]" role="alert">
          {error}
        </p>
      ) : null}

      {canClaim ? (
        <div className="mt-4">
          {confirming ? (
            <div className="rounded-[10px] border border-[var(--amber-line)] bg-[var(--amber-bg)] p-3">
              <p className="text-xs leading-5 text-[var(--t-secondary)]">
                领取后须在{" "}
                {formatCrmDateTime(
                  new Date(Date.now() + firstFollowUpHours * 3_600_000),
                )}{" "}
                前完成首次有效跟进，逾期可能自动回收。
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className="min-h-11 rounded-[9px] border border-[var(--bd-default)] bg-card text-xs"
                  onClick={() => setConfirming(false)}
                  disabled={pending}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--teal)] text-xs font-medium text-white"
                  onClick={claim}
                  disabled={pending}
                >
                  {pending ? (
                    <LoaderCircle
                      aria-hidden="true"
                      className="animate-spin"
                      size={15}
                    />
                  ) : null}
                  确认领取
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-[9px] bg-[var(--teal)] text-sm font-medium text-white"
              onClick={() => setConfirming(true)}
            >
              <Waves aria-hidden="true" size={16} />
              领取客户
            </button>
          )}
        </div>
      ) : (
        <p className="mt-4 text-center text-xs text-[var(--t-muted)]">
          仅客户顾问可自行领取，管理者可在分配页统一处理。
        </p>
      )}
    </article>
  );
}
