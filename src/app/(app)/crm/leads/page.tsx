import Link from "next/link";
import { Search, SlidersHorizontal, UserPlus } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { canWriteSalesLead } from "@/lib/crm/access";
import {
  SALES_LEAD_STAGE_LABELS,
} from "@/lib/crm/display";
import { requireCrmSession } from "@/lib/crm/session";
import { crmScopeFor } from "@/lib/roles/catalog";
import { listSalesLeads } from "@/server/crm/leads";
import { salesLeadStageSchema } from "@/server/crm/schemas";
import { LeadCard } from "../_components/lead-card";

type Props = {
  searchParams: Promise<{
    scope?: "mine" | "all";
    stage?: string;
    intent?: "A" | "B" | "C";
    overdue?: string;
    search?: string;
  }>;
};

export default async function CrmLeadsPage({ searchParams }: Props) {
  const params = await searchParams;
  const { session } = await requireCrmSession("crm.read");
  const parsedStage = salesLeadStageSchema.safeParse(params.stage);
  const data = await listSalesLeads({
    scope: params.scope === "all" ? "all" : "mine",
    stage: parsedStage.success ? parsedStage.data : undefined,
    intentLevel: params.intent,
    search: params.search?.trim() || undefined,
    pageSize: 100,
  });
  const overdueOnly = params.overdue === "1";
  const now = Date.now();
  const items = overdueOnly
    ? data.items.filter(
        (item) =>
          item.nextFollowUpAt && item.nextFollowUpAt.getTime() < now,
      )
    : data.items;
  const writeScope = crmScopeFor(session.user, "crm.write");

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[var(--teal)]">客户经营</p>
          <h1 className="mt-1 text-2xl font-semibold text-foreground">销售机会</h1>
          <p className="mt-1 text-sm text-[var(--t-muted)]">
            共 {overdueOnly ? items.length : data.total} 个销售机会
          </p>
        </div>
        {writeScope ? (
          <Link
            href="/crm/customers/new"
            className={buttonVariants({
              variant: "default",
              size: "lg",
              className:
                "min-h-11 w-full shrink-0 px-4 no-underline sm:w-auto",
            })}
          >
            <UserPlus aria-hidden="true" size={16} />
            新增客户
          </Link>
        ) : null}
      </header>

      <form className="space-y-3 rounded-[14px] border border-[var(--bd-default)] bg-card p-3">
        <label className="flex min-h-11 items-center gap-2 rounded-[9px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-3">
          <Search
            aria-hidden="true"
            className="text-[var(--t-faint)]"
            size={16}
          />
          <input
            name="search"
            defaultValue={params.search}
            placeholder="客户名称、事项或手机号"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-[var(--t-muted)]">
            范围
            <select
              name="scope"
              defaultValue={params.scope ?? "mine"}
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-2 text-sm text-foreground"
            >
              <option value="mine">我的机会</option>
              <option value="all">全部可见机会</option>
            </select>
          </label>
          <label className="text-xs text-[var(--t-muted)]">
            阶段
            <select
              name="stage"
              defaultValue={params.stage ?? ""}
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-2 text-sm text-foreground"
            >
              <option value="">全部阶段</option>
              {Object.entries(SALES_LEAD_STAGE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-[var(--t-muted)]">
            意向
            <select
              name="intent"
              defaultValue={params.intent ?? ""}
              className="mt-1 min-h-11 w-full rounded-[9px] border border-[var(--bd-default)] bg-card px-2 text-sm text-foreground"
            >
              <option value="">全部意向</option>
              <option value="A">A 级</option>
              <option value="B">B 级</option>
              <option value="C">C 级</option>
            </select>
          </label>
          <label className="flex min-h-11 items-end gap-2 pb-2 text-xs text-[var(--t-secondary)]">
            <input
              type="checkbox"
              name="overdue"
              value="1"
              defaultChecked={overdueOnly}
              className="size-4"
            />
            只看已逾期
          </label>
        </div>
        <button
          type="submit"
          className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[9px] bg-[var(--navy)] text-sm font-medium text-white"
        >
          <SlidersHorizontal aria-hidden="true" size={15} />
          筛选销售机会
        </button>
      </form>

      {items.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-[var(--bd-default)] bg-card px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">没有符合条件的销售机会</p>
          <p className="mt-1 text-xs text-[var(--t-muted)]">
            可放宽筛选条件，或从企业档案和客户资料创建销售机会。
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {items.map((lead) => (
            <LeadCard
              key={lead.id}
              canWrite={
                Boolean(writeScope) &&
                canWriteSalesLead(
                  {
                    id: session.user.id,
                    role: session.user.role,
                    rolePermissions: session.user.rolePermissions,
                    managerAuthorized: session.user.managerAuthorized,
                  },
                  lead,
                )
              }
              lead={{
                id: lead.id,
                title: lead.title,
                clientName: lead.client.name,
                contactName: lead.contactName,
                phone:
                  lead.contactPhone?.trim() || lead.client.phone,
                stage: lead.stage,
                intentLevel: lead.intentLevel,
                nextFollowUpAt: lead.nextFollowUpAt?.toISOString() ?? null,
                lastEffectiveFollowUpAt:
                  lead.lastEffectiveFollowUpAt?.toISOString() ?? null,
                poolStatus: lead.poolStatus,
                sourceName: lead.source?.name ?? null,
              }}
            />
          ))}
        </div>
      )}

      <Link
        href="/crm/pool"
        className="flex min-h-12 items-center justify-center rounded-[10px] border border-[var(--bd-default)] bg-card text-sm font-medium text-[var(--teal)] no-underline"
      >
        查看公海机会
      </Link>
    </div>
  );
}
