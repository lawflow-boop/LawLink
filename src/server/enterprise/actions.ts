import { Prisma } from "@prisma/client";
import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import {
  decryptEnterpriseUscc,
} from "@/lib/enterprise/contact-crypto";
import { prisma } from "@/lib/prisma";
import { auditTx } from "@/server/audit";
import {
  classifyEnterpriseQuery,
  MAX_ENTERPRISE_SEARCH_QUERY_LENGTH,
  searchEnterpriseArchives,
  type EnterpriseSearchDatabase,
  type EnterpriseSearchFilters,
  type EnterpriseSearchOptions,
  type EnterpriseSearchResult,
} from "@/server/enterprise/search";
import {
  requireEnterpriseSession,
  type EnterpriseSession,
} from "@/server/enterprise/access";

export const ENTERPRISE_SEARCH_PAGE_SIZE = 30;
const ENTERPRISE_SEARCH_FAILED = "企业档案检索失败";
const ENTERPRISE_IMPORT_BATCH_FAILED = "企业导入批次读取失败";
const ENTERPRISE_SEARCH_INPUT_INVALID = "企业档案查询条件无效";
const ENTERPRISE_IMPORT_BATCH_INPUT_INVALID = "企业导入批次参数无效";
const FILTER_MAX_LENGTH = 100;

const normalizedText = (max: number) =>
  z
    .string()
    .transform((value) => value.normalize("NFKC").trim())
    .pipe(z.string().max(max));

