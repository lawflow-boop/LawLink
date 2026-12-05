import { CustomerWorkspaceNav } from "@/components/layout/customer-workspace-nav";
import { requireCrmPageSession } from "@/lib/crm/page-session";

export default async function CrmLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireCrmPageSession("crm.read");
  return (
    <div className="min-h-dvh">
      <CustomerWorkspaceNav className="hidden md:block" />
      {children}
    </div>
  );
}
