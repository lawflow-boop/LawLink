import { requireSystemAdminPage } from "@/lib/auth/session";
import { z } from "zod";
import { listAuditLogs } from "@/server/settings/actions";
import { AuditView } from "./_components/audit-view";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function AuditPage({ searchParams }: Props) {
  await requireSystemAdminPage();
  const params = await searchParams;
  const id = z.string().cuid().catch("ALL");
  const action = z.string().regex(/^[A-Z0-9_]{1,128}$/).catch("ALL").parse(params.action);
  const days = z.enum(["7", "30", "90", "365"]).catch("30").parse(params.days);
  const userId = id.parse(params.userId);
  const targetUserId = id.parse(params.targetUserId);
  const page = z.coerce.number().int().min(1).max(1000000).catch(1).parse(params.page);
  const data = await listAuditLogs({
    action: action === "ALL" ? undefined : action,
    userId: userId === "ALL" ? undefined : userId,
    targetUserId: targetUserId === "ALL" ? undefined : targetUserId,
    days: Number(days), page
  });
  return <AuditView {...data} initialFilters={{ action, userId, targetUserId, days }} />;
}
