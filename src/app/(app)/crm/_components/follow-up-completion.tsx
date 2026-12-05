"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, LoaderCircle } from "lucide-react";
import { ActionError, actionErrorMessage } from "@/lib/action-error";
import { completeSalesFollowUp } from "@/server/crm/follow-ups";

export function FollowUpCompletion({ followUpId }: { followUpId: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function complete() {
    const result = inputRef.current?.value.trim() ?? "";
    if (!result) {
      setError("请填写跟进结果");
      inputRef.current?.focus();
      return;
    }
    setError("");
    startTransition(async () => {
      try {
        await completeSalesFollowUp({ followUpId, result });
        setOpen(false);
        router.refresh();
      } catch (caught) {
        setError(
          caught instanceof ActionError
            ? caught.message
            : actionErrorMessage(caught) || "完成失败，请稍后重试",
        );
      }
    });
  }

  if (!open) {
    return (
      <button
        type="button"
        className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] border border-[var(--bd-default)] px-3 text-xs font-medium"
        onClick={() => setOpen(true)}
      >
        <Check aria-hidden="true" size={14} />
        记录结果
      </button>
    );
  }

  return (
    <div className="mt-3 rounded-[10px] bg-[var(--bg-sunken)] p-3">
      <label className="block text-xs font-medium text-[var(--t-secondary)]">
        跟进结果
        <textarea
          ref={inputRef}
          rows={3}
          aria-label="跟进结果"
          className="mt-1 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-3 py-2 text-sm"
        />
      </label>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-[var(--red)]">
          {error}
        </p>
      ) : null}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setOpen(false)}
          disabled={pending}
          className="min-h-11 rounded-[9px] border border-[var(--bd-default)] bg-card text-xs"
        >
          取消
        </button>
        <button
          type="button"
          onClick={complete}
          disabled={pending}
          className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--teal)] text-xs font-medium text-white"
        >
          {pending ? (
            <LoaderCircle
              aria-hidden="true"
              className="animate-spin"
              size={14}
            />
          ) : null}
          确认完成
        </button>
      </div>
    </div>
  );
}
