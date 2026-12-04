import { CustomerWorkspaceNav } from "@/components/layout/customer-workspace-nav";
import { requireCrmSession } from "@/lib/crm/session";

export default async function CrmLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireCrmSession("crm.read");
  return (
    <div className="min-h-dvh">
      <CustomerWorkspaceNav className="hidden md:block" />
      {children}
    </div>
  );
}
