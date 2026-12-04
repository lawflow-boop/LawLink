import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft,
  Clock3,
  Phone,
  UserRound,
} from "lucide-react";
import {
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import {
  ACTIVITY_OUTCOME_LABELS,
  canReadFullLeadRecord,
  FOLLOW_UP_TYPE_LABELS,
  formatCrmDateTime,
  SALES_LEAD_STAGE_LABELS,
} from "@/lib/crm/display";
import { requireCrmSession } from "@/lib/crm/session";
import { normalizeDialablePhone } from "@/lib/enterprise/normalize";
import { prisma } from "@/lib/prisma";
import { crmScopeFor } from "@/lib/roles/catalog";
import { CallOutcomeSheet } from "../../_components/call-outcome-sheet";
import { FollowUpComposer } from "../../_components/follow-up-composer";
import { HandoffLeadButton } from "../../_components/handoff-lead-button";

export default async function CrmLeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { session, scope } = await requireCrmSession("crm.read");
  const lead = await prisma.salesLead.findFirst({
    where: {
      AND: [
        { id },
        salesLeadVisibilityFilter(
          session.user.id,
          session.user.role,
          session.user.rolePermissions,
          session.user.managerAuthorized,
        ),
      ],
    },
    include: {
      client: {
        select: {
          name: true,
          phone: true,
        },
      },
      owner: { select: { id: true, name: true } },
      source: true,
      intake: { select: { id: true } },
      activities: {
        orderBy: { occurredAt: "desc" },
        take: 30,
        include: { createdBy: { select: { name: true } } },
      },
      followUps: {
        orderBy: [{ status: "asc" }, { dueAt: "asc" }],
        take: 30,
        include: { assignee: { select: { name: true } } },
      },
    },
  });
  if (!lead) notFound();
  if (!canReadFullLeadRecord(scope, lead)) redirect("/crm/pool");

  const canWrite = canWriteSalesLead(
    {
      id: session.user.id,
      role: session.user.role,
      rolePermissions: session.user.rolePermissions,
      managerAuthorized: session.user.managerAuthorized,
    },
    lead,
  );
  const writeScope = crmScopeFor(session.user, "crm.write");
  const canViewContact =
    lead.poolStatus !== "POOL" &&
    lead.ownerId !== null &&
    (lead.ownerId === session.user.id || writeScope === "ALL");
  const contactName = canViewContact ? lead.contactName : null;
  const contactPhone = canViewContact
    ? lead.contactPhone?.trim() || lead.client.phone
    : null;
  const dialPhone = normalizeDialablePhone(contactPhone);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link
        href="/crm/leads"
        className="inline-flex min-h-11 items-center gap-1 text-sm text-[var(--teal)] no-underline"
      >
        <ArrowLeft aria-hidden="true" size={16} />
        返回客户
      </Link>

      <section className="rounded-[16px] border border-[var(--bd-default)] bg-card p-4">
        <div className="flex items-start gap-3">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-[13px] bg-[var(--navy)] text-base font-semibold text-white">
            {lead.client.name.slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold text-foreground">
              {lead.client.name}
            </h1>
            <p className="mt-1 text-sm text-[var(--t-secondary)]">
              {lead.title}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
              <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-1 text-[var(--t-secondary)]">
                {SALES_LEAD_STAGE_LABELS[lead.stage] ?? lead.stage}
              </span>
              {lead.intentLevel ? (
                <span className="rounded-full bg-[var(--teal-soft)] px-2 py-1 font-semibold text-[var(--teal)]">
                  {lead.intentLevel} 级意向
                </span>
              ) : null}
              {lead.source ? (
                <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-1 text-[var(--t-secondary)]">
                  {lead.source.name}
                </span>
              ) : null}
            </div>
            {contactName || contactPhone ? (
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--t-secondary)]">
                <UserRound aria-hidden="true" size={14} />
                {contactName ? (
                  <span>{contactName}</span>
                ) : (
                  <span>本次联系人</span>
                )}
                {contactPhone ? (
                  <span className="font-mono text-[var(--t-muted)]">
                    {contactPhone}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-[10px] bg-[var(--bg-sunken)] p-3">
            <div className="flex items-center gap-1 text-[var(--t-faint)]">
              <UserRound aria-hidden="true" size={13} />
              负责人
            </div>
            <div className="mt-1 text-[var(--t-secondary)]">
              {lead.owner?.name ?? "公海未领取"}
            </div>
          </div>
          <div className="rounded-[10px] bg-[var(--bg-sunken)] p-3">
            <div className="flex items-center gap-1 text-[var(--t-faint)]">
              <Clock3 aria-hidden="true" size={13} />
              下次跟进
            </div>
            <div className="mt-1 text-[var(--t-secondary)]">
              {formatCrmDateTime(lead.nextFollowUpAt)}
            </div>
          </div>
        </div>

        {canWrite ? (
          <div className="mt-4 grid grid-cols-2 gap-2">
            {dialPhone ? (
              <a
                href={`tel:${dialPhone}`}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--teal)] text-sm font-medium text-white no-underline"
              >
                <Phone aria-hidden="true" size={15} />
                打电话
              </a>
            ) : (
              <span className="flex min-h-11 items-center justify-center rounded-[9px] bg-[var(--bg-sunken)] text-sm font-medium text-[var(--t-muted)]">
                未留电话
              </span>
            )}
            <CallOutcomeSheet
              salesLeadId={lead.id}
              clientName={lead.client.name}
            />
          </div>
        ) : null}
        {canWrite &&
        !lead.closedAt &&
        !lead.intake &&
        !["LOST", "CONVERTED"].includes(lead.stage) ? (
          <HandoffLeadButton
            salesLeadId={lead.id}
            clientId={lead.clientId}
            alreadyHandedOff={lead.stage === "HANDED_TO_LAWYER"}
          />
        ) : null}
      </section>

      <section
        id="follow-ups"
        className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4"
      >
        <h2 className="text-sm font-semibold text-foreground">跟进任务</h2>
        {canWrite ? (
          <div className="mt-3">
            <FollowUpComposer salesLeadId={lead.id} />
          </div>
        ) : null}
        <div className="mt-3 space-y-2">
          {lead.followUps.length === 0 ? (
            <p className="text-sm text-[var(--t-muted)]">暂无跟进任务</p>
          ) : (
            lead.followUps.map((item) => (
              <div
                key={item.id}
                className="rounded-[10px] border border-[var(--bd-hair)] p-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {item.title}
                    </p>
                    <p className="mt-1 text-xs text-[var(--t-muted)]">
                      {FOLLOW_UP_TYPE_LABELS[item.type] ?? item.type} ·{" "}
                      {item.assignee.name} · {formatCrmDateTime(item.dueAt)}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2 py-1 text-[11px] ${
                      item.status === "PENDING"
                        ? "bg-[var(--amber-bg)] text-[var(--amber)]"
                        : "bg-[var(--green-bg)] text-[var(--green)]"
                    }`}
                  >
                    {item.status === "PENDING"
                      ? "待办"
                      : item.status === "DONE"
                        ? "已完成"
                        : "已取消"}
                  </span>
                </div>
                {item.result ? (
                  <p className="mt-2 text-xs leading-5 text-[var(--t-secondary)]">
                    结果：{item.result}
                  </p>
                ) : null}
              </div>
            ))
          )}
        </div>
      </section>

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">沟通时间线</h2>
        <div className="mt-3 space-y-4">
          {lead.activities.length === 0 ? (
            <p className="text-sm text-[var(--t-muted)]">还没有沟通记录</p>
          ) : (
            lead.activities.map((activity) => (
              <article
                key={activity.id}
                className="relative border-l border-[var(--bd-default)] pl-4"
              >
                <span className="absolute -left-1 top-1.5 size-2 rounded-full bg-[var(--teal)]" />
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span className="font-medium text-foreground">
                    {ACTIVITY_OUTCOME_LABELS[activity.outcome] ??
                      activity.outcome}
                  </span>
                  <span className="text-[var(--t-muted)]">
                    {formatCrmDateTime(activity.occurredAt)}
                  </span>
                  <span className="text-[var(--t-faint)]">
                    {activity.createdBy.name}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-[var(--t-secondary)]">
                  {activity.summary || "未填写摘要"}
                </p>
                {activity.nextAction ? (
                  <p className="mt-1 text-xs text-[var(--t-muted)]">
                    下一步：{activity.nextAction}
                  </p>
                ) : null}
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
