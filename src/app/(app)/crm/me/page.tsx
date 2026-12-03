import Link from "next/link";
import { BarChart3, ChevronRight, Download, Smartphone, UserRound } from "lucide-react";
import { crmScopeFor, roleDisplayName } from "@/lib/roles/catalog";
import { requireCrmSession } from "@/lib/crm/session";
import { CrmMeActions } from "../_components/crm-me-actions";
import { SyncStatus } from "../_components/sync-status";

export default async function CrmMePage() {
  const { session, scope } = await requireCrmSession("crm.read");
  const canViewFirmAnalytics =
    scope === "ALL" ||
    crmScopeFor(session.user, "crm.analytics") === "ALL";
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <header>
        <p className="flex items-center gap-1.5 text-xs font-medium text-[var(--teal)]">
          <UserRound aria-hidden="true" size={14} />
          我的
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-foreground">
          {session.user.name}
        </h1>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          {roleDisplayName(session.user)} · {session.user.email}
        </p>
      </header>

      <SyncStatus showDetails />

      {canViewFirmAnalytics ? (
        <Link
          href="/crm/analytics"
          className="flex min-h-14 items-center gap-3 rounded-[14px] border border-[var(--bd-default)] bg-card px-4 no-underline"
        >
          <span className="flex size-9 items-center justify-center rounded-full bg-[var(--teal-soft)] text-[var(--teal)]">
            <BarChart3 aria-hidden="true" size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              经营分析
            </span>
            <span className="block text-xs text-[var(--t-muted)]">
              查看全所转化率、公海效率和来源质量
            </span>
          </span>
          <ChevronRight
            aria-hidden="true"
            className="text-[var(--t-faint)]"
            size={17}
          />
        </Link>
      ) : null}

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Smartphone aria-hidden="true" size={16} />
          安装到手机
        </h2>
        <div className="mt-3 space-y-3 text-sm leading-6 text-[var(--t-secondary)]">
          <p>
            iPhone：用 Safari 打开本页，点“分享”，选择“添加到主屏幕”。
          </p>
          <p>
            Android：用 Chrome 打开本页，点右上角菜单，选择“安装应用”或“添加到主屏幕”。
          </p>
        </div>
        <div className="mt-3 flex items-start gap-2 rounded-[9px] bg-[var(--bg-sunken)] p-3 text-xs leading-5 text-[var(--t-muted)]">
          <Download aria-hidden="true" className="mt-0.5 shrink-0" size={15} />
          安装后可全屏使用。客户列表和资料不会被离线缓存，只有主动记录的跟进会在断网时进入本机队列。
        </div>
      </section>

      <CrmMeActions />
    </div>
  );
}
