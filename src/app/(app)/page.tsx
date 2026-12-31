/** 律所工作台：个人事项、审批、来件和日程在各自权限范围内展示。 */
import { getMatterTabCounts } from "@/server/matters/actions";
import { countMyPendingSms } from "@/server/sms/actions";
import { Folder, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { Gavel, SquareCheck, Timer, TriangleAlert, Calendar as CalendarIcon, Landmark, Clock3, ChartColumn } from "lucide-react";
import { getSession } from "@/lib/auth/session";
import { isSystemAdmin } from "@/lib/auth/system-role";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { isEmailConfigured } from "@/lib/notifications/email";
import { lunarDateLabel } from "@/lib/ui/lunar";
import { ConflictSearchButton } from "@/components/dashboard/conflict-search-button";
import { RevenueChart } from "@/components/dashboard/revenue-chart";
import { CategoryChart } from "@/components/dashboard/category-chart";
import { ClientSourceCard } from "@/components/dashboard/client-source-card";
import { ManagementWatch } from "@/components/dashboard/desk-list";
import { WorkQueueCard } from "@/components/dashboard/work-queue-card";
import { loadAlerts } from "@/components/dashboard/alerts-list";
import { matterHref } from "@/lib/matters/route";
import {
  getDashboardRevenueTrend,
  getDashboardCategoryDistribution,
  getDashboardSchedule,
  getDashboardHeroData,
  getDashboardWorkQueue,
  getDashboardOverdueReceivables,
  getDashboardClientSources
} from "@/server/dashboard/actions";

const money = (n: number) => (Math.abs(n) >= 1_000_000 ? `¥${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M` : Math.abs(n) >= 10_000 ? `¥${Math.round(n / 1000)}K` : `¥${Math.round(n).toLocaleString("zh-CN")}`);

export default async function DashboardPage() {
  const session = await getSession();
  const canFinance = Boolean(session?.user && hasCustomPermission(session.user, "finance.read"));
  const canPrecheck = !!session?.user && hasCustomPermission(session.user, "intakes.create");
  const canInbox = Boolean(session?.user && hasCustomPermission(session.user, "matters.write"));
  const [counts, mine, inbox, revenueTrend, categoryDistribution, scheduleItems, hero, alerts, queue, overdue, sources] = await Promise.all([
    getMatterTabCounts().catch(() => null),
    getMatterTabCounts({scope: "mine"}).catch(() => null),
    canInbox ? countMyPendingSms().catch(() => null) : null,
    getDashboardRevenueTrend(),
    getDashboardCategoryDistribution(),
    getDashboardSchedule(),
    getDashboardHeroData(),
    loadAlerts(session?.user.id ?? null, session?.user.role ?? null, session?.user.managerAuthorized === true, session?.user.rolePermissions),
    getDashboardWorkQueue(),
    getDashboardOverdueReceivables().catch(() => null),
    getDashboardClientSources().catch(() => [])
  ]);

  const now = new Date();
  const name = session?.user?.name ?? "";
  const ymd = now.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Shanghai" }).replace(/\//g, " / ");
  const weekday = now.toLocaleDateString("zh-CN", { weekday: "short", timeZone: "Asia/Shanghai" });
  const lunar = lunarDateLabel(now);

  const focus = scheduleItems.find((s) => s.type === "deadline") ?? scheduleItems[0] ?? null;
  const focusHref = focus?.matterId ? matterHref({ id: focus.matterId, internalCode: focus.matterCode }) : "/schedule";
  const urgentApprovals = queue.waitingTwoDays;
  const todoCount = queue.desk.mine.filter(r=>r.today || r.overdue).length;
  const overdueCount = queue.desk.mine.filter(r=>r.overdue).length;
  const toAccept = queue.desk.mine.filter(r=>r.invitation).length;

  // 只列最近 3 条：与右侧「待我处理」卡高度对齐，更多进完整日历（2026-09-19 用户确认）
  const SCHEDULE_PREVIEW = 3;
  const groups = scheduleItems.slice(0, SCHEDULE_PREVIEW).reduce<Record<string, typeof scheduleItems>>((acc, it) => {
    (acc[`${it.date}|${it.weekday}`] ??= []).push(it);
    return acc;
  }, {});

  return (
    <div className="mo-dash">
      {/* 提醒外发通道缺口（第六轮体检 P1-4）：仅管理身份可见——只有他们能改配置；
          律师看到了也无力处置，徒增噪音 */}
      {session?.user && isSystemAdmin(session.user) && !isEmailConfigured() ? (
        <div className="card" style={{ borderColor: "var(--amber-line)", background: "var(--amber-bg)", display: "flex", alignItems: "center", gap: 10, padding: "10px 14px" }}>
          <TriangleAlert className="shrink-0" width={16} height={16} strokeWidth={1.8} style={{ color: "var(--amber)" }} />
          <span className="t-sm" style={{ flex: 1 }}>
            提醒外发通道未配置：期限、开庭与保全提醒目前仅站内可见，律师不登录收不到。请在服务器 <span className="font-mono">.env</span> 配置 SMTP（<span className="font-mono">SMTP_HOST</span> / <span className="font-mono">MAIL_FROM</span>）后重启。
          </span>
          <Link href="/admin/reminders" className="btn btn-ghost btn-sm shrink-0">提醒维护</Link>
        </div>
      ) : null}
      <div className="mo-page-head">
        <div>
          <h1 className="mo-ph-title">工作台</h1>
          <div className="mo-ph-sub">{[ymd, weekday, lunar, name].filter(Boolean).join("　·　")}</div>
        </div>
        <div className="mo-ph-actions">{canPrecheck && <ConflictSearchButton />}
          <Link href="/schedule" className="btn btn-secondary"><CalendarIcon />进入日程</Link>
        </div>
      </div>

      <section className="oa-stats card" aria-label="工作概况">
        <DeskStat icon={Folder} label="办理中案件" value={counts?.active} part={mine?.active}
          sub={mine ? `我经办 ${mine.active} 件` : "经办数量暂不可用"} href="/matters" />
        <DeskStat icon={Timer} label="今日及逾期" value={todoCount} part={overdueCount}
          sub={`其中逾期 ${overdueCount} 项 · 待承接 ${toAccept} 项`}
          tone={overdueCount ? "red" : "teal"} href="#desk-queue" />
        <DeskStat icon={SquareCheck} label="待我审批" value={queue.approvalUnavailable ? undefined : queue.approvalTotal}
          part={urgentApprovals} tone={urgentApprovals ? "amber" : "teal"}
          sub={queue.approvalUnavailable ? "审批暂不可用" : `等待满 2 天 ${urgentApprovals} 项`} href="/approvals" />
        {canInbox ? <DeskStat icon={MessagesSquare} label="待处理来件" value={inbox?.total} part={inbox?.review}
          sub={inbox ? `其中待确认 ${inbox.review} 件` : "来件暂不可用"} tone="blue" href="/inbox" />
          : <DeskStat icon={Landmark} label="未来七天开庭" value={hero.weekHearingCount} sub="查看开庭安排" href="/schedule?view=list&focus=hearings" />}
      </section>

      <ManagementWatch scope={queue.desk.oversight} rows={queue.desk.exceptions} />
      {/* ③ 短周期事项与审批 */}
      <div className="oa-desk" id="desk-queue">
        <WorkQueueCard queue={queue} alerts={alerts} />
        <WorkQueueCard queue={queue} alerts={alerts} approvalsOnly />
      </div>

      {/* ④ 日程与时限速览 */}
      <div className="oa-desk">
        <div className="card flex flex-col">
          <div className="panel-head">
            <div className="panel-title">
              <CalendarIcon className="ic" strokeWidth={1.8} />
              近期日程与期限
            </div>
            <Link href="/schedule" className="t-sm t-mute">完整日历 →</Link>
          </div>
          <div className="flex flex-1 flex-col" style={{ paddingBottom: Object.keys(groups).length === 0 ? 0 : 12 }}>
            {Object.keys(groups).length === 0 ? (
              <div className="empty mo-empty-compact my-auto">
                <div className="empty-ic"><CalendarIcon /></div>
                <div className="mo-empty-title">未来 30 天暂无开庭与期限</div>
              </div>
            ) : (
              Object.entries(groups).map(([key, items]) => {
                const [day, week] = key.split("|");
                return (
                  <div key={key}>
                    <div className="sched-day-head">
                      <span className="sched-day">{day}</span>
                      <span className="sched-week">{week}</span>
                      <span className="sched-rule" />
                    </div>
                    {items.map((it) => {
                      const isDeadline = it.type === "deadline";
                      const d = it.daysUntil;
                      const tone = d <= 3 ? "urgent" : d <= 7 ? "soon" : "normal";
                      const icStyle = isDeadline
                        ? d <= 3
                          ? { background: "var(--red-bg)", color: "var(--red)" }
                          : { background: "var(--amber-bg)", color: "var(--amber)" }
                        : { background: "var(--blue-bg)", color: "var(--blue)" };
                      const body = (
                        <>
                          <span className="sched-time">{it.time ?? "全天"}</span>
                          <span className="sched-ic" style={icStyle}>{isDeadline ? <Clock3 strokeWidth={2} /> : <Gavel strokeWidth={2} />}</span>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span className="sched-title block truncate">{isDeadline || /^(开庭|庭审|询问)/.test(it.title) ? it.title : `开庭 · ${it.title}`}</span>
                            <span className="sched-meta block truncate">{[it.matter, it.procedure].filter(Boolean).join(" · ")}</span>
                          </span>
                          <span className={`cd cd-${tone}`}>{d < 0 ? `逾期 ${-d} 天` : d === 0 ? "今天" : d === 1 ? "明天" : `${d} 天`}</span>
                        </>
                      );
                      return it.matterId ? (
                        <Link key={it.id} href={matterHref({ id: it.matterId, internalCode: it.matterCode })} className="sched-item no-underline">{body}</Link>
                      ) : (
                        <div key={it.id} className="sched-item">{body}</div>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="oa-desk-rail">
          <div className="card oa-links">
            <Link href="/schedule?view=list&focus=deadlines"><Timer />七天内到期 <b>{hero.nearTermCount} 项</b></Link>
            <Link href="/schedule?view=list&focus=hearings"><Landmark />七天内开庭 <b>{hero.weekHearingCount} 场</b></Link>
            <Link href="/schedule"><TriangleAlert />逾期期限 <b className={hero.overdueDeadlineCount ? "t-red" : undefined}>{hero.overdueDeadlineCount} 项</b></Link>
            {canFinance && overdue && <Link href="/finance?tab=aging"><ChartColumn />逾期未回款 <b>{money(overdue.amount)} · {overdue.clientCount} 家</b></Link>}
          </div>
          {focus && <Link className="card oa-focus" href={focusHref}>
            <span className="t-xs t-mute">近期焦点 · {focus.procedure} {focus.matterCode}</span>
            <strong>{focus.title}</strong><span>{focus.date} {focus.time} · {focus.matter}</span>
          </Link>}
        </div>
      </div>

      {/* ⑤ 趋势和分布 */}
      <div className="chart-grid">
        {canFinance ? <RevenueChart data={revenueTrend} /> : (
          <div className="card flex flex-col"><div className="empty my-auto"><div className="mo-empty-title">无财务查看权限</div><div className="mo-empty-desc">实收与应收趋势仅对具备财务查看权限的账号展示。</div></div></div>
        )}
        <div className="oa-desk-rail">
          <CategoryChart data={categoryDistribution} />
          <ClientSourceCard rows={sources} />
        </div>
      </div>
    </div>
  );
}

function DeskStat({ icon: Icon, label, value, sub, href, part, tone = "teal" }: {
  icon: typeof Folder; label: string; value?: number; sub: string; href: string;
  part?: number; tone?: "teal" | "red" | "amber" | "blue";
}) {
  const percent = value && part != null ? Math.min(100, 100 * part / value) : 0;
  return <Link className="oa-stat" href={href} style={{ "--accent": `var(--${tone})` } as React.CSSProperties}>
    <span><Icon />{label}</span>
    <strong className={tone === "red" ? "t-red" : tone === "amber" ? "t-amber" : ""}>{value ?? "—"}</strong>
    <small>{sub}</small>
    {value != null && part != null && <i aria-hidden style={{ "--ratio": percent + "%" } as React.CSSProperties} />}
  </Link>;
}
