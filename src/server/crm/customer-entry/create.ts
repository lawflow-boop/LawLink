import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import { blindIdNumber, sealIdNumber } from "@/lib/clients/id-number-crypto";
import { normalizeIdNumber } from "@/lib/clients/identity";
import { requireCrmSession } from "@/lib/crm/session";
import { decryptEnterpriseUscc } from "@/lib/enterprise/contact-crypto";
import { prisma } from "@/lib/prisma";
import { auditTx } from "@/server/audit";
import { generateClientCode } from "@/server/clients/code-generator";
import { requireEnterpriseSession } from "@/server/enterprise/access";
import {
  finishOperation,
  replayOrReserveOperation,
} from "@/server/crm/operation-receipt";
import { ensureClientSource } from "@/server/crm/sources";
import {
  salesCustomerCreateSchema,
  type SalesCustomerCreateInput,
} from "@/server/crm/customer-entry/schemas";
import {
  resolveCustomerRelation,
  type CustomerRelation,
} from "@/server/crm/customer-entry/status";

const relationClientSelect = {
  id: true,
  deletedAt: true,
  salesLeads: {
    where: { closedAt: null },
    select: {
      id: true,
      ownerId: true,
      closedAt: true,
    },
    take: 1,
  },
} satisfies Prisma.ClientSelect;

type RelationClient = Prisma.ClientGetPayload<{
  select: typeof relationClientSelect;
}>;

type LockedEnterprise = {
  id: string;
  name: string;
  unifiedSocialCreditCodeEncrypted: string;
  legalRepresentative: string | null;
  registeredAddress: string | null;
  industry: string | null;
  deletedAt: Date | null;
};

type OperationResult = {
  ok: true;
  createdClient: boolean;
  createdLead: boolean;
  clientId: string;
  leadId: string;
};

const MAX_TRANSACTION_ATTEMPTS = 2;

type CrmCustomerEntryActionError = ActionError & {
  code: "CRM_CUSTOMER_INACTIVE";
};

function inactiveCustomerError(): CrmCustomerEntryActionError {
  const error = new ActionError(
    "该企业客户档案当前不可用，请联系管理员处理",
  ) as CrmCustomerEntryActionError;
  Object.defineProperty(error, "code", {
    value: "CRM_CUSTOMER_INACTIVE",
    enumerable: true,
    configurable: false,
    writable: false,
  });
  return error;
}

const operationResultSchema = z
  .object({
    ok: z.literal(true),
    createdClient: z.boolean(),
    createdLead: z.boolean(),
    clientId: z.string().cuid(),
    leadId: z.string().cuid(),
  })
  .strict();

function parseOperationResult(value: unknown): OperationResult {
  const parsed = operationResultSchema.safeParse(value);
  if (!parsed.success) {
    throw new ActionError("操作结果异常，请刷新后重试");
  }
  return parsed.data;
}

