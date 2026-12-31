import { listClients } from "@/server/clients/actions";
import { ClientsView } from "./_components/clients-view";

type Props = {
  searchParams: Promise<{
    search?: string;
    business?: string;
    type?: "INDIVIDUAL" | "COMPANY" | "ORGANIZATION";
    page?: string;
  }>;
};

export default async function ClientsPage({ searchParams }: Props) {
  const params = await searchParams;
  const business = params.business === "intake" || params.business === "active" ? params.business : undefined;
  const initialData = await listClients({
    business,
    search: params.search,
    type: params.type,
    page: params.page ? Number(params.page) : 1
  });

  return (
    <ClientsView
      key={JSON.stringify([params.search, params.type, business])}
      initialData={initialData}
      initialFilters={{
        business,
        search: params.search ?? "",
        type: params.type ?? "ALL"
      }}
    />
  );
}
