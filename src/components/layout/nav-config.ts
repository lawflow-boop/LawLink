import type { LucideIcon } from "lucide-react";
import {
  House,
  Folder,
  SquareCheck,
  CalendarDays,
  Users,
  CreditCard,
  ChartColumn,
  Calculator,
  Package,
  FolderArchive,
  Contact,
  Compass,
  Megaphone,
  BookText,
  Building2,
} from "lucide-react";
import type { NavCounts } from "@/server/layout/nav-counts";
import {
  hasCrmPermission,
  hasCustomPermission,
  enterpriseScopeFor,
  type RoleUser,
} from "@/lib/roles/catalog";

export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  countKey?: keyof NavCounts;
  workspace?: "customer";
};

/**
 * 侧栏单列（2026-09-19 用户确认）：条目不多，不再分组，按「工作台 → 案件动线 → 客户与钱」的顺序平铺。
 * 法院短信是有时效的来件队列而非导航分类，入口在顶栏（与通知铃并排）；
 * 工具抽屉「更多应用」固定在底部用户卡上方。
 */
export const primaryNav: NavItem[] = [
  { label: "工作台", href: "/", icon: House },
  { label: "案件", href: "/matters", icon: Folder, countKey: "matters" },
  { label: "审批", href: "/approvals", icon: SquareCheck, countKey: "approvals" },
  { label: "日程", href: "/schedule", icon: CalendarDays },
  {
    label: "客户",
    href: "/clients",
    icon: Users,
    countKey: "clients",
    workspace: "customer",
  },
  { label: "企业档案", href: "/enterprise", icon: Building2 },
  { label: "财务", href: "/finance", icon: CreditCard },
  { label: "报表", href: "/reports", icon: ChartColumn }
];

export function customerWorkspaceHome(
  user: RoleUser | null | undefined,
): "/clients" | "/crm" | null {
  if (!user) return null;
  if (hasCustomPermission(user, "clients.read")) return "/clients";
  if (hasCrmPermission(user, "crm.read")) return "/crm";
  return null;
}

export function canSeeCustomerWorkspace(
  user: RoleUser | null | undefined,
) {
  return customerWorkspaceHome(user) !== null;
}

export function isCustomerWorkspacePath(pathname: string) {
  return (
    pathname === "/clients" ||
    pathname.startsWith("/clients/") ||
    pathname === "/crm" ||
    pathname.startsWith("/crm/")
  );
}

export function resolvePrimaryNav(
  user: RoleUser | null | undefined,
): NavItem[] {
  return primaryNav.flatMap((item) => {
    if (item.workspace !== "customer") return [item];
    const href = customerWorkspaceHome(user);
    if (!href) return [];
    return [
      {
        ...item,
        href,
        countKey: href === "/clients" ? item.countKey : undefined,
      },
    ];
  });
}

export function canSeeEnterpriseNavigation(
  user: RoleUser | null | undefined,
) {
  return Boolean(user && enterpriseScopeFor(user, "enterprise.read"));
}

// 原顶栏「应用」聚合入口：实务工具=全局弹窗；法律导航=外链；其余为独立页
export const APP_ITEMS: { label: string; icon: LucideIcon; kind: "tools" | "link" | "external"; href?: string }[] = [
  { label: "实务工具", icon: Calculator, kind: "tools" },
  { label: "快递跟踪", href: "/express", icon: Package, kind: "link" },
  { label: "律所文书", href: "/firm-resources", icon: FolderArchive, kind: "link" },
  { label: "公告指引", href: "/announcements", icon: Megaphone, kind: "link" },
  { label: "制度规范", href: "/policy", icon: BookText, kind: "link" },
  { label: "通讯录", href: "/contacts", icon: Contact, kind: "link" },
  { label: "法律导航", href: "https://yesen.cn", icon: Compass, kind: "external" }
];
