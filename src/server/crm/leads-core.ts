import type {
  LeadIntentLevel,
  Prisma,
  SalesLeadStage,
} from "@prisma/client";
import { auditTx } from "@/server/audit";

export type CreateSalesLeadCoreInput = {
  clientId: string;
  title: string;
  summary?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  sourceId?: string | null;
  ownerId: string;
  createdById: string;
  stage: SalesLeadStage;
  intentLevel?: LeadIntentLevel | null;
  nextFollowUpAt?: Date | null;
};

function trimmedNullable(value: string | null | undefined) {
  const trimmed = value?.trim() ?? "";
  return trimmed || null;
}

export async function createSalesLeadCore(
  tx: Prisma.TransactionClient,
  input: CreateSalesLeadCoreInput,
) {
  const lead = await tx.salesLead.create({
    data: {
      clientId: input.clientId,
      title: input.title,
      summary: input.summary || null,
      contactName: trimmedNullable(input.contactName),
      contactPhone: trimmedNullable(input.contactPhone),
      sourceId: input.sourceId ?? null,
      ownerId: input.ownerId,
      createdById: input.createdById,
      stage: input.stage,
      intentLevel: input.intentLevel ?? null,
      ownerAssignedAt: new Date(),
      firstFollowUpDueAt: null,
      nextFollowUpAt: input.nextFollowUpAt ?? null,
      poolStatus: "OWNED",
      poolEnteredAt: null,
    },
    select: { id: true, clientId: true },
  });

  await tx.salesLeadOwnershipEvent.create({
    data: {
      salesLeadId: lead.id,
      action: "ASSIGN",
      toOwnerId: input.ownerId,
      actorId: input.createdById,
      reason: "创建销售机会",
    },
  });
  await auditTx(tx, {
    userId: input.createdById,
    action: "CRM_SALES_LEAD_CREATE",
    targetType: "SalesLead",
    targetId: lead.id,
    detail: {
      clientId: lead.clientId,
      ownerId: input.ownerId,
      sourceId: input.sourceId ?? null,
    },
  });
  return lead;
}
