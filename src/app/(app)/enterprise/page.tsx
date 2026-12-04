import { forbidden } from "next/navigation";
import {
  isEnterpriseAccessDenied,
  requireEnterpriseSession,
} from "@/server/enterprise/access";
import { isSystemAdmin } from "@/lib/auth/system-role";
import { EnterpriseSearch } from "./_components/enterprise-search";

export default async function EnterprisePage() {
  let accessDenied = false;
  let canImportEnterprise = false;
  try {
    const session = await requireEnterpriseSession("enterprise.read");
    canImportEnterprise = isSystemAdmin(session.user);
  } catch (error) {
    if (isEnterpriseAccessDenied(error)) {
      accessDenied = true;
    } else {
      throw error;
    }
  }
  if (accessDenied) forbidden();
  return <EnterpriseSearch canImportEnterprise={canImportEnterprise} />;
}
