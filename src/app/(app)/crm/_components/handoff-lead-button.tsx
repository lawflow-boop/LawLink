"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { actionErrorMessage } from "@/lib/action-error";
import { handOffSalesLead } from "@/server/crm/handoff";

export function HandoffLeadButton({
  salesLeadId,
  clientId,
  alreadyHandedOff,
}: {
  salesLeadId: string;
  clientId: string;
  alreadyHandedOff: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function handoff() {
    setError("");
    startTransition(async () => {
      try {
        if (!alreadyHandedOff) {
          await handOffSalesLead({
            salesLeadId,
            operationId: crypto.randomUUID(),
          });
        }
        const query = new URLSearchParams({
          tab: "intake",
          new: "1",
          clientId,
          salesLeadId,
        });
        router.push(`/matters?${query.toString()}`);
        router.refresh();
      } catch (caught) {
        setError(actionErrorMessage(caught) || "移交失败，请稍后重试");
      }
    });
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={handoff}
        disabled={pending}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-[9px] border border-[var(--teal)] bg-[var(--teal-soft)] px-4 text-sm font-medium text-[var(--teal)] disabled:opacity-60"
      >
        {pending ? (
          <LoaderCircle aria-hidden="true" className="animate-spin" size={16} />
        ) : null}
        移交律师并创建收案
        <ArrowRight aria-hidden="true" size={15} />
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-[var(--red)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
