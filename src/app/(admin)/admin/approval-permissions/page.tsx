import { requireSystemAdminPage } from "@/lib/auth/session";
import { getPermissionAdministration } from "@/server/approval-permissions/actions";
import { getSelfConfirmListAdmin } from "@/server/approval-permissions/self-confirm-actions";
import { getUnifiedApprovalAdminData } from "@/server/approvals/route-actions";
import { SelfConfirmCard } from "./_components/self-confirm-card";
import { UnifiedRoutesView } from "./_components/unified-routes-view";
import { PermissionAdministration } from "./permissions-view";

export default async function ApprovalPermissionsPage() {
  await requireSystemAdminPage();
  const [unified, data, selfConfirm] = await Promise.all([
    getUnifiedApprovalAdminData(),
    getPermissionAdministration(),
    getSelfConfirmListAdmin()
  ]);
  return (
    <div className="space-y-6">
      <UnifiedRoutesView data={unified} />
      <SelfConfirmCard initialItems={selfConfirm.items} />
      <details className="rounded-xl border bg-card/60 p-4">
        <summary className="cursor-pointer text-sm font-medium text-muted-foreground">
          旧权限组与用章事项配置（仅在关闭上方事项开关回退旧链或处理存量旧单时使用）
        </summary>
        <div className="mt-4">
          <PermissionAdministration data={data} />
        </div>
      </details>
    </div>
  );
}
