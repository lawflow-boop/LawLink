import Link from "next/link";
import {
  CalendarCheck2,
  CalendarClock,
  ChevronRight,
  PhoneCall,
  TriangleAlert,
} from "lucide-react";
import {
  dueDateLabel,
  formatCrmDateTime,
  shanghaiDayBounds,
} from "@/lib/crm/display";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { SyncStatus } from "./_components/sync-status";

export default async function CrmTodayPage() {
  const { session } = await requireCrmSession("crm.read");
  const { start: dayStart, end: dayEnd } = shanghaiDayBounds();
  const [
    calls,
    todayCallCount,
    overdue,
    visits,
    visitCount,
    warnings,
  ] = await Promise.all([
    prisma.clientFollowUp.findMany({
      where: {
        assigneeId: session.user.id,
        status: "PENDING",
        type: "CALL",
        dueAt: { gte: dayStart, lte: dayEnd },
      },
      orderBy: [{ priority: "desc" }, { dueAt: "asc" }],
      take: 6,
      include: {
        salesLead: {
          select: { id: true, title: true, client: { select: { name: true } } },
        },
      },
    }),
    prisma.clientFollowUp.count({
      where: {
        assigneeId: session.user.id,
        status: "PENDING",
        type: "CALL",
        dueAt: { gte: dayStart, lte: dayEnd },
      },
    }),
    prisma.clientFollowUp.count({
      where: {
        assigneeId: session.user.id,
        status: "PENDING",
        dueAt: { lt: dayStart },
      },
    }),
    prisma.clientActivity.findMany({
      where: {
        salesLead: { ownerId: session.user.id, closedAt: null },
        outcome: "VISIT_BOOKED",
        visitAt: { gte: dayStart, lte: dayEnd },
      },
      orderBy: { visitAt: "asc" },
      take: 6,
      include: {
        salesLead: {
          select: { id: true, client: { select: { name: true } } },
        },
      },
    }),
    prisma.clientActivity.count({
      where: {
        salesLead: { ownerId: session.user.id, closedAt: null },
        outcome: "VISIT_BOOKED",
        visitAt: { gte: dayStart, lte: dayEnd },
      },
    }),
    prisma.salesLead.findMany({
      where: {
        ownerId: session.user.id,
        closedAt: null,
        poolStatus: "WARNING",
      },
      orderBy: { nextFollowUpAt: "asc" },
      take: 6,
      select: {
        id: true,
        nextFollowUpAt: true,
        client: { select: { name: true } },
      },
    }),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <p className="text-xs font-medium text-[var(--teal)]">客户经营</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">
          今日行动
        </h1>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          先处理逾期和即将进入公海的销售机会，再安排今天的新机会。
        </p>
      </header>

      <div className="grid grid-cols-3 gap-2">
        <Link
          href="/crm/follow-ups"
          className="rounded-[12px] border border-[var(--bd-default)] bg-card p-3 no-underline"
        >
          <CalendarClock
            aria-hidden="true"
            className="text-[var(--teal)]"
            size={18}
          />
          <div className="mt-3 text-xl font-semibold text-foreground">
            {todayCallCount}
          </div>
          <div className="text-[11px] text-[var(--t-muted)]">今日跟进</div>
        </Link>
        <Link
          href="/crm/follow-ups#overdue"
          className="rounded-[12px] border border-[var(--bd-default)] bg-card p-3 no-underline"
        >
          <TriangleAlert
            aria-hidden="true"
            className={overdue ? "text-[var(--red)]" : "text-[var(--t-faint)]"}
            size={18}
          />
          <div className="mt-3 text-xl font-semibold text-foreground">
            {overdue}
          </div>
          <div className="text-[11px] text-[var(--t-muted)]">已逾期</div>
        </Link>
        <Link
          href="/crm/leads?stage=VISIT_BOOKED"
          className="rounded-[12px] border border-[var(--bd-default)] bg-card p-3 no-underline"
        >
          <CalendarCheck2
            aria-hidden="true"
            className="text-[var(--blue)]"
            size={18}
          />
          <div className="mt-3 text-xl font-semibold text-foreground">
            {visitCount}
          </div>
          <div className="text-[11px] text-[var(--t-muted)]">今日到所</div>
        </Link>
      </div>

      <SyncStatus />

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card">
        <div className="flex items-center justify-between border-b border-[var(--bd-hair)] px-4 py-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <PhoneCall aria-hidden="true" size={16} />
            今日通话
          </h2>
          <Link
            href="/crm/follow-ups"
            className="flex min-h-11 items-center text-xs text-[var(--teal)] no-underline"
          >
            全部
            <ChevronRight aria-hidden="true" size={14} />
          </Link>
        </div>
        {calls.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-[var(--t-muted)]">
            今天没有待办通话，可主动查看客户或公海。
          </p>
        ) : (
          <div className="divide-y divide-[var(--bd-hair)]">
            {calls.map((item) => (
              <Link
                key={item.id}
                href={`/crm/leads/${item.salesLead.id}`}
                className="flex min-h-14 items-center gap-3 px-4 py-2 no-underline"
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-[var(--teal-soft)] text-xs font-semibold text-[var(--teal)]">
                  {item.salesLead.client.name.slice(0, 1)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">
                    {item.salesLead.client.name} · {item.title}
                  </span>
                  <span className="block truncate text-xs text-[var(--t-muted)]">
                    {item.salesLead.title}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-[var(--t-secondary)]">
                  {formatCrmDateTime(item.dueAt, { year: undefined })}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {visits.length > 0 ? (
        <section className="rounded-[14px] border border-[var(--bd-default)] bg-card">
          <div className="flex items-center justify-between border-b border-[var(--bd-hair)] px-4 py-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CalendarCheck2 aria-hidden="true" size={16} />
              今日到所
            </h2>
            <Link
              href="/crm/leads?stage=VISIT_BOOKED"
              className="flex min-h-11 items-center text-xs text-[var(--teal)] no-underline"
            >
              全部
              <ChevronRight aria-hidden="true" size={14} />
            </Link>
          </div>
          <div className="divide-y divide-[var(--bd-hair)]">
            {visits.map((visit) => (
              <Link
                key={visit.id}
                href={`/crm/leads/${visit.salesLead.id}`}
                className="flex min-h-14 items-center gap-3 px-4 py-2 no-underline"
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-[var(--blue-bg)] text-xs font-semibold text-[var(--blue)]">
                  {visit.salesLead.client.name.slice(0, 1)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {visit.salesLead.client.name}
                </span>
                <span className="shrink-0 text-xs text-[var(--t-secondary)]">
                  {formatCrmDateTime(visit.visitAt, { year: undefined })}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">预警销售机会</h2>
          <Link
            href="/crm/leads?scope=mine"
            className="flex min-h-11 items-center text-xs text-[var(--teal)] no-underline"
          >
            查看机会
            <ChevronRight aria-hidden="true" size={14} />
          </Link>
        </div>
        {warnings.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--t-muted)]">
            暂无即将回收的销售机会。
          </p>
        ) : (
          <div className="mt-2 space-y-2">
            {warnings.map((item) => (
              <Link
                key={item.id}
                href={`/crm/leads/${item.id}`}
                className="flex min-h-12 items-center justify-between gap-3 rounded-[9px] bg-[var(--amber-bg)] px-3 no-underline"
              >
                <span className="truncate text-sm text-foreground">
                  {item.client.name}
                </span>
                <span className="shrink-0 text-xs text-[var(--amber)]">
                  {dueDateLabel(item.nextFollowUpAt)}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
