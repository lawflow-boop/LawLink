import { listClients } from "@/server/clients/actions";
import { getSession } from "@/lib/auth/session";
import { enterpriseScopeFor } from "@/lib/roles/catalog";
import { ClientsView } from "./_components/clients-view";

type Props = {
  searchParams: Promise<{
    search?: string;
    type?: "INDIVIDUAL" | "COMPANY" | "ORGANIZATION";
    page?: string;
  }>;
};

export default async function ClientsPage({ searchParams }: Props) {
  const params = await searchParams;
  const initialData = await listClients({
    search: params.search,
    type: params.type,
    page: params.page ? Number(params.page) : 1
  });
  const session = await getSession();
  const canViewEnterprise = Boolean(
    session?.user &&
    enterpriseScopeFor(session.user, "enterprise.read"),
  );

  return (
    <ClientsView
      initialData={initialData}
      canViewEnterprise={canViewEnterprise}
      initialFilters={{
        search: params.search ?? "",
        type: params.type ?? "ALL"
      }}
    />
  );
}
