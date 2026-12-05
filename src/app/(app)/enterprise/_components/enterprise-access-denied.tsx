import Link from "next/link";
import { Building2, ShieldX } from "lucide-react";
import { Button } from "@/components/ui/button";

export function EnterpriseAccessDenied() {
  return (
    <section
      aria-labelledby="enterprise-access-denied-title"
      data-status="403"
      className="card mx-auto my-8 max-w-[640px] overflow-hidden"
    >
      <div
        className="h-[4px] bg-[var(--amber)]"
        aria-hidden="true"
      />
      <div className="p-6 sm:p-8">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[12px] bg-[var(--amber-bg)] text-[var(--amber)]">
            <ShieldX className="h-6 w-6" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-[0.08em] text-[var(--t-faint)]">
              访问受限
            </p>
            <h1
              id="enterprise-access-denied-title"
              className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-[var(--t-primary)]"
            >
              403 · 无权访问企业档案
            </h1>
            <p className="mt-3 text-[13px] leading-6 text-[var(--t-secondary)]">
              当前账号没有企业档案读取权限。如需访问，请联系管理员配置“查看企业档案”权限。
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/">返回工作台</Link>
          </Button>
          <span className="flex min-h-11 items-center gap-1.5 text-[12px] text-[var(--t-muted)]">
            <Building2 className="h-4 w-4" aria-hidden="true" />
            企业档案不会向无权账号返回任何内容
          </span>
        </div>
      </div>
    </section>
  );
}
