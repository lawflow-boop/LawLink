import { requireCrmPageSession } from "@/lib/crm/page-session";
import { enterpriseScopeFor } from "@/lib/roles/catalog";
import { SalesCustomerCreatePage } from "./_components/sales-customer-create-page";

export default async function SalesCustomerNewPage() {
  const { session } = await requireCrmPageSession("crm.write", [
    "crm.read",
  ]);
  const canSearchEnterprise = Boolean(
    enterpriseScopeFor(session.user, "enterprise.read"),
  );

  return (
    <SalesCustomerCreatePage
      canSearchEnterprise={canSearchEnterprise}
    />
  );
}
