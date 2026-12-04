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
import { createSalesLeadCore } from "@/server/crm/leads-core";
import {
  salesCustomerCreateSchema,
  type SalesCustomerCreateInput,
} from "@/server/crm/customer-entry/schemas";
import {
  resolveCustomerRelation,
  type CustomerRelation,
} from "@/server/crm/customer-entry/status";
import { customerRelationClientSelect } from "@/server/crm/customer-entry/selectors";

type RelationClient = Prisma.ClientGetPayload<{
  select: typeof customerRelationClientSelect;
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

type CrmCustomerEntryErrorCode =
  | "CRM_CUSTOMER_INACTIVE"
  | "CRM_CUSTOMER_CREATE_CONFLICT"
  | "CRM_CUSTOMER_CREATE_RETRY_EXHAUSTED";

class CrmCustomerEntryActionError extends ActionError {
  readonly code: CrmCustomerEntryErrorCode;

  constructor(code: CrmCustomerEntryErrorCode, message: string) {
    super(message);
    this.name = "CrmCustomerEntryActionError";
    this.code = code;
  }
}

function inactiveCustomerError() {
  return new CrmCustomerEntryActionError(
    "CRM_CUSTOMER_INACTIVE",
    "该企业客户档案当前不可用，请联系管理员处理",
  );
}

function createConflictError() {
  return new CrmCustomerEntryActionError(
    "CRM_CUSTOMER_CREATE_CONFLICT",
    "客户建档发生数据冲突，请刷新后重试",
  );
}

function retryExhaustedError() {
  return new CrmCustomerEntryActionError(
    "CRM_CUSTOMER_CREATE_RETRY_EXHAUSTED",
    "客户或销售机会正在并发创建，请稍后重试",
  );
}

type LeadContactUpdateData = {
  contactName?: string;
  contactPhone?: string;
};

function leadContactUpdateData(
  contactName: string | undefined,
  contactPhone: string | undefined,
) {
  const data: LeadContactUpdateData = {};
  const fields: Array<keyof LeadContactUpdateData> = [];
  const name = contactName?.trim() ?? "";
  const phone = contactPhone?.trim() ?? "";
  if (name) {
    data.contactName = name;
    fields.push("contactName");
  }
  if (phone) {
    data.contactPhone = phone;
    fields.push("contactPhone");
  }
  return { data, fields };
}

async function updateOwnedOpenLeadContactSnapshot(
  tx: Prisma.TransactionClient,
  leadId: string,
  userId: string,
  contactName: string | undefined,
  contactPhone: string | undefined,
) {
  const update = leadContactUpdateData(contactName, contactPhone);
  const leads = await tx.$queryRaw<
    Array<{
      id: string;
      ownerId: string | null;
      closedAt: Date | null;
    }>
  >(Prisma.sql`
    SELECT "id", "ownerId", "closedAt"
    FROM "SalesLead"
    WHERE "id" = ${leadId}
    FOR UPDATE
  `);
  const lead = leads[0];
  if (!lead || lead.closedAt !== null || lead.ownerId !== userId) {
    throw new ActionError(
      "该客户已有其他销售正在跟进，请刷新后重试",
    );
  }
  if (update.fields.length === 0) {
    return { updated: false, fields: update.fields };
  }

  await tx.salesLead.update({
    where: { id: leadId },
    data: update.data,
  });
  return { updated: true, fields: update.fields };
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

type RetryableUniqueConflict =
  | "operation-receipt"
  | "client-uscc"
  | "open-sales-lead";

const retryableUniqueIndexes = {
  "operation-receipt": "CrmOperationReceipt_actorId_operationId_key",
  "client-uscc": "Client_idType_idNumberBlind_active_key",
  "open-sales-lead": "SalesLead_one_open_per_client",
} as const;

function uniqueTargetValues(error: Prisma.PrismaClientKnownRequestError) {
  const meta = error.meta as Record<string, unknown> | undefined;
  const target = meta?.target;
  const values =
    typeof target === "string"
      ? [target]
      : Array.isArray(target)
        ? target.filter((value): value is string => typeof value === "string")
        : [];
  if (
    typeof meta?.constraint === "string" &&
    !values.includes(meta.constraint)
  ) {
    values.push(meta.constraint);
  }
  return values;
}

function hasExactFields(
  values: readonly string[],
  expected: readonly string[],
) {
  return (
    values.length === expected.length &&
    expected.every((field) => values.includes(field))
  );
}

function matchesModel(
  error: Prisma.PrismaClientKnownRequestError,
  modelName: string,
) {
  const metaModel = (error.meta as Record<string, unknown> | undefined)
    ?.modelName;
  return (
    metaModel === undefined ||
    (typeof metaModel === "string" && metaModel === modelName)
  );
}

function retryableUniqueConflict(
  error: Prisma.PrismaClientKnownRequestError,
): RetryableUniqueConflict | null {
  const values = uniqueTargetValues(error);
  if (values.includes(retryableUniqueIndexes["operation-receipt"])) {
    return "operation-receipt";
  }
  if (values.includes(retryableUniqueIndexes["client-uscc"])) {
    return "client-uscc";
  }
  if (values.includes(retryableUniqueIndexes["open-sales-lead"])) {
    return "open-sales-lead";
  }
  if (
    hasExactFields(values, ["actorId", "operationId"]) &&
    matchesModel(error, "CrmOperationReceipt")
  ) {
    return "operation-receipt";
  }
  if (
    hasExactFields(values, ["idType", "idNumberBlind"]) &&
    matchesModel(error, "Client")
  ) {
    return "client-uscc";
  }
  if (
    hasExactFields(values, ["clientId"]) &&
    matchesModel(error, "SalesLead")
  ) {
    return "open-sales-lead";
  }
  return null;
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
  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"
    FROM "Client"
    WHERE (
      "enterpriseArchiveId" = ${enterprise.id}
      OR (
        "idType" = 'USCC'::"ClientIdType"
        AND "idNumberBlind" = ${usccBlind}
      )
    )
    ORDER BY "id" ASC
    FOR SHARE
  `);
  const clients: RelationClient[] = await tx.client.findMany({
    where: {
      OR: [
        { enterpriseArchiveId: enterprise.id },
        { idType: "USCC", idNumberBlind: usccBlind },
      ],
    },
    select: customerRelationClientSelect,
  });
  const relation: CustomerRelation = resolveCustomerRelation(clients, userId);

  let clientId: string;
  let createdClient: boolean;
  switch (relation.status) {
    case "OWN_OPEN": {
      const contactUpdate = await updateOwnedOpenLeadContactSnapshot(
        tx,
        relation.leadId,
        userId,
        data.contactName,
        data.contactPhone,
      );
      await auditTx(tx, {
        userId,
        action: "CRM_CUSTOMER_REUSE",
        targetType: "Client",
        targetId: relation.clientId,
        detail: {
          enterpriseArchiveId: enterprise.id,
          leadId: relation.leadId,
          createdClient: false,
          createdLead: false,
          leadContactUpdated: contactUpdate.updated,
          contactUpdatedFields: contactUpdate.fields,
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
      break;
    }
  }

  await auditTx(tx, {
    userId,
    action: createdClient ? "CRM_CUSTOMER_CREATE" : "CRM_CUSTOMER_REUSE",
    targetType: "Client",
    targetId: clientId,
    detail: {
      enterpriseArchiveId: enterprise.id,
      createdClient,
    },
  });

  const source = data.lead.sourceName
    ? await ensureClientSource(data.lead.sourceName, userId, tx)
    : null;
  const lead = await createSalesLeadCore(tx, {
    clientId,
    title: data.lead.title,
    summary: data.lead.summary,
    contactName: data.contactName,
    contactPhone: data.contactPhone,
    sourceId: source?.id,
    ownerId: userId,
    createdById: userId,
    stage: "NEW",
    intentLevel: data.lead.intentLevel,
    nextFollowUpAt: data.lead.nextFollowUpAt,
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
      if (!retryableUniqueConflict(error)) {
        throw createConflictError();
      }
      if (attempt === MAX_TRANSACTION_ATTEMPTS - 1) {
        throw retryExhaustedError();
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
