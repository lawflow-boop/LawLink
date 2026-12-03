"use client";

import Link from "next/link";
import { CalendarClock, ChevronRight, Phone, Sparkles } from "lucide-react";
import {
  dueDateLabel,
  formatCrmDateTime,
  SALES_LEAD_STAGE_LABELS,
} from "@/lib/crm/display";
import { CallOutcomeSheet } from "./call-outcome-sheet";

export type LeadCardData = {
  id: string;
  title: string;
  clientName: string;
  phone?: string | null;
  stage: string;
  intentLevel?: "A" | "B" | "C" | null;
  nextFollowUpAt?: string | null;
  lastEffectiveFollowUpAt?: string | null;
  poolStatus: string;
  sourceName?: string | null;
};

export function LeadCard({
  lead,
  canWrite,
}: {
  lead: LeadCardData;
  canWrite: boolean;
}) {
  return (
    <article className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4 shadow-[var(--sh-card)]">
      <div className="flex items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-[12px] bg-[var(--navy)] text-sm font-semibold text-white">
          {lead.clientName.slice(0, 1)}
        </div>
        <div className="min-w-0 flex-1">
          <Link
            href={`/crm/leads/${lead.id}`}
            className="flex min-h-11 items-center gap-1 no-underline"
          >
            <span className="truncate text-base font-semibold text-foreground">
              {lead.clientName}
            </span>
            <ChevronRight
              aria-hidden="true"
              className="shrink-0 text-[var(--t-faint)]"
              size={16}
            />
          </Link>
          <p className="truncate text-sm text-[var(--t-secondary)]">
            {lead.title}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-1 text-[11px] text-[var(--t-secondary)]">
              {SALES_LEAD_STAGE_LABELS[lead.stage] ?? lead.stage}
            </span>
            {lead.intentLevel ? (
              <span className="rounded-full bg-[var(--teal-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--teal)]">
                {lead.intentLevel} 级意向
              </span>
            ) : null}
            {lead.poolStatus === "WARNING" ? (
              <span className="rounded-full bg-[var(--amber-bg)] px-2 py-1 text-[11px] text-[var(--amber)]">
                即将回收
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-[var(--t-muted)]">
        <div className="flex items-center gap-1.5">
          <CalendarClock aria-hidden="true" size={14} />
          下次 {dueDateLabel(lead.nextFollowUpAt)}
        </div>
        <div className="flex items-center gap-1.5">
          <Sparkles aria-hidden="true" size={14} />
          有效 {formatCrmDateTime(lead.lastEffectiveFollowUpAt)}
        </div>
      </div>

      {canWrite ? (
        <div className="mt-4 grid grid-cols-[1fr_auto_auto] gap-2">
          <a
            href={lead.phone ? `tel:${lead.phone}` : undefined}
            aria-disabled={!lead.phone}
            className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--teal)] px-3 text-xs font-medium text-white no-underline ${
              lead.phone ? "" : "pointer-events-none opacity-40"
            }`}
          >
            <Phone aria-hidden="true" size={15} />
            打电话
          </a>
          <CallOutcomeSheet
            salesLeadId={lead.id}
            clientName={lead.clientName}
          />
          <Link
            href={`/crm/leads/${lead.id}#follow-ups`}
            className="inline-flex min-h-11 items-center justify-center rounded-[9px] border border-[var(--bd-default)] px-3 text-xs font-medium text-[var(--t-secondary)] no-underline"
          >
            安排跟进
          </Link>
        </div>
      ) : (
        <p className="mt-3 text-xs text-[var(--t-muted)]">当前账号仅可查看</p>
      )}
    </article>
  );
}
