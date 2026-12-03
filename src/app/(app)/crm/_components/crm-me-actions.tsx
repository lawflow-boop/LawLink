"use client";

import { signOut } from "next-auth/react";
import { LogOut } from "lucide-react";

export function CrmMeActions() {
  return (
    <button
      type="button"
      className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[10px] border border-[var(--red-line)] bg-card text-sm font-medium text-[var(--red)]"
      onClick={() => signOut({ callbackUrl: "/login" })}
    >
      <LogOut aria-hidden="true" size={16} />
      退出登录
    </button>
  );
}
