"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import {
  Archive,
  Bot,
  Building2,
  ChevronRight,
  Clock3,
  FileUp,
  FileSpreadsheet,
  KeyRound,
  Layers,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Package,
  ScrollText,
  ShieldCheck,
  Users,
  UsersRound,
  FileText,
  Waves
} from "lucide-react";

import { BrandMark } from "@/components/layout/sidebar";
import { cn } from "@/lib/utils";

export type AdminNavItem = {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
  enterpriseImportOnly?: boolean;
};

export const adminNavigation: Array<{ label: string; items: AdminNavItem[] }> = [
  {
    label: "概览",
    items: [{ href: "/admin", label: "管理概览", icon: LayoutDashboard }]
  },
  {
    label: "组织与人员",
    items: [
      { href: "/admin/users", label: "用户与岗位", icon: Users, adminOnly: true },
      { href: "/admin/teams", label: "律师团队", icon: UsersRound, adminOnly: true },
      { href: "/admin/roles", label: "岗位角色", icon: KeyRound, adminOnly: true },
      { href: "/admin/approval-permissions", label: "审批权限", icon: ShieldCheck, adminOnly: true },
      { href: "/admin/firm-profile", label: "律所信息", icon: Building2, adminOnly: true }
    ]
  },
  {
    label: "业务规则",
    items: [
      { href: "/admin/reminders", label: "期限规则库", icon: Clock3 },
      { href: "/admin/crm-rules", label: "客户公海规则", icon: Waves },
      { href: "/admin/archive-policy", label: "归档制度", icon: Archive, adminOnly: true },
      { href: "/admin/document-templates", label: "文书模板", icon: FileText, adminOnly: true },
      { href: "/admin/templates", label: "阶段模板", icon: Layers, adminOnly: true },
      { href: "/admin/custom-fields", label: "自定义字段", icon: ListChecks, adminOnly: true }
    ]
  },
  {
    label: "系统接入",
    items: [
      { href: "/admin/ai", label: "AI 与元典", icon: Bot, adminOnly: true },
      { href: "/admin/express", label: "快递接入", icon: Package, adminOnly: true },
      { href: "/admin/import", label: "批量导入", icon: FileUp },
      {
        href: "/admin/enterprise-import",
        label: "企业档案导入",
        icon: FileSpreadsheet,
        enterpriseImportOnly: true
      }
    ]
  },
  {
    label: "安全与审计",
    items: [{ href: "/admin/audit", label: "审计日志", icon: ScrollText, adminOnly: true }]
  }
];

function isActive(pathname: string, href: string) {
  return href === "/admin" ? pathname === href : pathname.startsWith(`${href}/`) || pathname === href;
}

export function canSeeAdminNavItem(
  item: AdminNavItem,
  access: {
    isSystemAdmin: boolean;
    canImportEnterprise: boolean;
    canUseAdminWorkspace: boolean;
  },
) {
  if (item.enterpriseImportOnly) return access.canImportEnterprise;
  if (!access.canUseAdminWorkspace) return false;
  return access.isSystemAdmin || !item.adminOnly;
}

export function adminWorkspaceHomeHref(canUseAdminWorkspace: boolean) {
  return canUseAdminWorkspace ? "/admin" : "/admin/enterprise-import";
}

export function adminWorkspaceModeLabel(canUseAdminWorkspace: boolean) {
  return canUseAdminWorkspace ? "系统管理模式" : "数据导入模式";
}

export function AdminShell({
  children,
  firmName,
  user,
  isSystemAdmin,
  canImportEnterprise,
  canUseAdminWorkspace
}: {
  children: React.ReactNode;
  firmName: string;
  user: { name: string; roleName: string; avatar?: string | null };
  isSystemAdmin: boolean;
  canImportEnterprise: boolean;
  canUseAdminWorkspace: boolean;
}) {
  const pathname = usePathname();
  const visibleNavigation = adminNavigation
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        canSeeAdminNavItem(item, {
          isSystemAdmin,
          canImportEnterprise,
          canUseAdminWorkspace,
        }),
      ),
    }))
    .filter((group) => group.items.length > 0);
  const initial = user.name.charAt(0) || "?";

  return (
    // 墨案 12 效果图：管理壳沿用业务侧栏形态 + 顶部深墨「系统管理模式」横幅
    <div className="mo-rules min-h-screen bg-[var(--bg-canvas)]">
      <aside className="sidebar fixed left-0 top-0 z-30 hidden w-[228px] md:flex" aria-label="管理后台导航">
        <div className="flex h-full w-full flex-col">
          <Link href={adminWorkspaceHomeHref(canUseAdminWorkspace)} className="brand no-underline hover:bg-[var(--bg-hover)]">
            <BrandMark name={firmName} />
            <div className="min-w-0">
              <div className="brand-name truncate text-[var(--t-primary)]">LawLink 管理后台</div>
              <div className="brand-sub truncate">{firmName} · 组织 · 规则 · 接入 · 安全</div>
            </div>
          </Link>
          <nav className="nav overflow-y-auto">
            {visibleNavigation.map((group) => (
              <div key={group.label}>
                <div className="nav-section-label admin-nav-label">{group.label}</div>
                {group.items.map((item) => {
                  const active = isActive(pathname, item.href);
                  return (
                    <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={cn("nav-item no-underline", active && "active")}>
                      <item.icon className="ic" strokeWidth={1.8} />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="nav-bottom">
            <div className="user-card">
              {user.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={user.avatar} alt={user.name} className="h-[27px] w-[27px] rounded-full object-cover" />
              ) : (
                <span className="avatar av-navy">{initial}</span>
              )}
              <div className="user-meta">
                <div className="user-name truncate">{user.name}</div>
                <div className="user-role truncate">{isSystemAdmin ? "超级管理员" : user.roleName} · {adminWorkspaceModeLabel(canUseAdminWorkspace)}</div>
              </div>
              <button type="button" onClick={() => signOut({ callbackUrl: "/login" })} className="btn btn-ghost btn-icon btn-sm" aria-label="退出登录" title="退出登录">
                <LogOut />
              </button>
            </div>
          </div>
        </div>
      </aside>

      <div className="md:pl-[228px]">
        <div className="admin-strip sticky top-0 z-20">
          <ShieldCheck className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          <span className="badge">{adminWorkspaceModeLabel(canUseAdminWorkspace)}</span>
          <span className="hidden truncate sm:inline" style={{ color: "rgba(255,255,255,0.55)" }}>
            {canUseAdminWorkspace
              ? "当前修改影响全所规则，保存将记录审计"
              : "仅显示企业档案导入与安全批次状态"}
          </span>
          <Link href="/" className="back no-underline">
            返回业务系统
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <nav className="flex gap-1 overflow-x-auto border-b border-[var(--bd-hair)] bg-card px-3 py-2 md:hidden" aria-label="移动端管理后台导航">
          {visibleNavigation.flatMap((group) => group.items).map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={cn("nav-item min-h-[44px] shrink-0 no-underline", active && "active")}>
                <item.icon className="ic" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <main className="mx-auto w-full max-w-[1440px] px-4 pb-12 pt-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
