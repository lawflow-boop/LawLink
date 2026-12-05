import Link from "next/link";
import { ShieldX, Target } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function CrmAccessDenied({
  boundary,
}: {
  boundary: "route-group" | "crm-segment";
}) {
  const routeGroupBoundary = boundary === "route-group";

  return (
    <section
      aria-labelledby="crm-access-denied-title"
      data-status="403"
      data-forbidden-boundary={boundary}
      className="card mx-auto my-8 max-w-[640px] overflow-hidden"
    >
      <div className="h-[4px] bg-[var(--amber)]" aria-hidden="true" />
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
              id="crm-access-denied-title"
              className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-[var(--t-primary)]"
            >
              {routeGroupBoundary
                ? "403 · 无权访问此页面"
                : "403 · 无权访问客户经营"}
            </h1>
            <p className="mt-3 text-[13px] leading-6 text-[var(--t-secondary)]">
              {routeGroupBoundary
                ? "当前岗位无权访问此页面。请返回工作台，或联系管理员调整岗位权限。"
                : "当前岗位没有访问此客户经营页面所需的查看与维护权限。如需使用，请联系管理员调整岗位权限。"}
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          {routeGroupBoundary ? null : (
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/crm/leads">返回销售机会</Link>
            </Button>
          )}
          <Button asChild variant="ghost" className="min-h-11">
            <Link href="/">
              {routeGroupBoundary ? "返回工作台" : "返回首页"}
            </Link>
          </Button>
          {routeGroupBoundary ? null : (
            <span className="flex min-h-11 items-center gap-1.5 text-[12px] text-[var(--t-muted)]">
              <Target className="h-4 w-4" aria-hidden="true" />
              无权访问时不会返回客户资料
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
