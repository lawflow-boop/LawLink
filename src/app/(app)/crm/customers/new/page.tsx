import { requireCrmSession } from "@/lib/crm/session";
import { enterpriseScopeFor } from "@/lib/roles/catalog";
import { SalesCustomerCreatePage } from "./_components/sales-customer-create-page";

export default async function SalesCustomerNewPage() {
  const { session } = await requireCrmSession("crm.write");
  const canSearchEnterprise = Boolean(
    enterpriseScopeFor(session.user, "enterprise.read"),
  );

  return (
    <SalesCustomerCreatePage
      canSearchEnterprise={canSearchEnterprise}
    />
  );
}
