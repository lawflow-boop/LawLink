import { requireEnterpriseSession } from "@/server/enterprise/access";
import { EnterpriseSearch } from "./_components/enterprise-search";

export default async function EnterprisePage() {
  await requireEnterpriseSession("enterprise.read");
  return <EnterpriseSearch />;
}
