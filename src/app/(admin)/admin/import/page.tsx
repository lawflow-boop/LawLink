import { approvalSettings } from "@/lib/approvals/service";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { canEnterAdminWorkspace } from "@/lib/auth/system-role";
import { MatterImportView } from "./_components/matter-import-view";
import { AdminPageHeader } from "@/components/layout/admin-page-header";

export default async function MatterImportPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  if (!canEnterAdminWorkspace(session.user)) redirect("/settings/profile");
  const previewOnly = (await approvalSettings()).enabled;
  return (
    <div className="space-y-5">
      <AdminPageHeader title="批量导入" sub={previewOnly ? "按事项审批已启用，仅可预览校验。正式立案请通过收案审批。" : "校验通过后可确认导入。"} />
      <MatterImportView previewOnly={previewOnly} />
    </div>
  );
}
