"use client";

import {
  type FormEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, LoaderCircle, PhoneCall, X } from "lucide-react";
import { ActionError, actionErrorMessage } from "@/lib/action-error";
import { queueCrmActivity } from "@/lib/crm/outbox";
import { cn } from "@/lib/utils";
import { recordSalesLeadActivity } from "@/server/crm/activities";

type Outcome =
  | "NO_ANSWER"
  | "CONNECTED"
  | "VISIT_BOOKED"
  | "DEFERRED"
  | "NO_INTENT"
  | "OTHER";
type IntentLevel = "A" | "B" | "C";

const OUTCOMES: { value: Outcome; label: string }[] = [
  { value: "NO_ANSWER", label: "未接通" },
  { value: "CONNECTED", label: "接通" },
  { value: "VISIT_BOOKED", label: "预约到所" },
  { value: "DEFERRED", label: "暂缓" },
  { value: "NO_INTENT", label: "无意向" },
  { value: "OTHER", label: "其他" },
];

function localDateTimeValue(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function shortcutDate(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return localDateTimeValue(date);
}

function isNetworkFailure(error: unknown) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  return (
    error instanceof TypeError ||
    (error instanceof Error &&
      /failed to fetch|network|load failed|fetch failed|unexpected response/i.test(
        error.message,
      ))
  );
}