const searchInputSchema = z
  .object({
    query: normalizedText(MAX_ENTERPRISE_SEARCH_QUERY_LENGTH),
    page: z.literal(1).default(1),
    filters: z
      .object({
        status: normalizedText(FILTER_MAX_LENGTH).optional(),
        industry: normalizedText(FILTER_MAX_LENGTH).optional(),
        province: normalizedText(FILTER_MAX_LENGTH).optional(),
        city: normalizedText(FILTER_MAX_LENGTH).optional(),
        district: normalizedText(FILTER_MAX_LENGTH).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();

const nullableString = z.string().nullable();

const enterpriseSearchItemSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    unifiedSocialCreditCode: z.string(),
    legalRepresentative: nullableString,
    registrationStatus: nullableString,
    province: nullableString,
    city: nullableString,
    district: nullableString,
    industry: nullableString,
    maskedPrimaryPhone: nullableString,
    rank: z.number(),
    updatedAt: z.date(),
  })
  .strict();

const enterpriseSearchResponseSchema = z
  .object({
    items: z.array(enterpriseSearchItemSchema),
    total: z.number().int().nonnegative(),
    page: z.literal(1),
    pageSize: z.literal(ENTERPRISE_SEARCH_PAGE_SIZE),
    truncated: z.boolean(),
  })
  .strict();

export type EnterpriseSearchActionDatabase = {
  $transaction: <T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
};

export type EnterpriseSearchActionDeps = {
  requireEnterpriseSession?: (
    permission: "enterprise.read",
  ) => Promise<EnterpriseSession>;
  searchEnterpriseArchives?: (
    input: string,
    options: EnterpriseSearchOptions,
    db: EnterpriseSearchActionDatabase,
  ) => Promise<EnterpriseSearchResult[]>;
  db?: EnterpriseSearchActionDatabase;
  decryptUscc?: typeof decryptEnterpriseUscc;
  auditTx?: typeof auditTx;
};

export type SearchEnterprisesInput = z.input<typeof searchInputSchema>;
export type EnterpriseSearchItem = z.infer<typeof enterpriseSearchItemSchema>;
export type EnterpriseSearchResponse = z.infer<
  typeof enterpriseSearchResponseSchema
>;

function mappedFilters(
  filters: z.output<typeof searchInputSchema>["filters"],
): EnterpriseSearchFilters {
  return {
    registrationStatus: filters.status || undefined,
    industry: filters.industry || undefined,
    province: filters.province || undefined,
    city: filters.city || undefined,
    district: filters.district || undefined,
  };
}

function maskedValue(last4: string): string {
  return `***${last4}`;
}

export function enterpriseSearchResultLockQuery(
  ids: readonly string[],
): Prisma.Sql {
  return Prisma.sql`
    SELECT "id"
    FROM "EnterpriseArchive"
    WHERE "id" IN (${Prisma.join(ids)})
      AND "deletedAt" IS NULL
    ORDER BY "id"
    FOR SHARE
  `;
}

export async function searchEnterprises(
  input: SearchEnterprisesInput,
  deps: EnterpriseSearchActionDeps = {},
): Promise<EnterpriseSearchResponse> {
  const session = await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.read");
  const parsedResult = searchInputSchema.safeParse(input);
  if (!parsedResult.success) {
    throw new ActionError(ENTERPRISE_SEARCH_INPUT_INVALID);
  }
  const parsed = parsedResult.data;
  if (!parsed.query) {
    return enterpriseSearchResponseSchema.parse({
      items: [],
      total: 0,
      page: parsed.page,
      pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
      truncated: false,
    });
  }

  const db =
    deps.db ?? (prisma as unknown as EnterpriseSearchActionDatabase);
  const search =
    deps.searchEnterpriseArchives ??
    ((
      query: string,
      options: EnterpriseSearchOptions,
      searchDb: EnterpriseSearchActionDatabase,
    ) =>
      searchEnterpriseArchives(
        query,
        options,
        searchDb as unknown as EnterpriseSearchDatabase,
      ));
  const decryptUscc = deps.decryptUscc ?? decryptEnterpriseUscc;
  const writeAudit = deps.auditTx ?? auditTx;

  try {
    const results = await search(
      parsed.query,
      { filters: mappedFilters(parsed.filters) },
      db,
    );
    const truncated = results.length >= ENTERPRISE_SEARCH_PAGE_SIZE;
    const resultIds = [...new Set(results.map((result) => result.id))];
    if (resultIds.length === 0) {
      return enterpriseSearchResponseSchema.parse({
        items: [],
        total: 0,
        page: parsed.page,
        pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
        truncated,
      });
    }

    return await db.$transaction(async (tx) => {
      const lockRows = await tx.$queryRaw<Array<{ id: string }>>(
        enterpriseSearchResultLockQuery(resultIds),
      );
      const visibleIds = new Set(lockRows.map((row) => row.id));
      const visibleResults = results.filter((result) =>
        visibleIds.has(result.id),
      );
      if (visibleResults.length === 0) {
        return enterpriseSearchResponseSchema.parse({
          items: [],
          total: 0,
          page: parsed.page,
          pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
          truncated,
        });
      }

      const visibleIdList = visibleResults.map((result) => result.id);
      const archiveRows = await tx.enterpriseArchive.findMany({
        where: { id: { in: visibleIdList }, deletedAt: null },
        select: {
          id: true,
          unifiedSocialCreditCodeEncrypted: true,
        },
      });
      const phoneRows = await tx.enterprisePhone.findMany({
        where: { enterpriseId: { in: visibleIdList }, kind: "PRIMARY" },
        select: { enterpriseId: true, last4: true },
      });
      const archivesById = new Map(
        archiveRows.map((row) => [row.id, row]),
      );
      const primaryPhoneByEnterprise = new Map(
        phoneRows.map((row) => [row.enterpriseId, row.last4]),
      );
      const items = results.flatMap((result): EnterpriseSearchItem[] => {
        const archive = archivesById.get(result.id);
        if (!archive || !visibleIds.has(result.id)) return [];
        const last4 = primaryPhoneByEnterprise.get(result.id);
        return [{
          id: result.id,
          name: result.name,
          unifiedSocialCreditCode: decryptUscc(
            archive.unifiedSocialCreditCodeEncrypted,
          ),
          legalRepresentative: result.legalRepresentative,
          registrationStatus: result.registrationStatus,
          province: result.province,
          city: result.city,
          district: result.district,
          industry: result.industry,
          maskedPrimaryPhone: last4 ? maskedValue(last4) : null,
          rank: result.rank,
          updatedAt: result.updatedAt,
        }];
      });
      const response = enterpriseSearchResponseSchema.parse({
        items,
        total: items.length,
        page: parsed.page,
        pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
        truncated,
      });

      const classification = classifyEnterpriseQuery(parsed.query);
      const matchType =
        classification.kind === "USCC" || classification.kind === "PHONE"
          ? classification.kind
          : null;
      if (matchType && response.total === 1 && response.items.length === 1) {
        try {
          await writeAudit(tx, {
            userId: session.user.id,
            action: "ENTERPRISE_SEARCH_EXACT",
            targetType: "EnterpriseArchive",
            targetId: response.items[0].id,
            detail: { matchType },
          });
        } catch {
          throw new ActionError(ENTERPRISE_SEARCH_FAILED);
        }
      }
      return response;
    });
  } catch (error) {
    if (
      error instanceof ActionError &&
      error.message === ENTERPRISE_SEARCH_FAILED
    ) {
      throw error;
    }
    throw new ActionError(ENTERPRISE_SEARCH_FAILED);
  }
}

type EnterpriseImportBatchRow = {
  id: string;
  fileName: string;
  status: string;
  totalRows: number;
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  failedRows: number;
  errorSummary: unknown;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type EnterpriseImportBatchDatabase = {
  enterpriseImportBatch: {
    findMany: (args: {
      take: number;
      orderBy: Array<
        { createdAt: "desc" } | { id: "desc" }
      >;
      select: {
        id: true;
        fileName: true;
        status: true;
        totalRows: true;
        insertedRows: true;
        updatedRows: true;
        skippedRows: true;
        failedRows: true;
        errorSummary: true;
        startedAt: true;
        completedAt: true;
        createdAt: true;
        updatedAt: true;
      };
    }) => Promise<EnterpriseImportBatchRow[]>;
  };
};

export type ListEnterpriseImportBatchesDeps = {
  requireEnterpriseSession?: (
    permission: "enterprise.import",
  ) => Promise<EnterpriseSession>;
  db?: EnterpriseImportBatchDatabase;
  take?: number;
};

const enterpriseImportBatchSchema = z
  .object({
    id: z.string(),
    fileName: z.string(),
    status: z.string(),
    counts: z
      .object({
        total: z.number().int().nonnegative(),
        inserted: z.number().int().nonnegative(),
        updated: z.number().int().nonnegative(),
        skipped: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
      })
      .strict(),
    times: z
      .object({
        startedAt: z.date().nullable(),
        completedAt: z.date().nullable(),
        createdAt: z.date(),
        updatedAt: z.date(),
      })
      .strict(),
    errorSummary: z
      .object({
        present: z.boolean(),
        conflictCount: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export type EnterpriseImportBatchSummary = z.infer<
  typeof enterpriseImportBatchSchema
>;

function conflictCount(errorSummary: unknown): number {
  if (
    errorSummary &&
    typeof errorSummary === "object" &&
    "conflictCount" in errorSummary
  ) {
    const value = (errorSummary as { conflictCount?: unknown })
      .conflictCount;
    return typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0
      ? value
      : 0;
  }
  return 0;
}

export async function listEnterpriseImportBatches(
  deps: ListEnterpriseImportBatchesDeps = {},
): Promise<EnterpriseImportBatchSummary[]> {
  await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.import");
  const parsedTake = z
    .object({
      take: z.number().int().min(1).max(100).default(50),
    })
    .strict()
    .safeParse({ take: deps.take });
  if (!parsedTake.success) {
    throw new ActionError(ENTERPRISE_IMPORT_BATCH_INPUT_INVALID);
  }
  const { take } = parsedTake.data;
  const db =
    deps.db ?? (prisma as unknown as EnterpriseImportBatchDatabase);
  try {
    const rows = await db.enterpriseImportBatch.findMany({
      take,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        fileName: true,
        status: true,
        totalRows: true,
        insertedRows: true,
        updatedRows: true,
        skippedRows: true,
        failedRows: true,
        errorSummary: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return z.array(enterpriseImportBatchSchema).parse(
      rows.map((row) => ({
        id: row.id,
        fileName: row.fileName,
        status: row.status,
        counts: {
          total: row.totalRows,
          inserted: row.insertedRows,
          updated: row.updatedRows,
          skipped: row.skippedRows,
          failed: row.failedRows,
        },
        times: {
          startedAt: row.startedAt,
          completedAt: row.completedAt,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        },
        errorSummary: {
          present: row.errorSummary !== null,
          conflictCount: conflictCount(row.errorSummary),
        },
      })),
    );
  } catch {
    throw new ActionError(ENTERPRISE_IMPORT_BATCH_FAILED);
  }
}
