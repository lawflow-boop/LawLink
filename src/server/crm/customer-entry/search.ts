import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import { normalizeIdNumber } from "@/lib/clients/identity";
import { blindIdNumber } from "@/lib/clients/id-number-crypto";
import { requireCrmSession } from "@/lib/crm/session";
import { decryptEnterpriseUscc } from "@/lib/enterprise/contact-crypto";
import { prisma } from "@/lib/prisma";
import {
  ENTERPRISE_SEARCH_PAGE_SIZE,
  searchEnterprises,
  type EnterpriseSearchItem,
  type EnterpriseSearchResponse,
} from "@/server/enterprise/actions";
import {
  requireEnterpriseSession,
  type EnterpriseSession,
} from "@/server/enterprise/access";
import {
  resolveCustomerRelation,
  type CustomerRelation,
} from "@/server/crm/customer-entry/status";

const ENTERPRISE_NOT_FOUND = "企业档案不存在";
const ENTERPRISE_SEARCH_INPUT_INVALID = "企业检索条件无效";
const ENTERPRISE_SEARCH_FAILED = "企业档案检索失败";
const ENTERPRISE_PREVIEW_INPUT_INVALID = "企业档案编号无效";
const ENTERPRISE_PREVIEW_FAILED = "企业档案读取失败";
const MAX_QUERY_LENGTH = 100;

const searchInputSchema = z
  .object({
    query: z
      .string({
        required_error: ENTERPRISE_SEARCH_INPUT_INVALID,
        invalid_type_error: ENTERPRISE_SEARCH_INPUT_INVALID,
      })
      .transform((value) => value.normalize("NFKC").trim())
      .pipe(
        z
          .string()
          .max(MAX_QUERY_LENGTH, ENTERPRISE_SEARCH_INPUT_INVALID),
      ),
  })
  .strict();

const enterpriseIdSchema = z
  .string({
    required_error: ENTERPRISE_PREVIEW_INPUT_INVALID,
    invalid_type_error: ENTERPRISE_PREVIEW_INPUT_INVALID,
  })
  .transform((value) => value.normalize("NFKC").trim())
  .pipe(z.string().min(1).max(100, ENTERPRISE_PREVIEW_INPUT_INVALID));

const relationClientSelect = {
  id: true,
  enterpriseArchiveId: true,
  idType: true,
  idNumberBlind: true,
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

const previewEnterpriseSelect = {
  id: true,
  name: true,
  unifiedSocialCreditCodeEncrypted: true,
  legalRepresentative: true,
  registrationStatus: true,
  province: true,
  city: true,
  district: true,
  registeredAddress: true,
  industry: true,
  deletedAt: true,
  phones: {
    where: { kind: "PRIMARY" },
    select: { last4: true },
    orderBy: { id: "asc" },
    take: 1,
  },
} satisfies Prisma.EnterpriseArchiveSelect;

type RelationClientRow = Prisma.ClientGetPayload<{
  select: typeof relationClientSelect;
}>;

type PreviewEnterpriseRow = Prisma.EnterpriseArchiveGetPayload<{
  select: typeof previewEnterpriseSelect;
}>;

export type SalesCustomerSearchDatabase = Pick<
  PrismaClient,
  "client" | "enterpriseArchive"
>;

export type SalesCustomerSearchDeps = {
  requireCrmSession?: typeof requireCrmSession;
  requireEnterpriseSession?: (
    permission: "enterprise.read",
  ) => Promise<EnterpriseSession>;
  searchEnterprises?: typeof searchEnterprises;
  db?: SalesCustomerSearchDatabase;
  decryptUscc?: typeof decryptEnterpriseUscc;
};

export type SalesEnterpriseCandidate = EnterpriseSearchItem & {
  relation: CustomerRelation;
};

export type SalesEnterpriseSearchResult = Omit<
  EnterpriseSearchResponse,
  "items"
> & {
  items: SalesEnterpriseCandidate[];
};

export type SalesEnterprisePreview = {
  id: string;
  name: string;
  unifiedSocialCreditCode: string;
  legalRepresentative: string | null;
  registrationStatus: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  registeredAddress: string | null;
  industry: string | null;
  maskedPrimaryPhone: string | null;
  relation: CustomerRelation;
};

function emptySearchResult(): SalesEnterpriseSearchResult {
  return {
    items: [],
    total: 0,
    page: 1,
    pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
    atLimit: false,
  };
}

function requireSearchInput(input: { query: string }): string {
  const parsed = searchInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new ActionError(ENTERPRISE_SEARCH_INPUT_INVALID);
  }
  return parsed.data.query;
}

function requireEnterpriseId(id: string): string {
  const parsed = enterpriseIdSchema.safeParse(id);
  if (!parsed.success) {
    throw new ActionError(ENTERPRISE_PREVIEW_INPUT_INVALID);
  }
  return parsed.data;
}

