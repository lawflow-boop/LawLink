import { ActionError } from "@/lib/action-error";
import { requireCrmSession } from "@/lib/crm/session";
import {
  crmScopeFor,
  enterpriseScopeFor,
} from "@/lib/roles/catalog";
import { SalesCustomerCreatePage } from "./_components/sales-customer-create-page";

export default async function SalesCustomerNewPage() {
  const { session } = await requireCrmSession("crm.write");
  // The CRM parent layout requires crm.read. Keep the same check here so this
  // page cannot render if route composition changes or that gate is reused.
  if (!crmScopeFor(session.user, "crm.read")) {
    throw new ActionError("当前岗位无权执行客户经营操作");
  }
  const canSearchEnterprise = Boolean(
    enterpriseScopeFor(session.user, "enterprise.read"),
  );

  return (
    <SalesCustomerCreatePage
      canSearchEnterprise={canSearchEnterprise}
    />
  );
}
