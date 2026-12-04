import type { Prisma } from "@prisma/client";

export type EnsureEnterpriseContactInput = {
  clientId: string;
  clientName?: string | null;
  enterpriseName: string;
  contactName?: string;
  contactPhone?: string;
  isPrimary: boolean;
};

export type EnterpriseContactWriteResult = {
  contactCreated: boolean;
  contactId: string | null;
};

export async function ensureEnterpriseContact(
  tx: Prisma.TransactionClient,
  input: EnsureEnterpriseContactInput,
): Promise<EnterpriseContactWriteResult> {
  const contactName = input.contactName?.trim() ?? "";
  const phone = input.contactPhone?.trim() || null;
  if (!contactName && !phone) {
    return { contactCreated: false, contactId: null };
  }

  const name =
    contactName ||
    input.clientName?.trim() ||
    input.enterpriseName.trim() ||
    "联系人";
  const existing = await tx.contact.findFirst({
    where: {
      clientId: input.clientId,
      name,
      phone,
    },
    select: { id: true },
  });
  if (existing) {
    return { contactCreated: false, contactId: existing.id };
  }

  const contact = await tx.contact.create({
    data: {
      clientId: input.clientId,
      name,
      phone,
      isPrimary: input.isPrimary,
    },
    select: { id: true },
  });
  return { contactCreated: true, contactId: contact.id };
}
