import { Clock3, Waves } from "lucide-react";
import { formatCrmDateTime } from "@/lib/crm/display";
import { prisma } from "@/lib/prisma";
import { getLeadPoolRule } from "@/server/crm/rules";
import { PoolRuleForm } from "./_components/pool-rule-form";

function scanDetail(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  return {
    warnings: Number(row.warnings ?? 0),
    reclaimed: Number(row.reclaimed ?? 0),
    skipped: Number(row.skipped ?? 0),
    failed: Number(row.failed ?? 0),
  };
}

export default async function CrmRulesPage() {
  const [rule, lastScan] = await Promise.all([
    getLeadPoolRule(),
    prisma.auditLog.findFirst({
      where: { action: "CRM_POOL_SCAN", targetType: "LeadPoolRule" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, detail: true },
    }),
  ]);
  const detail = scanDetail(lastScan?.detail);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <div className="flex items-center gap-2 text-xs font-medium text-[var(--teal)]">
          <Waves aria-hidden="true" size={15} />
          业务规则
        </div>
        <h1 className="mt-1 text-xl font-semibold text-foreground sm:text-2xl">
          客户公海规则
        </h1>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          设置未有效跟进客户的预警、宽限和回收节奏，并跟踪最近一次扫描结果。
        </p>
      </header>

      <PoolRuleForm
        initial={{
          version: rule.version,
          enabled: rule.enabled,
          warningDays: rule.warningDays,
          graceDays: rule.graceDays,
          firstFollowUpHours: rule.firstFollowUpHours,
          maxActiveLeads: rule.maxActiveLeads,
        }}
      />

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Clock3 aria-hidden="true" size={16} />
          最近扫描
        </h2>
        <div className="mt-2 text-sm text-[var(--t-secondary)]">
          {formatCrmDateTime(rule.lastScannedAt ?? lastScan?.createdAt)}
        </div>
        {detail ? (
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div className="rounded-[9px] bg-[var(--amber-bg)] p-3 text-[var(--amber)]">
              预警 {detail.warnings}
            </div>
            <div className="rounded-[9px] bg-[var(--red-bg)] p-3 text-[var(--red)]">
              回收 {detail.reclaimed}
            </div>
            <div className="rounded-[9px] bg-[var(--bg-sunken)] p-3 text-[var(--t-muted)]">
              跳过 {detail.skipped}
            </div>
            <div className="rounded-[9px] bg-[var(--bg-sunken)] p-3 text-[var(--t-muted)]">
              失败 {detail.failed}
            </div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-[var(--t-muted)]">
            还没有扫描记录，定时任务运行后会在这里显示。
          </p>
        )}
      </section>
    </div>
  );
}
