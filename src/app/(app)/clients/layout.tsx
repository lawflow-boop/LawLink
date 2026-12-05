import { CustomerWorkspaceNav } from "@/components/layout/customer-workspace-nav";

export default function ClientsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh">
      <CustomerWorkspaceNav />
      {children}
    </div>
  );
}