async function loadRelationClients(
  db: SalesCustomerSearchDatabase,
  enterpriseIds: readonly string[],
  blindIndexes: readonly string[],
): Promise<RelationClientRow[]> {
  return db.client.findMany({
    where: {
      OR: [
        { enterpriseArchiveId: { in: [...enterpriseIds] } },
        {
          idType: "USCC",
          idNumberBlind: { in: [...blindIndexes] },
        },
      ],
    },
    select: relationClientSelect,
  });
}

function relationRowsForEnterprise(
  clients: readonly RelationClientRow[],
  enterpriseId: string,
  usccBlind: string,
): RelationClientRow[] {
  return clients.filter(
    (client) =>
      client.enterpriseArchiveId === enterpriseId ||
      (client.idType === "USCC" &&
        client.idNumberBlind === usccBlind),
  );
}

function safeSearchCandidate(
  item: EnterpriseSearchItem,
  relation: CustomerRelation,
): SalesEnterpriseCandidate {
  return {
    id: item.id,
    name: item.name,
    unifiedSocialCreditCode: item.unifiedSocialCreditCode,
    legalRepresentative: item.legalRepresentative,
    registrationStatus: item.registrationStatus,
    province: item.province,
    city: item.city,
    district: item.district,
    industry: item.industry,
    maskedPrimaryPhone: item.maskedPrimaryPhone,
    rank: item.rank,
    updatedAt: item.updatedAt,
    relation,
  };
}

function maskedPhone(last4: string | undefined): string | null {
  return last4 ? `***${last4}` : null;
}

function clientIdentityBlind(value: string): string {
  return blindIdNumber(normalizeIdNumber(value) ?? "");
}

export async function searchSalesEnterpriseCandidates(
  input: { query: string },
  deps: SalesCustomerSearchDeps = {},
): Promise<SalesEnterpriseSearchResult> {
  const { session } = await (
    deps.requireCrmSession ?? requireCrmSession
  )("crm.write");
  await (deps.requireEnterpriseSession ?? requireEnterpriseSession)(
    "enterprise.read",
  );

  const query = requireSearchInput(input);
  if ([...query].length < 2) {
    return emptySearchResult();
  }

  const db =
    deps.db ?? (prisma as unknown as SalesCustomerSearchDatabase);
  try {
    const response = await (
      deps.searchEnterprises ?? searchEnterprises
    )({
      query,
      page: 1,
    });
    if (response.items.length === 0) {
      return emptySearchResult();
    }

    const blindByEnterpriseId = new Map(
      response.items.map((item) => [
        item.id,
        clientIdentityBlind(item.unifiedSocialCreditCode),
      ]),
    );
    const clients = await loadRelationClients(
      db,
      response.items.map((item) => item.id),
      [...blindByEnterpriseId.values()],
    );
    const items = response.items.map((item) => {
      const usccBlind = blindByEnterpriseId.get(item.id)!;
      const relation = resolveCustomerRelation(
        relationRowsForEnterprise(clients, item.id, usccBlind),
        session.user.id,
      );
      return safeSearchCandidate(item, relation);
    });

    return {
      items,
      total: response.total,
      page: response.page,
      pageSize: response.pageSize,
      atLimit: response.atLimit,
    };
  } catch (error) {
    if (error instanceof ActionError) throw error;
    throw new ActionError(ENTERPRISE_SEARCH_FAILED);
  }
}

export async function previewSalesEnterpriseCandidate(
  enterpriseId: string,
  deps: SalesCustomerSearchDeps = {},
): Promise<SalesEnterprisePreview> {
  const { session } = await (
    deps.requireCrmSession ?? requireCrmSession
  )("crm.write");
  await (deps.requireEnterpriseSession ?? requireEnterpriseSession)(
    "enterprise.read",
  );
  const parsedId = requireEnterpriseId(enterpriseId);
  const db =
    deps.db ?? (prisma as unknown as SalesCustomerSearchDatabase);

  try {
    const row: PreviewEnterpriseRow | null =
      await db.enterpriseArchive.findFirst({
        where: { id: parsedId },
        select: previewEnterpriseSelect,
      });
    if (!row || row.deletedAt !== null) {
      throw new ActionError(ENTERPRISE_NOT_FOUND);
    }

    const unifiedSocialCreditCode = (
      deps.decryptUscc ?? decryptEnterpriseUscc
    )(row.unifiedSocialCreditCodeEncrypted);
    const clients = await loadRelationClients(
      db,
      [row.id],
      [clientIdentityBlind(unifiedSocialCreditCode)],
    );
    const relation = resolveCustomerRelation(
      clients,
      session.user.id,
    );

    return {
      id: row.id,
      name: row.name,
      unifiedSocialCreditCode,
      legalRepresentative: row.legalRepresentative,
      registrationStatus: row.registrationStatus,
      province: row.province,
      city: row.city,
      district: row.district,
      registeredAddress: row.registeredAddress,
      industry: row.industry,
      maskedPrimaryPhone: maskedPhone(row.phones[0]?.last4),
      relation,
    };
  } catch (error) {
    if (
      error instanceof ActionError &&
      error.message === ENTERPRISE_NOT_FOUND
    ) {
      throw error;
    }
    throw new ActionError(ENTERPRISE_PREVIEW_FAILED);
  }
}
