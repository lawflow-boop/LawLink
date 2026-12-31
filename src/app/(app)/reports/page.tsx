import { getRisks } from "@/server/reports/risks";
import { isSystemAdmin } from "@/lib/auth/system-role";
import { customOrLegacy } from "@/lib/roles/catalog";
import { isManager } from "@/lib/permissions";
import { reportAccess } from "@/lib/roles/report-scope";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { getReportData, periodPresets } from "@/server/reports/queries";
import { resolveReportPeriod } from "@/server/reports/resolve-period";
import { getCaseCycleAnalysis } from "@/server/reports/analytics";
import { ReportsView } from "./_components/reports-view";

export default async function ReportsPage({
  searchParams
}: {
  searchParams: Promise<{ period?: string; start?: string; end?: string; risk?: string; page?: string }>;
}) {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  if (!customOrLegacy(session.user, "reports.read", isManager(session.user))) {
    redirect("/");
  }

  const params = await searchParams;
  const resolved = resolveReportPeriod(params);
  const [data, cycle, risk] = await Promise.all([
    getReportData(resolved.period, reportAccess(session.user)),
    getCaseCycleAnalysis(resolved.period, reportAccess(session.user)),
    getRisks(session.user, params.risk, params.page)
  ]);
  const presets = periodPresets();

  return (
    <ReportsView
      periodKey={resolved.periodKey}
      periodLabel={resolved.period.label}
      customStart={resolved.startStr}
      customEnd={resolved.endStr}
      resolveError={resolved.error}
      data={data}
      risk={risk}
      canScan={isManager(session.user) || isSystemAdmin(session.user)}
      canPush={isManager(session.user)}
      canExport={customOrLegacy(session.user, "reports.export", isManager(session.user))}
      cycle={cycle}
      presetLabels={{
        month: presets.month.label,
        quarter: presets.quarter.label,
        year: presets.year.label,
        lastYear: presets.lastYear.label
      }}
    />
  );
}
