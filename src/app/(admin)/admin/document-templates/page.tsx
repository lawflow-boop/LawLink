import { requireSystemAdminPage } from "@/lib/auth/session";
import { listTemplatesForAdmin } from "@/server/document-templates/actions";
import { templateCategorySchema } from "@/server/document-templates/schemas";
import { DocumentTemplatesView } from "./_components/document-templates-view";

export default async function DocumentTemplatesPage() {
  await requireSystemAdminPage();
  const templates = await listTemplatesForAdmin();
  return (
    <DocumentTemplatesView
      templates={templates.map(t => ({
        ...t,
        category: templateCategorySchema.parse(t.category),
        variables: Array.isArray(t.variables) ? (t.variables as string[]) : [],
        updatedAt: t.updatedAt.toISOString()
      }))}
    />
  );
}
