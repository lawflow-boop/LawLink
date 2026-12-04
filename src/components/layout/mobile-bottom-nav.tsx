"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarClock,
  PhoneCall,
  Target,
  UserRound,
  Waves,
} from "lucide-react";
import { cn } from "@/lib/utils";

const CRM_LINKS = [
  { href: "/crm", label: "经营", icon: PhoneCall },
  { href: "/crm/leads", label: "机会", icon: Target },
  { href: "/crm/pool", label: "公海", icon: Waves },
  { href: "/crm/follow-ups", label: "跟进", icon: CalendarClock },
  { href: "/crm/me", label: "我的", icon: UserRound },
];

function isActive(pathname: string, href: string) {
  return href === "/crm"
    ? pathname === "/crm"
    : pathname === href || pathname.startsWith(`${href}/`);
}

export function MobileBottomNav({
  isClientAdvisor,
}: {
  isClientAdvisor: boolean;
}) {
  const pathname = usePathname();
  if (!isClientAdvisor) return null;

  return (
    <nav
      aria-label="客户经营移动导航"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--bd-default)] bg-[color-mix(in_srgb,var(--bg-card)_94%,transparent)] px-2 pt-1.5 shadow-[0_-8px_24px_rgba(15,27,45,0.08)] backdrop-blur md:hidden"
      style={{ paddingBottom: "max(0.375rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto grid max-w-md grid-cols-5">
        {CRM_LINKS.map((item) => {
          const Icon = item.icon;
          const active = isActive(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-[9px] px-1 text-[11px] no-underline transition-colors",
                active
                  ? "bg-[var(--teal-soft)] text-[var(--teal)]"
                  : "text-[var(--t-muted)]",
              )}
            >
              <Icon aria-hidden="true" size={19} strokeWidth={1.8} />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
