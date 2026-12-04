import type { Prisma } from "@prisma/client";

export const openSalesLeadSelect = {
  where: { closedAt: null },
  select: {
    id: true,
    ownerId: true,
    closedAt: true,
  },
  take: 1,
} as const;

export const customerRelationClientSelect = {
  id: true,
  name: true,
  enterpriseArchiveId: true,
  idType: true,
  idNumberBlind: true,
  deletedAt: true,
  salesLeads: openSalesLeadSelect,
} satisfies Prisma.ClientSelect;
