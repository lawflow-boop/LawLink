import { listCustomFieldDefs } from "@/server/custom-fields/actions";
import { requireSystemAdminPage } from "@/lib/auth/session";
import { CustomFieldsView } from "./_components/custom-fields-view";

export default async function CustomFieldsPage() {
  await requireSystemAdminPage();
  return <CustomFieldsView matterFields={await listCustomFieldDefs("MATTER")} />;
}