function isUniqueConstraintError(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

async function createEnterpriseInTransaction(
  tx: Prisma.TransactionClient,
  data: Extract<
    ReturnType<typeof salesCustomerCreateSchema.parse>,
    { kind: "ENTERPRISE" }
  >,
  userId: string,
  internalCode: string,
): Promise<OperationResult> {
  const operation = await replayOrReserveOperation(tx, {
    operationId: data.operationId,
    actorId: userId,
    action: "CRM_CUSTOMER_CREATE",
    targetId: data.operationId,
    payload: data,
  });
  if (operation.replay) {
    return parseOperationResult(operation.result);
  }

  const enterprises = await tx.$queryRaw<LockedEnterprise[]>(Prisma.sql`
    SELECT "id", "name", "unifiedSocialCreditCodeEncrypted",
           "legalRepresentative", "registeredAddress", "industry",
           "deletedAt"
    FROM "EnterpriseArchive"
    WHERE "id" = ${data.enterpriseArchiveId}
    FOR UPDATE
  `);
  const enterprise = enterprises[0];
  if (!enterprise || enterprise.deletedAt !== null) {
    throw new ActionError("企业档案不存在或已删除，请重新检索");
  }

  const normalizedUscc = normalizeIdNumber(
    decryptEnterpriseUscc(enterprise.unifiedSocialCreditCodeEncrypted),
  );
  if (!normalizedUscc) {
    throw new ActionError("企业统一社会信用代码无效，请联系管理员");
  }
  const usccBlind = blindIdNumber(normalizedUscc);
  const clients: RelationClient[] = await tx.client.findMany({
    where: {
      OR: [
        { enterpriseArchiveId: enterprise.id },
        { idType: "USCC", idNumberBlind: usccBlind },
      ],
    },
    select: relationClientSelect,
  });
  const relation: CustomerRelation = resolveCustomerRelation(clients, userId);

  let clientId: string;
  let createdClient: boolean;
  switch (relation.status) {
    case "OWN_OPEN": {
      await auditTx(tx, {
        userId,
        action: "CRM_CUSTOMER_REUSE",
        targetType: "Client",
        targetId: relation.clientId,
        detail: {
          enterpriseArchiveId: enterprise.id,
          createdClient: false,
          createdLead: false,
        },
      });
      const result: OperationResult = {
        ok: true,
        createdClient: false,
        createdLead: false,
        clientId: relation.clientId,
        leadId: relation.leadId,
      };
      await finishOperation(tx, userId, data.operationId, result);
      return result;
    }
    case "OTHER_OPEN":
      throw new ActionError(
        "该客户已有其他销售正在跟进，请刷新后重试",
      );
    case "MULTIPLE_CLIENTS":
      throw new ActionError(
        "该企业存在多个有效客户档案，请联系管理员合并后重试",
      );
    case "INACTIVE":
      throw inactiveCustomerError();
    case "REUSE":
      clientId = relation.clientId;
      createdClient = false;
      await auditTx(tx, {
        userId,
        action: "CRM_CUSTOMER_REUSE",
        targetType: "Client",
        targetId: clientId,
        detail: {
          enterpriseArchiveId: enterprise.id,
          createdClient: false,
        },
      });
      break;
    case "NEW": {
      const client = await tx.client.create({
        data: {
          name: enterprise.name,
          type: "COMPANY",
          idType: "USCC",
          ...sealIdNumber(normalizedUscc),
          enterpriseArchiveId: enterprise.id,
          legalRep: enterprise.legalRepresentative,
          address: enterprise.registeredAddress,
          industry: enterprise.industry,
          phone: data.contactPhone || null,
          cooperationStatus: "POTENTIAL",
          internalCode,
        },
        select: { id: true },
      });
      clientId = client.id;
      createdClient = true;
      await auditTx(tx, {
        userId,
        action: "CRM_CUSTOMER_CREATE",
        targetType: "Client",
        targetId: clientId,
        detail: {
          enterpriseArchiveId: enterprise.id,
          createdClient: true,
        },
      });
      break;
    }
  }

  const source = data.lead.sourceName
    ? await ensureClientSource(data.lead.sourceName, userId, tx)
    : null;
  const lead = await tx.salesLead.create({
    data: {
      clientId,
      title: data.lead.title,
      summary: data.lead.summary || null,
      sourceId: source?.id ?? null,
      ownerId: userId,
      createdById: userId,
      stage: "NEW",
      intentLevel: data.lead.intentLevel ?? null,
      ownerAssignedAt: new Date(),
      firstFollowUpDueAt: null,
      nextFollowUpAt: data.lead.nextFollowUpAt ?? null,
      poolStatus: "OWNED",
      poolEnteredAt: null,
    },
    select: { id: true, clientId: true },
  });
  await tx.salesLeadOwnershipEvent.create({
    data: {
      salesLeadId: lead.id,
      action: "ASSIGN",
      toOwnerId: userId,
      actorId: userId,
      reason: "创建销售机会",
    },
  });
  await auditTx(tx, {
    userId,
    action: "CRM_SALES_LEAD_CREATE",
    targetType: "SalesLead",
    targetId: lead.id,
    detail: {
      clientId: lead.clientId,
      enterpriseArchiveId: enterprise.id,
    },
  });

  const result: OperationResult = {
    ok: true,
    createdClient,
    createdLead: true,
    clientId,
    leadId: lead.id,
  };
  await finishOperation(tx, userId, data.operationId, result);
  return result;
}

export async function createSalesCustomerWithLead(
  input: SalesCustomerCreateInput,
): Promise<OperationResult> {
  const { session } = await requireCrmSession("crm.write");
  const data = salesCustomerCreateSchema.parse(input);
  if (data.kind !== "ENTERPRISE") {
    throw new ActionError("暂不支持个人客户快捷建档");
  }

  await requireEnterpriseSession("enterprise.read");
  const internalCode = await generateClientCode();
  let result: OperationResult | undefined;
  for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    try {
      result = await prisma.$transaction((tx) =>
        createEnterpriseInTransaction(
          tx,
          data,
          session.user.id,
          internalCode,
        ),
      );
      break;
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
      if (attempt === MAX_TRANSACTION_ATTEMPTS - 1) {
        throw new ActionError(
          "客户或销售机会正在被其他操作更新，请刷新后重试",
        );
      }
    }
  }
  if (!result) {
    throw new ActionError("客户建档未完成，请刷新后重试");
  }

  revalidatePath("/crm");
  revalidatePath("/crm/leads");
  revalidatePath("/clients");
  return result;
}
