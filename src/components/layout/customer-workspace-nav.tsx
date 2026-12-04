"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  BarChart3,
  PhoneCall,
  Target,
  Users,
  Waves,
} from "lucide-react";
import {
  hasCrmPermission,
  hasCustomPermission,
  type RoleUser,
} from "@/lib/roles/catalog";
import { cn } from "@/lib/utils";

type WorkspaceLink = {
  href: string;
  label: string;
  icon: typeof Users;
  visible: (user: RoleUser) => boolean;
  active: (pathname: string) => boolean;
};

const WORKSPACE_LINKS: WorkspaceLink[] = [
  {
    href: "/clients",
    label: "客户档案",
    icon: Users,
    visible: (user) => hasCustomPermission(user, "clients.read"),
    active: (pathname) =>
      pathname === "/clients" || pathname.startsWith("/clients/"),
  },
  {
    href: "/crm",
    label: "今日行动",
    icon: PhoneCall,
    visible: (user) => hasCrmPermission(user, "crm.read"),
    active: (pathname) =>
      pathname === "/crm" ||
      pathname.startsWith("/crm/follow-ups") ||
      pathname.startsWith("/crm/me"),
  },
  {
    href: "/crm/leads",
    label: "销售机会",
    icon: Target,
    visible: (user) => hasCrmPermission(user, "crm.read"),
    active: (pathname) =>
      pathname.startsWith("/crm/leads") ||
      pathname.startsWith("/crm/customers"),
  },
  {
    href: "/crm/pool",
    label: "公海",
    icon: Waves,
    visible: (user) => hasCrmPermission(user, "crm.read"),
    active: (pathname) => pathname.startsWith("/crm/pool"),
  },
  {
    href: "/crm/analytics",
    label: "经营分析",
    icon: BarChart3,
    visible: (user) => hasCrmPermission(user, "crm.analytics"),
    active: (pathname) => pathname.startsWith("/crm/analytics"),
  },
];

export function CustomerWorkspaceNav({
  className,
}: {
  className?: string;
} = {}) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const user = session?.user as RoleUser | undefined;
  if (!user) return null;

  const links = WORKSPACE_LINKS.filter((item) => item.visible(user));
  if (links.length === 0) return null;

  return (
    <div
      className={cn(
        "mx-auto mb-4 w-full max-w-5xl min-w-0",
        className,
      )}
    >
      <nav
        aria-label="客户工作区"
        className="overflow-x-auto rounded-[12px] border border-[var(--bd-default)] bg-card p-1 shadow-[var(--sh-card)]"
      >
        <div className="flex min-w-max gap-1">
          {links.map((item) => {
            const Icon = item.icon;
            const active = item.active(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                scroll={false}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-[550] no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)]",
                  active
                    ? "bg-[var(--teal-soft)] text-[var(--teal-deep)]"
                    : "text-[var(--t-muted)] hover:bg-[var(--bg-hover)] hover:text-foreground",
                )}
              >
                <Icon aria-hidden="true" size={16} strokeWidth={1.8} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
