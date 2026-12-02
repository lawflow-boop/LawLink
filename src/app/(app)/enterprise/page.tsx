import { forbidden } from "next/navigation";
import {
  isEnterpriseAccessDenied,
  requireEnterpriseSession,
} from "@/server/enterprise/access";
import { EnterpriseSearch } from "./_components/enterprise-search";

export default async function EnterprisePage() {
  let accessDenied = false;
  try {
    await requireEnterpriseSession("enterprise.read");
  } catch (error) {
    if (isEnterpriseAccessDenied(error)) {
      accessDenied = true;
    } else {
      throw error;
    }
  }
  if (accessDenied) forbidden();
  return <EnterpriseSearch />;
}
