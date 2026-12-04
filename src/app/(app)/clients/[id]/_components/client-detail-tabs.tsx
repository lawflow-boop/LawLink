import Link from "next/link";
import {
  CalendarClock,
  ChevronRight,
  FolderOpen,
  Target,
} from "lucide-react";
import {
  formatCrmDateTime,
  SALES_LEAD_STAGE_LABELS,
} from "@/lib/crm/display";
import type { ClientCrmSummary } from "@/server/crm/client-summary";
import { cn } from "@/lib/utils";

export type ClientDetailTab = "archive" | "sales";

const FOLLOW_UP_TYPE_LABELS: Record<string, string> = {
  CALL: "电话",
  WECHAT: "微信",
  MEETING: "会面",
  OFFICE_VISIT: "到所",
  MATERIAL: "材料",
  OTHER: "其他",
};

export function ClientDetailTabs({
  clientId,
  showCrm,
  activeTab,
}: {
  clientId: string;
  showCrm: boolean;
  activeTab: ClientDetailTab;
}) {
  const tabs = [
    {
      key: "archive" as const,
      label: "客户档案",
      href: `/clients/${clientId}`,
      icon: FolderOpen,
    },
    ...(showCrm
      ? [
          {
            key: "sales" as const,
            label: "销售机会与跟进",
            href: `/clients/${clientId}?tab=sales`,
            icon: Target,
          },
        ]
      : []),
  ];

  return (
    <nav
      aria-label="客户详情视图"
      className="mb-4 overflow-x-auto rounded-[12px] border border-[var(--bd-default)] bg-card p-1"
    >
      <div className="flex min-w-max gap-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <Link
              key={tab.key}
              href={tab.href}
              scroll={false}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-[550] no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)]",
                active
                  ? "bg-[var(--teal-soft)] text-[var(--teal-deep)]"
                  : "text-[var(--t-muted)] hover:bg-[var(--bg-hover)] hover:text-foreground",
              )}
            >
              <Icon aria-hidden="true" size={16} strokeWidth={1.8} />
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function ClientCrmSummaryPanel({
  clientName,
  summary,
}: {
  clientName: string;
  summary: ClientCrmSummary | null;
}) {
  return (
    <section
      aria-labelledby="client-crm-summary-title"
      className="card overflow-hidden"
    >
      <div className="panel-head">
        <div className="panel-title" id="client-crm-summary-title">
          <Target className="ic" strokeWidth={1.8} />
          销售机会与跟进
        </div>
        <Link
          href="/crm/leads"
          className="flex min-h-11 items-center gap-1 text-[12px] font-[550] text-[var(--teal-deep)] no-underline"
        >
          销售机会列表
          <ChevronRight aria-hidden="true" size={14} />
        </Link>
      </div>

      {!summary ? (
        <div className="empty mo-empty-compact">
          <div className="mo-empty-title">暂无可见的进行中销售机会</div>
          <div className="mo-empty-desc">
            可能尚未创建机会，或当前账号无权查看其他销售负责人的机会。
          </div>
          <Link
            href={`/crm/leads?search=${encodeURIComponent(clientName)}`}
            className="btn btn-secondary btn-sm mt-3 min-h-11"
          >
            查看销售机会
          </Link>
        </div>
      ) : (
        <div className="panel-body space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold text-foreground">
                {summary.title}
              </h3>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="badge b-white">
                  {SALES_LEAD_STAGE_LABELS[summary.stage] ?? summary.stage}
                </span>
                {summary.intentLevel ? (
                  <span className="badge b-teal">
                    {summary.intentLevel} 级意向
                  </span>
                ) : null}
                {summary.poolStatus === "WARNING" ? (
                  <span className="badge b-amber">即将回收</span>
                ) : null}
              </div>
            </div>
            <Link
              href={`/crm/leads/${summary.id}`}
              className="btn btn-primary btn-sm min-h-11"
            >
              打开销售机会
            </Link>
          </div>

          <div className="grid gap-3 rounded-[10px] bg-[var(--bg-sunken)] p-3 text-[12px] sm:grid-cols-3">
            <div>
              <div className="text-[var(--t-faint)]">负责人</div>
              <div className="mt-1 font-[550] text-foreground">
                {summary.ownerName ?? "未分配"}
              </div>
            </div>
            <div>
              <div className="text-[var(--t-faint)]">下次跟进</div>
              <div className="mt-1 font-[550] text-foreground">
                {formatCrmDateTime(summary.nextFollowUpAt)}
              </div>
            </div>
            <div>
              <div className="text-[var(--t-faint)]">最近有效跟进</div>
              <div className="mt-1 font-[550] text-foreground">
                {formatCrmDateTime(summary.lastEffectiveFollowUpAt)}
              </div>
            </div>
          </div>

          <div>
            <h4 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
              <CalendarClock aria-hidden="true" size={15} />
              待办跟进
            </h4>
            {summary.followUps.length === 0 ? (
              <p className="text-[12px] text-[var(--t-muted)]">
                当前没有待办跟进。
              </p>
            ) : (
              <div className="divide-y divide-[var(--bd-hair)] rounded-[10px] border border-[var(--bd-hair)]">
                {summary.followUps.map((followUp) => (
                  <div
                    key={followUp.id}
                    className="flex min-h-11 items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-[550] text-foreground">
                        {followUp.title}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--t-muted)]">
                        {FOLLOW_UP_TYPE_LABELS[followUp.type] ?? followUp.type}
                      </div>
                    </div>
                    <time className="shrink-0 text-[11.5px] text-[var(--t-secondary)]">
                      {formatCrmDateTime(followUp.dueAt)}
                    </time>
                  </div>
                ))}
              </div>
            )}
          </div>

          {summary.latestActivity ? (
            <div className="rounded-[10px] border border-[var(--bd-hair)] p-3">
              <div className="text-[11px] text-[var(--t-faint)]">
                最近沟通 · {formatCrmDateTime(summary.latestActivity.occurredAt)}
              </div>
              <p className="mt-1 text-[12.5px] leading-5 text-[var(--t-secondary)]">
                {summary.latestActivity.summary}
              </p>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
