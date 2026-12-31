import { TailQueue } from "@/components/matters/tail-queue";
import { getTailQueue } from "@/server/archive/closure-actions";
import { scopeFor, hasCustomPermission } from "@/lib/roles/catalog";
import {getWorkBoard} from "@/server/reminders/work-actions";
import {WorkResponsibilityPanel} from "@/components/matters/work-responsibility-panel";
import { listScheduleItems } from "@/server/schedule/actions";
import { shMonthStart } from "@/server/finance/facts";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { matterAssociationFilter } from "@/lib/permissions";
import { ScheduleView } from "./_components/schedule-view";

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ onlyMine?: string; offset?: string; view?: string }> }) {
  const params = await searchParams;
  const onlyMine = params.onlyMine === "1";
  const view = params.view === "calendar" || params.view === "list" ? params.view : "week";
  const n = Number(params.offset);
  const offset = view !== "list" && Number.isInteger(n) && Math.abs(n) <= 10000 ? n : 0;
  const session = await getSession();
  if (!session?.user) return null;

  // 保留近期侧栏数据，翻到窗口之外时仅补查目标月及相邻日。
  const from = shMonthStart(new Date(), -3);
  const to = new Date(shMonthStart(new Date(), 4).getTime() - 1);

  const anchor = view === "week" ? new Date(Date.now() + offset * 7 * 86400000) : shMonthStart(new Date(), offset);
  const start = new Date(shMonthStart(anchor).getTime() - 7 * 86400000);
  const end = new Date(shMonthStart(anchor, 1).getTime() + 7 * 86400000);
  // 只有交接权的行政岗没有财务入口，仍可在责任面板处理收尾交接。
  const transferOnly = scopeFor(session.user,"matters.transfer") === "ALL" && !hasCustomPermission(session.user,"finance.read");
  const [board, tail, items, extra, matters] = await Promise.all([
    getWorkBoard(), transferOnly ? getTailQueue() : null,
    listScheduleItems({ from, to, onlyMine }),
    start < from || end > to ? listScheduleItems({ from: start, to: end, onlyMine }) : [],
    prisma.matter.findMany({
      where: {
        deletedAt: null,
        ...matterAssociationFilter(session.user.id)
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: { id: true, internalCode: true, title: true }
    })
  ]);

  const all = Array.from(new Map([...items, ...extra].map(item => [item.id, item])).values());
  // 仅关联当前账号在责任面板可见的记录，不向订阅日历写入责任信息。
  const work = new Map(board?.items.filter(w => w.state === "OPEN").map(w => {
    const prefix = { Task:"t", Deadline:"d", Hearing:"h", Urgent:"u" }[w.kind];
    return [prefix + "-" + w.targetId, { id:w.id, name:w.name, active:w.active, proposed:w.proposedName, accepted:!!w.acceptedAt }] as const;
  }));
  const schedule = all.map(item => ({ ...item, work:work.get(item.id) }));
  return <div className="space-y-4"><ScheduleView key={String(onlyMine)} from={from} to={to} view={view} offset={offset} onlyMine={onlyMine} items={schedule} matters={matters} /><TailQueue data={tail}/><WorkResponsibilityPanel data={board}/></div>;
}
