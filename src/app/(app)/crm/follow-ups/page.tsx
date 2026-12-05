import Link from "next/link";
import { CalendarClock, ChevronRight, CheckCircle2 } from "lucide-react";
import { canWriteSalesLead } from "@/lib/crm/access";
import {
  dueDateLabel,
  FOLLOW_UP_TYPE_LABELS,
  shanghaiDayBounds,
} from "@/lib/crm/display";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { FollowUpCompletion } from "../_components/follow-up-completion";

export default async function CrmFollowUpsPage() {
  const { session } = await requireCrmSession("crm.read");
  const followUps = await prisma.clientFollowUp.findMany({
    where: {
      assigneeId: session.user.id,
      status: "PENDING",
    },
    orderBy: [{ dueAt: "asc" }, { priority: "desc" }],
    take: 120,
    include: {
      salesLead: {
        select: {
          id: true,
          title: true,
          ownerId: true,
          client: { select: { name: true, phone: true } },
        },
      },
    },
  });
  const { start: dayStart, end: dayEnd } = shanghaiDayBounds();
  const overdue = followUps.filter((item) => item.dueAt < dayStart);
  const today = followUps.filter(
    (item) => item.dueAt >= dayStart && item.dueAt <= dayEnd,
  );
  const upcoming = followUps.filter((item) => item.dueAt > dayEnd);
  const groups = [
    { id: "overdue", title: "已逾期", items: overdue, tone: "red" },
    { id: "today", title: "今天", items: today, tone: "amber" },
    { id: "upcoming", title: "接下来", items: upcoming, tone: "teal" },
  ] as const;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <p className="flex items-center gap-1.5 text-xs font-medium text-[var(--teal)]">
          <CalendarClock aria-hidden="true" size={14} />
          跟进
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-foreground">
          我的跟进
        </h1>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          共 {followUps.length} 项待办，逾期 {overdue.length} 项。
        </p>
      </header>

      {followUps.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-[var(--bd-default)] bg-card px-4 py-12 text-center">
          <CheckCircle2
            aria-hidden="true"
            className="mx-auto text-[var(--green)]"
            size={30}
          />
          <p className="mt-3 text-sm font-medium text-foreground">
            目前没有待办跟进
          </p>
        </div>
      ) : (
        groups.map((group) =>
          group.items.length === 0 ? null : (
            <section
              key={group.id}
              id={group.id}
              className="rounded-[14px] border border-[var(--bd-default)] bg-card"
            >
              <div className="flex items-center justify-between border-b border-[var(--bd-hair)] px-4 py-3">
                <h2 className="text-sm font-semibold text-foreground">
                  {group.title}
                </h2>
                <span
                  className={`rounded-full px-2 py-1 text-[11px] ${
                    group.tone === "red"
                      ? "bg-[var(--red-bg)] text-[var(--red)]"
                      : group.tone === "amber"
                        ? "bg-[var(--amber-bg)] text-[var(--amber)]"
                        : "bg-[var(--teal-soft)] text-[var(--teal)]"
                  }`}
                >
                  {group.items.length}
                </span>
              </div>
              <div className="divide-y divide-[var(--bd-hair)]">
                {group.items.map((item) => {
                  const canComplete = canWriteSalesLead(
                    {
                      id: session.user.id,
                      role: session.user.role,
                      rolePermissions: session.user.rolePermissions,
                      managerAuthorized: session.user.managerAuthorized,
                    },
                    item.salesLead,
                  );
                  return (
                    <article key={item.id} className="p-4">
                      <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <Link
                            href={`/crm/leads/${item.salesLead.id}`}
                            className="flex min-h-11 items-center gap-1 font-medium text-foreground no-underline"
                          >
                            <span className="truncate">
                              {item.salesLead.client.name}
                            </span>
                            <ChevronRight
                              aria-hidden="true"
                              className="shrink-0 text-[var(--t-faint)]"
                              size={15}
                            />
                          </Link>
                          <p className="text-sm text-[var(--t-secondary)]">
                            {item.title}
                          </p>
                          <p className="mt-1 text-xs text-[var(--t-muted)]">
                            {FOLLOW_UP_TYPE_LABELS[item.type] ?? item.type} ·{" "}
                            {dueDateLabel(item.dueAt)}
                            {item.priority === 2 ? " · 紧急" : ""}
                          </p>
                        </div>
                        {canComplete ? null : (
                          <span className="text-xs text-[var(--t-faint)]">
                            仅查看
                          </span>
                        )}
                      </div>
                      {canComplete ? (
                        <div className="mt-2">
                          <FollowUpCompletion followUpId={item.id} />
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            </section>
          ),
        )
      )}
    </div>
  );
}
