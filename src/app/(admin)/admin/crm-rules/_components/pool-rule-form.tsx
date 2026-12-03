"use client";

import { type FormEvent, useState, useTransition } from "react";
import { Eye, LoaderCircle, Save } from "lucide-react";
import { ActionError, actionErrorMessage } from "@/lib/action-error";
import {
  previewLeadPoolRule,
  saveLeadPoolRule,
} from "@/server/crm/rules";
import { PoolRulePreview } from "./pool-rule-preview";

export type PoolRuleInitial = {
  version: number;
  enabled: boolean;
  warningDays: number;
  graceDays: number;
  firstFollowUpHours: number;
  maxActiveLeads: number | null;
};

type PreviewCounts = {
  OWNED: number;
  WARNING: number;
  POOL: number;
  PROTECTED: number;
  SCHEDULED: number;
  EXCLUDED: number;
};

export function PoolRuleForm({ initial }: { initial: PoolRuleInitial }) {
  const [version, setVersion] = useState(initial.version);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [warningDays, setWarningDays] = useState(initial.warningDays);
  const [graceDays, setGraceDays] = useState(initial.graceDays);
  const [firstFollowUpHours, setFirstFollowUpHours] = useState(
    initial.firstFollowUpHours,
  );
  const [maxActiveLeads, setMaxActiveLeads] = useState(
    initial.maxActiveLeads === null ? "" : String(initial.maxActiveLeads),
  );
  const [preview, setPreview] = useState<PreviewCounts | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"save" | "preview" | null>(null);
  const [pending, startTransition] = useTransition();

  function snapshot() {
    return {
      version,
      enabled,
      warningDays,
      graceDays,
      firstFollowUpHours,
      maxActiveLeads: maxActiveLeads.trim()
        ? Number(maxActiveLeads)
        : null,
    };
  }

  function handleError(caught: unknown) {
    setError(
      caught instanceof ActionError
        ? caught.message
        : actionErrorMessage(caught) || "操作失败，请稍后重试",
    );
  }

  function save() {
    setError("");
    setMessage("");
    setMode("save");
    startTransition(async () => {
      try {
        const result = await saveLeadPoolRule(snapshot());
        setVersion(result.version);
        setMessage(`规则已保存，当前版本 ${result.version}`);
      } catch (caught) {
        handleError(caught);
      } finally {
        setMode(null);
      }
    });
  }

  function runPreview() {
    setError("");
    setMessage("");
    setMode("preview");
    startTransition(async () => {
      try {
        setPreview(await previewLeadPoolRule(snapshot()));
      } catch (caught) {
        handleError(caught);
      } finally {
        setMode(null);
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save();
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={submit}
        className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4 sm:p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              全局公海规则
            </h2>
            <p className="mt-1 text-xs leading-5 text-[var(--t-muted)]">
              规则只保留一份，修改后影响全所销售机会。保存前可先预览影响范围。
            </p>
          </div>
          <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-1 text-[11px] text-[var(--t-muted)]">
            v{version}
          </span>
        </div>

        <label className="mt-4 flex min-h-11 items-center justify-between gap-3 rounded-[10px] border border-[var(--bd-default)] px-3">
          <span>
            <span className="block text-sm font-medium text-foreground">
              启用自动回收
            </span>
            <span className="block text-xs text-[var(--t-muted)]">
              小时任务会扫描预警与逾期机会
            </span>
          </span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            className="size-5 accent-[var(--teal)]"
          />
        </label>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-medium text-[var(--t-secondary)]">
            连续未跟进多少天进入预警
            <input
              type="number"
              min={1}
              max={365}
              value={warningDays}
              onChange={(event) => setWarningDays(Number(event.target.value))}
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-[var(--t-secondary)]">
            预警后宽限天数
            <input
              type="number"
              min={1}
              max={90}
              value={graceDays}
              onChange={(event) => setGraceDays(Number(event.target.value))}
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-[var(--t-secondary)]">
            领取后首次跟进时限（小时）
            <input
              type="number"
              min={1}
              max={720}
              value={firstFollowUpHours}
              onChange={(event) =>
                setFirstFollowUpHours(Number(event.target.value))
              }
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-[var(--t-secondary)]">
            单人同时持有上限（可选）
            <input
              type="number"
              min={1}
              max={1000}
              value={maxActiveLeads}
              onChange={(event) => setMaxActiveLeads(event.target.value)}
              placeholder="不限制"
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3 text-sm"
            />
          </label>
        </div>

        {error ? (
          <p role="alert" className="mt-4 text-sm text-[var(--red)]">
            {error}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="mt-4 text-sm text-[var(--green)]">
            {message}
          </p>
        ) : null}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={runPreview}
            disabled={pending}
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] border border-[var(--bd-default)] px-4 text-sm font-medium text-[var(--t-secondary)]"
          >
            {mode === "preview" ? (
              <LoaderCircle
                aria-hidden="true"
                className="animate-spin"
                size={15}
              />
            ) : (
              <Eye aria-hidden="true" size={15} />
            )}
            预览影响
          </button>
          <button
            type="submit"
            disabled={pending}
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--teal)] px-5 text-sm font-semibold text-white"
          >
            {mode === "save" ? (
              <LoaderCircle
                aria-hidden="true"
                className="animate-spin"
                size={15}
              />
            ) : (
              <Save aria-hidden="true" size={15} />
            )}
            保存规则
          </button>
        </div>
      </form>

      {preview ? (
        <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-foreground">影响预览</h2>
            <p className="mt-1 text-xs text-[var(--t-muted)]">
              按当前表单值计算，不会保存规则。
            </p>
          </div>
          <PoolRulePreview counts={preview} />
        </section>
      ) : null}
    </div>
  );
}
