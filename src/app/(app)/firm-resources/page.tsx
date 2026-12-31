import { firmFileFilters, type FirmFileQuery } from "@/lib/firm-file-filters";
import { customOrLegacy } from "@/lib/roles/catalog";
import { isManager as canManage } from "@/lib/permissions";
/**
 * v0.38: 律所文书恢复独立页（v0.37 曾并入 /service-center，现拆回真实页面）
 * v0.44: 分类改为合同/函件/证照/其他
 */
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { listFirmFiles } from "@/server/firm-files/actions";
import { FirmFilesView } from "./_components/firm-files-view";

export default async function FirmResourcesPage({
  searchParams
}: {
  searchParams: Promise<FirmFileQuery>;
}) {
  const session = await getSession();
  if (!session?.user) redirect("/login");

  const isManager =
    customOrLegacy(session.user, "firm-files.manage", canManage(session.user));

  const filters = firmFileFilters(await searchParams);
  const files = await listFirmFiles(filters);

  return (
    <FirmFilesView
      key={filters.search ?? ""}
      files={files}
      canUpload={isManager}
      currentCategory={filters.category}
      currentSearch={filters.search ?? ""}
      includeSuperseded={filters.includeSuperseded}
      categorySet="firm"
    />
  );
}
