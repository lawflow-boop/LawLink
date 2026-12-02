import { audit } from "@/server/audit";
import { cleanupStaleEnterpriseImports } from "@/server/enterprise/importer";

export async function runEnterpriseImportJanitor() {
  const result = await cleanupStaleEnterpriseImports();
  await audit({
    userId: null,
    action: "ENTERPRISE_IMPORT_JANITOR",
    targetType: "EnterpriseImportBatch",
    detail: { ...result },
  });
  return result;
}
