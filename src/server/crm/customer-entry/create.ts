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
  buildIndividualDuplicateCandidateIdsQuery,
  createIndividualIdentityMatcher,
  individualIdentityClientSelect,
  individualPhoneAliases,
  normalizeIndividualName,
  normalizeIndividualPhone,
} from "@/server/crm/customer-entry/individual-match";
import {
  resolveCustomerRelation,
  type CustomerRelation,
} from "@/server/crm/customer-entry/status";
import { customerRelationClientSelect } from "@/server/crm/customer-entry/selectors";

type RelationClient = Prisma.ClientGetPayload<{
  select: typeof customerRelationClientSelect;
}>;

type IndividualClient = Prisma.ClientGetPayload<{
  select: typeof individualIdentityClientSelect;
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

function strongIndividualDuplicateError() {
  return new ActionError(
    "姓名和手机号均匹配已有客户，请选择已有客户",
  );
}

function weakIndividualDuplicateError() {
  return new ActionError(
    "发现可能重复的客户，请确认是否仍按新客户创建",
  );
}

function weakIndividualOtherOpenError() {
  return new ActionError(
    "发现可能重复的客户已有其他销售跟进，请联系销售负责人处理",
  );
}

function individualSelectionError() {
  return new ActionError("所选客户不可用，请重新选择");
}

async function loadIndividualCandidates(
  tx: Prisma.TransactionClient,
  normalizedName: string,
  phoneAliases: readonly string[],
): Promise<IndividualClient[]> {
  const candidateRows = await tx.$queryRaw<Array<{ id: string }>>(
    buildIndividualDuplicateCandidateIdsQuery(
      { normalizedName, phoneAliases },
      { forShare: true },
    ),
  );
  const candidateIds = [
    ...new Set(candidateRows.map((row) => row.id)),
  ].sort();
  if (candidateIds.length === 0) {
    return [];
  }

  const rows = await tx.client.findMany({
    where: {
      id: { in: candidateIds },
      type: "INDIVIDUAL",
      deletedAt: null,
    },
    select: individualIdentityClientSelect,
    orderBy: { id: "asc" },
  });
  return rows.filter(
    (row) =>
      row.type === "INDIVIDUAL" && row.deletedAt === null,
  );
}

async function loadSelectedIndividualClient(
  tx: Prisma.TransactionClient,
  clientId: string,
  normalizedName: string,
  phoneAliases: readonly string[],
): Promise<IndividualClient> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"
    FROM "Client"
    WHERE "id" = ${clientId}
      AND "type" = 'INDIVIDUAL'::"ClientType"
      AND "deletedAt" IS NULL
    ORDER BY "id" ASC
    FOR SHARE
  `);
  if (locked.length === 0) {
    throw individualSelectionError();
  }

  const rows = await tx.client.findMany({
    where: {
      id: clientId,
      type: "INDIVIDUAL",
      deletedAt: null,
    },
    select: individualIdentityClientSelect,
  });
  const row = rows.find((candidate) => candidate.id === clientId);
  const identityMatch = row
    ? createIndividualIdentityMatcher(
        normalizedName,
        phoneAliases,
      )(row)
    : null;
  if (
    !row ||
    row.deletedAt !== null ||
    row.type !== "INDIVIDUAL" ||
    !identityMatch?.nameMatch ||
    !identityMatch.phoneMatch
  ) {
    throw individualSelectionError();
  }
  return row;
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
  getInternalCode: () => Promise<string>,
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
      const internalCode = await getInternalCode();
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

type IndividualCreateData = Extract<
  ReturnType<typeof salesCustomerCreateSchema.parse>,
  { kind: "INDIVIDUAL" }
>;

async function createIndividualInTransaction(
  tx: Prisma.TransactionClient,
  data: IndividualCreateData,
  userId: string,
  getInternalCode: () => Promise<string>,
  normalizedName: string,
  normalizedPhone: string,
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

  const customerName = data.name.trim();
  const phoneAliases = individualPhoneAliases(normalizedPhone);
  let clientId: string;
  let createdClient: boolean;

  if (data.existingClientId) {
    const client = await loadSelectedIndividualClient(
      tx,
      data.existingClientId,
      normalizedName,
      phoneAliases,
    );
    const relation = resolveCustomerRelation([client], userId);

    if (relation.status === "OWN_OPEN") {
      const contactUpdate = await updateOwnedOpenLeadContactSnapshot(
        tx,
        relation.leadId,
        userId,
        customerName,
        normalizedPhone,
      );
      await auditTx(tx, {
        userId,
        action: "CRM_CUSTOMER_REUSE",
        targetType: "Client",
        targetId: relation.clientId,
        detail: {
          customerKind: "INDIVIDUAL",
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

    if (relation.status === "OTHER_OPEN") {
      throw new ActionError(
        "该客户已有其他销售正在跟进，请刷新后重试",
      );
    }
    if (relation.status !== "REUSE") {
      throw individualSelectionError();
    }

    clientId = relation.clientId;
    createdClient = false;
  } else {
    const candidates = await loadIndividualCandidates(
      tx,
      normalizedName,
      phoneAliases,
    );
    const matcher = createIndividualIdentityMatcher(
      normalizedName,
      phoneAliases,
    );
    const matches = candidates.flatMap((client) => {
      const match = matcher(client);
      return match.matchStrength
        ? [{ client, matchStrength: match.matchStrength }]
        : [];
    });
    if (matches.some((match) => match.matchStrength === "STRONG")) {
      throw strongIndividualDuplicateError();
    }
    if (
      matches.some(
        ({ client, matchStrength }) =>
          matchStrength === "WEAK" &&
          resolveCustomerRelation([client], userId).status ===
            "OTHER_OPEN",
      )
    ) {
      throw weakIndividualOtherOpenError();
    }
    if (matches.length > 0 && !data.confirmPossibleDuplicate) {
      throw weakIndividualDuplicateError();
    }

    const internalCode = await getInternalCode();
    const client = await tx.client.create({
      data: {
        name: customerName,
        type: "INDIVIDUAL",
        phone: normalizedPhone,
        address: data.address || null,
        gender: data.gender || null,
        notes: data.notes || null,
        cooperationStatus: "POTENTIAL",
        internalCode,
      },
      select: { id: true },
    });
    clientId = client.id;
    createdClient = true;
  }

  await auditTx(tx, {
    userId,
    action: createdClient ? "CRM_CUSTOMER_CREATE" : "CRM_CUSTOMER_REUSE",
    targetType: "Client",
    targetId: clientId,
    detail: {
      customerKind: "INDIVIDUAL",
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
    contactName: customerName,
    contactPhone: normalizedPhone,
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
  let normalizedIndividual:
    | { name: string; phone: string }
    | undefined;
  if (data.kind === "ENTERPRISE") {
    await requireEnterpriseSession("enterprise.read");
  } else {
    const normalizedName = normalizeIndividualName(data.name);
    const normalizedPhone = normalizeIndividualPhone(data.phone);
    if (!normalizedName) {
      throw new ActionError("请填写客户姓名");
    }
    if (!normalizedPhone) {
      throw new ActionError("请填写有效手机号");
    }
    normalizedIndividual = {
      name: normalizedName,
      phone: normalizedPhone,
    };
  }

  let internalCode: string | undefined;
  const getInternalCode = async () => {
    // The code provider stays cached for transaction retries. A non-P2002
    // failure after allocation may still consume a code; rejected/reused
    // paths never invoke this provider.
    internalCode ??= await generateClientCode();
    return internalCode;
  };
  let result: OperationResult | undefined;
  for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    try {
      result = await prisma.$transaction((tx) => {
        if (data.kind === "ENTERPRISE") {
          return createEnterpriseInTransaction(
            tx,
            data,
            session.user.id,
            getInternalCode,
          );
        }
        if (!normalizedIndividual) {
          throw new ActionError("个人客户信息异常，请刷新后重试");
        }
        return createIndividualInTransaction(
          tx,
          data,
          session.user.id,
          getInternalCode,
          normalizedIndividual.name,
          normalizedIndividual.phone,
        );
      });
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