export function CallOutcomeSheet({
  salesLeadId,
  clientName,
  followUpId,
  triggerLabel = "记录通话",
  onQueued,
}: {
  salesLeadId: string;
  clientName?: string;
  followUpId?: string | null;
  triggerLabel?: string;
  onQueued?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [operationId, setOperationId] = useState("");
  const [outcome, setOutcome] = useState<Outcome>("CONNECTED");
  const [summary, setSummary] = useState("");
  const [intentLevel, setIntentLevel] = useState<IntentLevel | undefined>();
  const [visitAt, setVisitAt] = useState("");
  const [nextFollowUpAt, setNextFollowUpAt] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const visitRef = useRef<HTMLInputElement>(null);
  const nextFollowUpRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, pending]);

  function openSheet() {
    setOperationId(crypto.randomUUID());
    setOutcome("CONNECTED");
    setSummary("");
    setIntentLevel(undefined);
    setVisitAt("");
    setNextFollowUpAt("");
    setError("");
    setNotice("");
    setOpen(true);
  }

  function focusFirstInvalid() {
    if (
      ["CONNECTED", "VISIT_BOOKED", "DEFERRED", "NO_INTENT"].includes(
        outcome,
      ) &&
      !summary.trim()
    ) {
      summaryRef.current?.focus();
      return "接通电话必须填写沟通摘要";
    }
    if (outcome === "VISIT_BOOKED" && !visitAt) {
      visitRef.current?.focus();
      return "预约到所必须填写到所时间";
    }
    if (!nextFollowUpAt && outcome !== "DEFERRED") {
      nextFollowUpRef.current?.focus();
      return "请安排下次跟进，或将结果标记为暂缓并说明原因";
    }
    return "";
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError = focusFirstInvalid();
    if (validationError) {
      setError(validationError);
      return;
    }

    setPending(true);
    setError("");
    setNotice("");
    const now = new Date();
    const nextDate = nextFollowUpAt ? new Date(nextFollowUpAt) : null;
    const visitDate = visitAt ? new Date(visitAt) : null;

    try {
      await recordSalesLeadActivity({
        salesLeadId,
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome,
        summary,
        intentLevel: intentLevel ?? null,
        occurredAt: now,
        visitAt: visitDate,
        nextAction: "",
        nextFollowUpAt: nextDate,
        followUpId: followUpId ?? null,
        operationId,
      });
      setOpen(false);
      router.refresh();
    } catch (caught) {
      if (isNetworkFailure(caught)) {
        await queueCrmActivity({
          operationId,
          salesLeadId,
          payload: {
            channel: "PHONE",
            direction: "OUTBOUND",
            outcome,
            summary,
            intentLevel: intentLevel ?? null,
            occurredAt: now.toISOString(),
            visitAt: visitDate?.toISOString() ?? null,
            nextFollowUpAt: nextDate?.toISOString() ?? null,
            followUpId: followUpId ?? null,
          },
          createdAt: now,
        });
        setNotice("等待网络");
        onQueued?.();
      } else {
        setError(
          caught instanceof ActionError
            ? caught.message
            : actionErrorMessage(caught) || "保存失败，请稍后重试",
        );
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] border border-[var(--bd-default)] bg-card px-3 text-xs font-medium text-foreground"
        onClick={openSheet}
      >
        <PhoneCall aria-hidden="true" size={15} />
        {triggerLabel}
      </button>
      {open ? (
        <div className="fixed inset-0 z-[70] flex items-end bg-[var(--scrim-bg)] p-0 backdrop-blur-[2px] sm:items-center sm:justify-center sm:p-4">
          <button
            type="button"
            aria-label="关闭通话结果"
            className="absolute inset-0 cursor-default"
            onClick={() => !pending && setOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="call-outcome-title"
            className="relative max-h-[92dvh] w-full overflow-y-auto rounded-t-[20px] border border-[var(--bd-default)] bg-card p-5 shadow-[var(--sh-float)] sm:max-w-xl sm:rounded-[16px]"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="call-outcome-title"
                  className="text-lg font-semibold text-foreground"
                >
                  记录通话结果
                </h2>
                <p className="mt-1 text-sm text-[var(--t-muted)]">
                  {clientName ?? "客户"} · 有效沟通将刷新公海计时
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭"
                className="flex size-11 items-center justify-center rounded-full text-[var(--t-muted)] hover:bg-[var(--bg-hover)]"
                onClick={() => setOpen(false)}
                disabled={pending}
              >
                <X aria-hidden="true" size={18} />
              </button>
            </div>

            <form className="mt-5 space-y-5" onSubmit={submit}>
              <fieldset>
                <legend className="text-sm font-medium text-foreground">
                  本次结果
                </legend>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {OUTCOMES.map((item) => (
                    <label
                      key={item.value}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center justify-center rounded-[9px] border px-2 text-center text-xs",
                        outcome === item.value
                          ? "border-[var(--teal)] bg-[var(--teal-soft)] text-[var(--teal)]"
                          : "border-[var(--bd-default)] text-[var(--t-secondary)]",
                      )}
                    >
                      <input
                        type="radio"
                        name="outcome"
                        value={item.value}
                        checked={outcome === item.value}
                        onChange={() => {
                          setOutcome(item.value);
                          setError("");
                        }}
                        className="sr-only"
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <span className="text-sm font-medium text-foreground">
                  客户意向
                </span>
                <div className="mt-2 flex gap-2" aria-label="客户意向">
                  {(["A", "B", "C"] as const).map((level) => (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={intentLevel === level}
                      className={cn(
                        "min-h-11 min-w-11 rounded-full border px-4 text-sm font-medium",
                        intentLevel === level
                          ? "border-[var(--teal)] bg-[var(--teal)] text-white"
                          : "border-[var(--bd-default)] text-[var(--t-secondary)]",
                      )}
                      onClick={() =>
                        setIntentLevel((current) =>
                          current === level ? undefined : level,
                        )
                      }
                    >
                      {level}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="text-sm font-medium text-foreground">
                  沟通摘要
                </span>
                <textarea
                  ref={summaryRef}
                  aria-label="沟通摘要"
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                  rows={4}
                  maxLength={3000}
                  placeholder="客户关注点、预算、顾虑和下一步"
                  className="mt-2 w-full rounded-[10px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 py-2.5 text-sm outline-none focus:border-[var(--teal)] focus:ring-[3px] focus:ring-[rgba(0,123,127,0.14)]"
                />
              </label>

              {outcome === "VISIT_BOOKED" ? (
                <label className="block">
                  <span className="text-sm font-medium text-foreground">
                    到所时间
                  </span>
                  <input
                    ref={visitRef}
                    aria-label="到所时间"
                    type="datetime-local"
                    value={visitAt}
                    onChange={(event) => setVisitAt(event.target.value)}
                    className="mt-2 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 text-sm"
                  />
                </label>
              ) : null}

              <div>
                <span className="text-sm font-medium text-foreground">
                  下次跟进
                </span>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {[
                    { label: "明天", days: 1 },
                    { label: "3 天后", days: 3 },
                    { label: "7 天后", days: 7 },
                  ].map((item) => (
                    <button
                      key={item.days}
                      type="button"
                      className="min-h-11 rounded-[9px] border border-[var(--bd-default)] px-2 text-xs text-[var(--t-secondary)]"
                      onClick={() => {
                        setNextFollowUpAt(shortcutDate(item.days));
                        setError("");
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                  <label className="flex min-h-11 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--bd-default)] px-2 text-xs text-[var(--t-secondary)]">
                    <CalendarPlus
                      aria-hidden="true"
                      className="mr-1"
                      size={14}
                    />
                    自定义
                  </label>
                </div>
                <input
                  ref={nextFollowUpRef}
                  aria-label="下次跟进时间"
                  type="datetime-local"
                  value={nextFollowUpAt}
                  onChange={(event) => setNextFollowUpAt(event.target.value)}
                  className="mt-2 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 text-sm"
                />
              </div>

              {error ? (
                <p role="alert" className="text-sm text-[var(--red)]">
                  {error}
                </p>
              ) : null}
              {notice ? (
                <p className="text-sm text-[var(--amber)]" role="status">
                  {notice}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={pending}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-[var(--teal)] px-4 text-sm font-semibold text-white disabled:opacity-60"
              >
                {pending ? (
                  <LoaderCircle
                    aria-hidden="true"
                    className="animate-spin"
                    size={17}
                  />
                ) : null}
                {pending ? "正在保存…" : "保存通话结果"}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
