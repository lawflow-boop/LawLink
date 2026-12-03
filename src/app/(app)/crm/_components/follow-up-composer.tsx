"use client";

import { type FormEvent, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, LoaderCircle } from "lucide-react";
import { ActionError, actionErrorMessage } from "@/lib/action-error";
import { FOLLOW_UP_TYPE_LABELS } from "@/lib/crm/display";
import { createSalesFollowUp } from "@/server/crm/follow-ups";

function tomorrowMorning() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function FollowUpComposer({ salesLeadId }: { salesLeadId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    startTransition(async () => {
      try {
        await createSalesFollowUp({
          salesLeadId,
          type: String(form.get("type")) as
            | "CALL"
            | "WECHAT"
            | "MEETING"
            | "OFFICE_VISIT"
            | "MATERIAL"
            | "OTHER",
          title: String(form.get("title") ?? ""),
          dueAt: new Date(String(form.get("dueAt") ?? "")),
          priority: Number(form.get("priority") ?? 0),
        });
        setOpen(false);
        router.refresh();
      } catch (caught) {
        setError(
          caught instanceof ActionError
            ? caught.message
            : actionErrorMessage(caught) || "保存失败，请稍后重试",
        );
      }
    });
  }

  if (!open) {
    return (
      <button
        type="button"
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-[9px] border border-[var(--bd-default)] bg-card text-sm font-medium text-[var(--t-secondary)]"
        onClick={() => setOpen(true)}
      >
        <CalendarPlus aria-hidden="true" size={16} />
        安排下次跟进
      </button>
    );
  }

  return (
    <form
      className="space-y-3 rounded-[12px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] p-3"
      onSubmit={submit}
    >
      <label className="block text-xs font-medium text-[var(--t-secondary)]">
        跟进事项
        <input
          name="title"
          required
          maxLength={200}
          placeholder="例如：确认是否到所"
          className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-3 text-sm"
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs font-medium text-[var(--t-secondary)]">
          方式
          <select
            name="type"
            className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-2 text-sm"
          >
            {Object.entries(FOLLOW_UP_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-medium text-[var(--t-secondary)]">
          优先级
          <select
            name="priority"
            className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-2 text-sm"
          >
            <option value="0">普通</option>
            <option value="1">较高</option>
            <option value="2">紧急</option>
          </select>
        </label>
      </div>
      <label className="block text-xs font-medium text-[var(--t-secondary)]">
        截止时间
        <input
          name="dueAt"
          type="datetime-local"
          required
          defaultValue={tomorrowMorning()}
          className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-3 text-sm"
        />
      </label>
      {error ? (
        <p role="alert" className="text-xs text-[var(--red)]">
          {error}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="min-h-11 rounded-[9px] border border-[var(--bd-default)] bg-card text-sm"
          disabled={pending}
        >
          取消
        </button>
        <button
          type="submit"
          className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--teal)] text-sm font-medium text-white"
          disabled={pending}
        >
          {pending ? (
            <LoaderCircle
              aria-hidden="true"
              className="animate-spin"
              size={15}
            />
          ) : null}
          保存
        </button>
      </div>
    </form>
  );
}
