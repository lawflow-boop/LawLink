import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/layout/admin-page-header";
import { getSession } from "@/lib/auth/session";
import { isSystemAdmin } from "@/lib/auth/system-role";
import { listEnterpriseImportBatches } from "@/server/enterprise/actions";
import { EnterpriseImportView } from "./_components/enterprise-import-view";

export default async function EnterpriseImportPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  if (!isSystemAdmin(session.user)) {
    redirect("/admin");
  }

  const history = await listEnterpriseImportBatches({
    take: 20,
    requireEnterpriseImportAdmin: async () => ({ user: session.user }),
  });
  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="企业档案导入"
        sub="上传爱企查企业版官方 XLSX，先预检再二次确认导入；预检只生成批次，不会写企业档案。"
      />
      <EnterpriseImportView initialHistory={history} />
    </div>
  );
}
