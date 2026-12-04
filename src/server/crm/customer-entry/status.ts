export type CustomerRelation =
  | { status: "NEW" }
  | { status: "REUSE"; clientId: string }
  | { status: "OWN_OPEN"; clientId: string; leadId: string }
  | { status: "OTHER_OPEN" }
  | { status: "INACTIVE" }
  | { status: "MULTIPLE_CLIENTS" };

type CustomerRelationLead = {
  readonly id: string;
  readonly ownerId: string | null;
  readonly closedAt: Date | null;
};

type CustomerRelationClient = {
  readonly id: string;
  readonly deletedAt: Date | null;
  readonly salesLeads: readonly CustomerRelationLead[];
};

type ResolvedClient = {
  id: string;
  deletedAt: Date | null;
  salesLeads: Map<string, CustomerRelationLead>;
};

export function resolveCustomerRelation(
  rows: readonly CustomerRelationClient[],
  userId: string,
): CustomerRelation {
  const clients = new Map<string, ResolvedClient>();

  for (const row of rows) {
    let client = clients.get(row.id);
    if (!client) {
      client = {
        id: row.id,
        deletedAt: row.deletedAt,
        salesLeads: new Map(),
      };
      clients.set(row.id, client);
    } else if (client.deletedAt !== null && row.deletedAt === null) {
      client.deletedAt = null;
    }

    for (const lead of row.salesLeads) {
      const existing = client.salesLeads.get(lead.id);
      if (!existing || (existing.closedAt !== null && lead.closedAt === null)) {
        client.salesLeads.set(lead.id, lead);
      }
    }
  }

  const activeClients = [...clients.values()].filter(
    (client) => client.deletedAt === null,
  );

  if (activeClients.length > 1) {
    return { status: "MULTIPLE_CLIENTS" };
  }

  if (activeClients.length === 0) {
    return clients.size > 0 ? { status: "INACTIVE" } : { status: "NEW" };
  }

  const client = activeClients[0];
  const openLeads = [...client.salesLeads.values()].filter(
    (lead) => lead.closedAt === null,
  );
  const ownLead = openLeads.find(
    (lead) => lead.ownerId !== null && lead.ownerId === userId,
  );

  if (ownLead) {
    return {
      status: "OWN_OPEN",
      clientId: client.id,
      leadId: ownLead.id,
    };
  }

  if (openLeads.length > 0) {
    return { status: "OTHER_OPEN" };
  }

  return { status: "REUSE", clientId: client.id };
}
