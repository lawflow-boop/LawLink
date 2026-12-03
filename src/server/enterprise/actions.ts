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
export const ENTERPRISE_SEARCH_SNAPSHOT_TIMEOUT_MS = 5_000;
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
    atLimit: z.boolean(),
  })
  .strict();

export type EnterpriseSearchActionDatabase = {
  $transaction: <T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: {
      isolationLevel?: Prisma.TransactionIsolationLevel;
      timeout?: number;
    },
  ) => Promise<T>;
};

export type EnterpriseSearchActionDeps = {
  requireEnterpriseSession?: (
    permission: "enterprise.read",
  ) => Promise<EnterpriseSession>;
  searchEnterpriseArchives?: (
    input: string,
    options: EnterpriseSearchOptions,
    db: EnterpriseSearchDatabase,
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

function searchDatabaseFromTransaction(
  tx: Prisma.TransactionClient,
): EnterpriseSearchDatabase {
  const flatTransaction = async <T>(
    callback: (client: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> => callback(tx);
  return {
    enterpriseArchive: tx.enterpriseArchive,
    enterpriseIdentifier: tx.enterpriseIdentifier,
    enterprisePhone: tx.enterprisePhone,
    enterpriseEmail: tx.enterpriseEmail,
    $queryRaw: tx.$queryRaw.bind(tx),
    $transaction: flatTransaction as EnterpriseSearchDatabase["$transaction"],
  };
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
  if (Array.from(parsed.query).length < 2) {
    return enterpriseSearchResponseSchema.parse({
      items: [],
      total: 0,
      page: parsed.page,
      pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
      atLimit: false,
    });
  }

  const db =
    deps.db ?? (prisma as unknown as EnterpriseSearchActionDatabase);
  const search =
    deps.searchEnterpriseArchives ?? searchEnterpriseArchives;
  const decryptUscc = deps.decryptUscc ?? decryptEnterpriseUscc;
  const writeAudit = deps.auditTx ?? auditTx;

  try {
    return await db.$transaction(async (tx) => {
      const results = await search(
        parsed.query,
        { filters: mappedFilters(parsed.filters) },
        searchDatabaseFromTransaction(tx),
      );
      const atLimit = results.length >= ENTERPRISE_SEARCH_PAGE_SIZE;
      const resultIds = [...new Set(results.map((result) => result.id))];
      if (resultIds.length === 0) {
        return enterpriseSearchResponseSchema.parse({
          items: [],
          total: 0,
          page: parsed.page,
          pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
          atLimit,
        });
      }
      const rankById = new Map(
        results.map((result) => [result.id, result.rank]),
      );
      const archiveRows = await tx.enterpriseArchive.findMany({
        where: { id: { in: resultIds }, deletedAt: null },
        select: {
          id: true,
          name: true,
          unifiedSocialCreditCodeEncrypted: true,
          legalRepresentative: true,
          registrationStatus: true,
          province: true,
          city: true,
          district: true,
          industry: true,
          updatedAt: true,
          deletedAt: true,
        },
      });
      const visibleArchives = archiveRows.filter(
        (row) => row.deletedAt === null,
      );
      if (visibleArchives.length === 0) {
        return enterpriseSearchResponseSchema.parse({
          items: [],
          total: 0,
          page: parsed.page,
          pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
          atLimit,
        });
      }
      const visibleIds = new Set(visibleArchives.map((row) => row.id));
      const visibleIdList = results
        .map((result) => result.id)
        .filter((id) => visibleIds.has(id));
      const phoneRows = await tx.enterprisePhone.findMany({
        where: { enterpriseId: { in: visibleIdList }, kind: "PRIMARY" },
        select: { enterpriseId: true, last4: true },
      });
      const archivesById = new Map(
        visibleArchives.map((row) => [row.id, row]),
      );
      const primaryPhoneByEnterprise = new Map(
        phoneRows.map((row) => [row.enterpriseId, row.last4]),
      );
      const items = visibleIdList.flatMap((id): EnterpriseSearchItem[] => {
        const archive = archivesById.get(id);
        const rank = rankById.get(id);
        if (!archive || rank === undefined) return [];
        const last4 = primaryPhoneByEnterprise.get(id);
        return [{
          id,
          name: archive.name,
          unifiedSocialCreditCode: decryptUscc(
            archive.unifiedSocialCreditCodeEncrypted,
          ),
          legalRepresentative: archive.legalRepresentative,
          registrationStatus: archive.registrationStatus,
          province: archive.province,
          city: archive.city,
          district: archive.district,
          industry: archive.industry,
          maskedPrimaryPhone: last4 ? maskedValue(last4) : null,
          rank,
          updatedAt: archive.updatedAt,
        }];
      });
      const response = enterpriseSearchResponseSchema.parse({
        items,
        total: items.length,
        page: parsed.page,
        pageSize: ENTERPRISE_SEARCH_PAGE_SIZE,
        atLimit,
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
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: ENTERPRISE_SEARCH_SNAPSHOT_TIMEOUT_MS,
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

type EnterpriseImportBatchStatusRow = EnterpriseImportBatchRow;

export type EnterpriseImportBatchStatusDatabase = {
  enterpriseImportBatch: {
    findUnique: (args: {
      where: { id: string };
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
    }) => Promise<EnterpriseImportBatchStatusRow | null>;
  };
};

export type ListEnterpriseImportBatchesDeps = {
  requireEnterpriseSession?: (
    permission: "enterprise.import",
  ) => Promise<EnterpriseSession>;
  db?: EnterpriseImportBatchDatabase;
  take?: number;
};

export type EnterpriseImportBatchStatusSummary = {
  batchId: string;
  status: string;
  fileName: string;
  totalRows: number;
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  failedRows: number;
  startedAt: Date | null;
  completedAt: Date | null;
  issues: Array<{
    row: number;
    column: number | null;
    header: string | null;
    reason: string;
  }>;
  issueCount: number;
  conflictCount: number;
  infrastructureFailure: boolean;
  reused: boolean;
};

export type EnterpriseImportBatchStatusDeps = {
  requireEnterpriseSession?: (
    permission: "enterprise.import",
  ) => Promise<EnterpriseSession>;
  db?: EnterpriseImportBatchStatusDatabase;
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

const safeImportIssueSchema = z
  .object({
    row: z.number().int().nonnegative(),
    column: z.number().int().positive().nullable(),
    header: z.string().nullable(),
    reason: z.string(),
  });

function safeImportIssues(errorSummary: unknown) {
  if (
    !errorSummary ||
    typeof errorSummary !== "object" ||
    !("issues" in errorSummary)
  ) {
    return { issues: [], issueCount: 0 };
  }
  const source = errorSummary as {
    issues?: unknown;
    issueCount?: unknown;
  };
  const issues = Array.isArray(source.issues)
    ? source.issues.flatMap((issue) => {
        const parsed = safeImportIssueSchema.safeParse(issue);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const issueCount =
    typeof source.issueCount === "number" &&
    Number.isInteger(source.issueCount) &&
    source.issueCount >= 0
      ? source.issueCount
      : issues.length;
  return { issues, issueCount };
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

export async function getEnterpriseImportBatchStatus(
  input: { batchId: string },
  deps: EnterpriseImportBatchStatusDeps = {},
): Promise<EnterpriseImportBatchStatusSummary | null> {
  await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.import");
  const parsed = z
    .object({
      batchId: z
        .string()
        .transform((value) => value.normalize("NFKC").trim())
        .pipe(z.string().min(1).max(100)),
    })
    .strict()
    .safeParse(input);
  if (!parsed.success) {
    throw new ActionError(ENTERPRISE_IMPORT_BATCH_INPUT_INVALID);
  }

  const db =
    deps.db ??
    (prisma as unknown as EnterpriseImportBatchStatusDatabase);
  try {
    const row = await db.enterpriseImportBatch.findUnique({
      where: { id: parsed.data.batchId },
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
    if (!row) return null;
    const issueSummary = safeImportIssues(row.errorSummary);
    const infrastructureFailure =
      row.errorSummary &&
      typeof row.errorSummary === "object" &&
      "infrastructureFailure" in row.errorSummary &&
      typeof (row.errorSummary as { infrastructureFailure?: unknown })
        .infrastructureFailure === "boolean"
        ? (row.errorSummary as { infrastructureFailure: boolean })
            .infrastructureFailure
        : row.status === "FAILED";
    return {
      batchId: row.id,
      status: row.status,
      fileName: row.fileName,
      totalRows: row.totalRows,
      insertedRows: row.insertedRows,
      updatedRows: row.updatedRows,
      skippedRows: row.skippedRows,
      failedRows: row.failedRows,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      ...issueSummary,
      conflictCount: conflictCount(row.errorSummary),
      infrastructureFailure,
      reused: false,
    };
  } catch {
    throw new ActionError(ENTERPRISE_IMPORT_BATCH_FAILED);
  }
}
