import { Prisma, type PrismaClient } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import {
  blindEnterpriseContact,
  blindEnterpriseIdentifier,
  blindEnterpriseUscc,
  MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH,
  normalizeEnterpriseEmail,
  normalizeEnterpriseIdentifierValue,
  normalizeEnterpriseUscc,
  requireEnterpriseIdentifierLabel,
  type EnterpriseContactType,
  type EnterpriseIdentifierType,
} from "@/lib/enterprise/contact-crypto";
import {
  normalizeEnterpriseName,
  normalizeEnterprisePhone,
} from "@/lib/enterprise/normalize";

export type EnterpriseQueryClassification =
  | {
      kind: "USCC" | "PHONE" | "EMAIL" | "IDENTIFIER" | "TEXT";
      normalized: string;
    }
  | {
      kind: "EMPTY" | "TOO_SHORT";
      normalized: string;
    };

export type EnterpriseSearchCandidate = {
  id: string;
  rank: number;
};

export type EnterpriseSearchFilters = {
  registrationStatus?: string;
  industry?: string;
  province?: string;
  city?: string;
  district?: string;
};

export type EnterpriseSearchOptions = {
  filters?: EnterpriseSearchFilters;
  identifierType?: EnterpriseIdentifierType;
  identifierLabel?: string | null;
};

export type EnterpriseSearchResult = {
  id: string;
  name: string;
  unifiedSocialCreditCodeLast4: string;
  legalRepresentative: string | null;
  registrationStatus: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  industry: string | null;
  updatedAt: Date;
  rank: number;
};

export type EnterpriseSearchDatabase = Pick<
  PrismaClient,
  | "enterpriseArchive"
  | "enterpriseIdentifier"
  | "enterprisePhone"
  | "enterpriseEmail"
  | "$queryRaw"
  | "$transaction"
>;

export const ENTERPRISE_SEARCH_RESULT_LIMIT = 30;
export const ENTERPRISE_FUZZY_CANDIDATE_LIMIT = 50;
export const ENTERPRISE_CANDIDATE_BRANCH_LIMIT = 50;
export const MAX_ENTERPRISE_SEARCH_QUERY_LENGTH = 200;
export const ENTERPRISE_NAME_SIMILARITY_THRESHOLD = 0.22;
export const LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD = 0.35;
export const LEGAL_REPRESENTATIVE_RANK_MAX = 400;
export const TWO_CHARACTER_SEARCH_STATEMENT_TIMEOUT_MS = 2_000;
export const TWO_CHARACTER_SEARCH_TRANSACTION_TIMEOUT_MS = 2_500;
export { MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH };
const STANDARD_IDENTIFIER_TYPES: readonly EnterpriseIdentifierType[] = [
  "TAXPAYER_ID",
  "REGISTRATION_NUMBER",
  "ORGANIZATION_CODE",
];
const SEARCH_FAILED_MESSAGE = "企业档案检索失败";

type EnterpriseSummary = Omit<EnterpriseSearchResult, "rank">;
type EnterpriseSummaryRow = {
  enterprise: EnterpriseSummary;
};
type FuzzySearchRow = EnterpriseSummary & {
  score: number | Prisma.Decimal;
};
type LegalCandidateRow = EnterpriseSummary & {
  similarity: number | Prisma.Decimal;
};

const enterpriseSummarySelect = {
  id: true,
  name: true,
  unifiedSocialCreditCodeLast4: true,
  legalRepresentative: true,
  registrationStatus: true,
  province: true,
  city: true,
  district: true,
  industry: true,
  updatedAt: true,
} satisfies Prisma.EnterpriseArchiveSelect;

const usccSummarySelect = {
  ...enterpriseSummarySelect,
  deletedAt: true,
} satisfies Prisma.EnterpriseArchiveSelect;

export function boundEnterpriseSearchQuery(input: string): string {
  const normalized = input.normalize("NFKC").trim();
  return [...normalized]
    .slice(0, MAX_ENTERPRISE_SEARCH_QUERY_LENGTH)
    .join("");
}

export function escapeEnterpriseLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function legalRepresentativeRank(similarity: number): number {
  return similarity >= LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD
    ? LEGAL_REPRESENTATIVE_RANK_MAX * similarity
    : 0;
}

export function legalRepresentativeFallbackRank(similarity: number): number {
  return LEGAL_REPRESENTATIVE_RANK_MAX * Math.max(0, similarity);
}

export function classifyEnterpriseQuery(
  input: string,
): EnterpriseQueryClassification {
  const value = boundEnterpriseSearchQuery(input);
  if (!value) return { kind: "EMPTY", normalized: "" };

  const uscc = normalizeEnterpriseUscc(value);
  if (uscc) return { kind: "USCC", normalized: uscc };

  const phone = normalizeEnterprisePhone(value);
  if (phone) return { kind: "PHONE", normalized: phone };

  const email = normalizeEnterpriseEmail(value);
  if (email) return { kind: "EMAIL", normalized: email };

  const identifier = normalizeEnterpriseIdentifierValue(value);
  const identifierShape = value.replace(/[\s-]+/g, "").toUpperCase();
  if (
    identifier &&
    /\d/.test(identifierShape) &&
    /^[0-9A-Z]+$/.test(identifierShape)
  ) {
    return { kind: "IDENTIFIER", normalized: identifier };
  }

  const normalized = normalizeEnterpriseName(value) ?? "";
  if (!normalized) return { kind: "EMPTY", normalized: "" };
  if ([...normalized].length < 2) {
    return { kind: "TOO_SHORT", normalized };
  }
  return { kind: "TEXT", normalized };
}

export function mergeEnterpriseSearchResults<
  T extends EnterpriseSearchCandidate,
>(results: readonly T[]): T[] {
  const byId = new Map<string, { item: T; order: number }>();

  for (const [order, item] of results.entries()) {
    const current = byId.get(item.id);
    if (!current || item.rank > current.item.rank) {
      byId.set(item.id, { item, order: current?.order ?? order });
    }
  }

  return [...byId.values()]
    .sort((left, right) => right.item.rank - left.item.rank || left.order - right.order)
    .slice(0, ENTERPRISE_SEARCH_RESULT_LIMIT)
    .map(({ item }) => item);
}

function normalizedFilterValue(value: string | undefined): string | null {
  const normalized = value?.normalize("NFKC").trim();
  return normalized ? [...normalized].slice(0, 100).join("") : null;
}

function enterpriseFilterWhere(
  filters: EnterpriseSearchFilters = {},
): Prisma.EnterpriseArchiveWhereInput {
  const where: Prisma.EnterpriseArchiveWhereInput = { deletedAt: null };
  const fields = [
    "registrationStatus",
    "industry",
    "province",
    "city",
    "district",
  ] as const;

  for (const field of fields) {
    const value = normalizedFilterValue(filters[field]);
    if (value) where[field] = value;
  }
  return where;
}

function hasEnterpriseSearchFilters(
  filters: EnterpriseSearchFilters = {},
): boolean {
  return [
    filters.registrationStatus,
    filters.industry,
    filters.province,
    filters.city,
    filters.district,
  ].some((value) => Boolean(normalizedFilterValue(value)));
}

function filterSql(filters: EnterpriseSearchFilters = {}): Prisma.Sql {
  const clauses: Prisma.Sql[] = [];
  const fields = [
    ["registrationStatus", '"registrationStatus"'],
    ["industry", '"industry"'],
    ["province", '"province"'],
    ["city", '"city"'],
    ["district", '"district"'],
  ] as const;

  for (const [field, column] of fields) {
    const value = normalizedFilterValue(filters[field]);
    if (value) {
      clauses.push(Prisma.sql`e.${Prisma.raw(column)} = ${value}`);
    }
  }

  return clauses.length
    ? Prisma.sql`AND ${Prisma.join(clauses, " AND ")}`
    : Prisma.empty;
}

const candidateColumns = Prisma.sql`
  e."id",
  e."name",
  e."unifiedSocialCreditCodeLast4",
  e."legalRepresentative",
  e."registrationStatus",
  e."province",
  e."city",
  e."district",
  e."industry",
  e."updatedAt"
`;

function candidateLimit(): Prisma.Sql {
  return Prisma.raw(String(ENTERPRISE_CANDIDATE_BRANCH_LIMIT));
}

function currentCandidateBranch(input: {
  condition: Prisma.Sql;
  filters: EnterpriseSearchFilters;
  orderBy: Prisma.Sql;
  score: Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`
  (
    SELECT
      ${candidateColumns},
      ${input.score} AS "score"
    FROM "EnterpriseArchive" e
    WHERE e."deletedAt" IS NULL
      ${filterSql(input.filters)}
      AND (${input.condition})
    ORDER BY ${input.orderBy}
    LIMIT ${candidateLimit()}
  )
  `;
}

function formerCandidateBranch(input: {
  condition: Prisma.Sql;
  filters: EnterpriseSearchFilters;
  normalized: string;
  orderBy: Prisma.Sql;
  score: Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`
  (
    SELECT
      ${candidateColumns},
      e."score" AS "score"
    FROM (
      SELECT DISTINCT ON (e."id")
        ${candidateColumns},
        ${input.score} AS "score",
        similarity(
          f."normalizedName",
          ${input.normalized}
        )::double precision AS "branchSimilarity"
      FROM "EnterpriseFormerName" f
      JOIN "EnterpriseArchive" e ON e."id" = f."enterpriseId"
      WHERE e."deletedAt" IS NULL
        ${filterSql(input.filters)}
        AND (${input.condition})
      ORDER BY
        e."id" ASC,
        "branchSimilarity" DESC,
        f."id" ASC
    ) e
    ORDER BY ${input.orderBy}
    LIMIT ${candidateLimit()}
  )
  `;
}

function fixedScore(value: number): Prisma.Sql {
  return Prisma.sql`${value}::double precision`;
}

function similarityScore(
  factor: number,
  column: Prisma.Sql,
  normalized: string,
): Prisma.Sql {
  return Prisma.sql`
    ${factor}::double precision * similarity(${column}, ${normalized})
  `;
}

function positiveSimilarityScore(
  factor: number,
  column: Prisma.Sql,
  normalized: string,
): Prisma.Sql {
  return Prisma.sql`
    GREATEST(
      1::double precision,
      ${factor}::double precision * similarity(${column}, ${normalized})
    )
  `;
}

function updatedAtOrder(): Prisma.Sql {
  return Prisma.sql`e."updatedAt" DESC, e."id" ASC`;
}

function similarityOrder(
  column: Prisma.Sql,
  normalized: string,
): Prisma.Sql {
  return Prisma.sql`
    similarity(${column}, ${normalized}) DESC,
    e."updatedAt" DESC,
    e."id" ASC
  `;
}

function formerSimilarityOrder(): Prisma.Sql {
  return Prisma.sql`
    e."branchSimilarity" DESC,
    e."updatedAt" DESC,
    e."id" ASC
  `;
}

export function buildEnterpriseNameCandidateQuery(
  input: string,
  filters: EnterpriseSearchFilters = {},
): Prisma.Sql {
  const normalized = normalizeEnterpriseName(
    boundEnterpriseSearchQuery(input),
  );
  if (!normalized || [...normalized].length < 2) return Prisma.empty;

  const escaped = escapeEnterpriseLikePattern(normalized);
  const prefixPattern = `${escaped}%`;
  const containsPattern = `%${escaped}%`;
  const currentName = Prisma.sql`e."normalizedName"`;
  const formerName = Prisma.sql`f."normalizedName"`;
  const queryLength = [...normalized].length;
  const containsScore =
    queryLength === 2
      ? fixedScore(500)
      : positiveSimilarityScore(600, currentName, normalized);
  const formerContainsScore =
    queryLength === 2
      ? fixedScore(500)
      : positiveSimilarityScore(600, formerName, normalized);
  const branches = [
    currentCandidateBranch({
      condition: Prisma.sql`${currentName} = ${normalized}`,
      filters,
      orderBy: updatedAtOrder(),
      score: fixedScore(800),
    }),
    formerCandidateBranch({
      condition: Prisma.sql`${formerName} = ${normalized}`,
      filters,
      normalized,
      orderBy: updatedAtOrder(),
      score: fixedScore(750),
    }),
    currentCandidateBranch({
      condition: Prisma.sql`
        ${currentName} ILIKE ${prefixPattern} ESCAPE '\\'
      `,
      filters,
      orderBy: updatedAtOrder(),
      score: fixedScore(700),
    }),
    formerCandidateBranch({
      condition: Prisma.sql`
        ${formerName} ILIKE ${prefixPattern} ESCAPE '\\'
      `,
      filters,
      normalized,
      orderBy: updatedAtOrder(),
      score: fixedScore(700),
    }),
    currentCandidateBranch({
      condition: Prisma.sql`
        ${currentName} ILIKE ${containsPattern} ESCAPE '\\'
      `,
      filters,
      orderBy:
        queryLength === 2
          ? updatedAtOrder()
          : similarityOrder(currentName, normalized),
      score: containsScore,
    }),
    formerCandidateBranch({
      condition: Prisma.sql`
        ${formerName} ILIKE ${containsPattern} ESCAPE '\\'
      `,
      filters,
      normalized,
      orderBy:
        queryLength === 2
          ? updatedAtOrder()
          : formerSimilarityOrder(),
      score: formerContainsScore,
    }),
  ];

  if (queryLength >= 3) {
    branches.push(
      currentCandidateBranch({
        condition: Prisma.sql`${currentName} % ${normalized}`,
        filters,
        orderBy: similarityOrder(currentName, normalized),
        score: similarityScore(600, currentName, normalized),
      }),
      formerCandidateBranch({
        condition: Prisma.sql`${formerName} % ${normalized}`,
        filters,
        normalized,
        orderBy: formerSimilarityOrder(),
        score: similarityScore(600, formerName, normalized),
      }),
    );
  }

  return Prisma.sql`
    WITH "candidateBranches" AS (
      ${Prisma.join(branches, " UNION ALL ")}
    ),
    "dedupedCandidates" AS (
      SELECT DISTINCT ON ("id") *
      FROM "candidateBranches"
      ORDER BY "id", "score" DESC, "updatedAt" DESC
    )
    SELECT *
    FROM "dedupedCandidates"
    ORDER BY "score" DESC, "updatedAt" DESC, "id" ASC
    LIMIT ${candidateLimit()}
  `;
}

function legalCandidateBranch(input: {
  condition: Prisma.Sql;
  filters: EnterpriseSearchFilters;
  orderBy: Prisma.Sql;
  similarity: Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`
  (
    SELECT
      ${candidateColumns},
      ${input.similarity} AS "similarity"
    FROM "EnterpriseArchive" e
    WHERE e."deletedAt" IS NULL
      ${filterSql(input.filters)}
      AND e."normalizedLegalRepresentative" IS NOT NULL
      AND (${input.condition})
    ORDER BY ${input.orderBy}
    LIMIT ${candidateLimit()}
  )
  `;
}

export function buildEnterpriseLegalRepresentativeCandidateQuery(
  input: string,
  filters: EnterpriseSearchFilters = {},
): Prisma.Sql {
  const normalized = normalizeEnterpriseName(
    boundEnterpriseSearchQuery(input),
  );
  if (!normalized || [...normalized].length < 2) return Prisma.empty;

  const legalRepresentative = Prisma.sql`
    e."normalizedLegalRepresentative"
  `;
  const similarity = Prisma.sql`
    similarity(${legalRepresentative}, ${normalized})
  `;
  const escaped = escapeEnterpriseLikePattern(normalized);
  const prefixPattern = `${escaped}%`;
  const containsPattern = `%${escaped}%`;
  const queryLength = [...normalized].length;

  if (queryLength >= 3) {
    return Prisma.sql`
      WITH "legalCandidates" AS (
        SELECT
          ${candidateColumns},
          ${similarity}::double precision AS "similarity"
        FROM "EnterpriseArchive" e
        WHERE e."deletedAt" IS NULL
          ${filterSql(filters)}
          AND ${legalRepresentative} IS NOT NULL
          AND ${legalRepresentative} % ${normalized}
        ORDER BY
          "similarity" DESC,
          e."updatedAt" DESC,
          e."id" ASC
        LIMIT ${candidateLimit()}
      )
      SELECT *
      FROM "legalCandidates" e
      WHERE e."similarity" >=
        ${LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD}
      ORDER BY e."similarity" DESC, e."updatedAt" DESC, e."id" ASC
      LIMIT ${candidateLimit()}
    `;
  }

  const branches = Prisma.join(
    [
      legalCandidateBranch({
        condition: Prisma.sql`${legalRepresentative} = ${normalized}`,
        filters,
        orderBy: updatedAtOrder(),
        similarity: fixedScore(1),
      }),
      legalCandidateBranch({
        condition: Prisma.sql`
          ${legalRepresentative} ILIKE ${prefixPattern} ESCAPE '\\'
        `,
        filters,
        orderBy: updatedAtOrder(),
        similarity: fixedScore(0.75),
      }),
      legalCandidateBranch({
        condition: Prisma.sql`
          ${legalRepresentative} ILIKE ${containsPattern} ESCAPE '\\'
        `,
        filters,
        orderBy: similarityOrder(legalRepresentative, normalized),
        similarity: fixedScore(0.5),
      }),
    ],
    " UNION ALL ",
  );

  return Prisma.sql`
    WITH "candidateBranches" AS (
      ${branches}
    ),
    "dedupedCandidates" AS (
      SELECT DISTINCT ON ("id") *
      FROM "candidateBranches"
      ORDER BY "id", "similarity" DESC, "updatedAt" DESC
    )
    SELECT *
    FROM "dedupedCandidates"
    ORDER BY "similarity" DESC, "updatedAt" DESC, "id" ASC
    LIMIT ${candidateLimit()}
  `;
}

export const buildEnterpriseFuzzySearchQuery =
  buildEnterpriseNameCandidateQuery;

function summaryResults(
  enterprises: readonly EnterpriseSummary[],
  rank: number,
): EnterpriseSearchResult[] {
  return enterprises.map((enterprise) => ({ ...enterprise, rank }));
}

async function browseFilteredEnterprises(
  db: EnterpriseSearchDatabase,
  filters: EnterpriseSearchFilters,
): Promise<EnterpriseSearchResult[]> {
  const rows = await db.enterpriseArchive.findMany({
    where: enterpriseFilterWhere(filters),
    select: enterpriseSummarySelect,
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: ENTERPRISE_SEARCH_RESULT_LIMIT,
  });
  return summaryResults(rows, 0);
}

function matchesEnterpriseFilters(
  enterprise: EnterpriseSummary,
  filters: EnterpriseSearchFilters = {},
): boolean {
  const fields = [
    "registrationStatus",
    "industry",
    "province",
    "city",
    "district",
  ] as const;

  return fields.every((field) => {
    const expected = normalizedFilterValue(filters[field]);
    return !expected || enterprise[field] === expected;
  });
}

async function searchUscc(
  db: EnterpriseSearchDatabase,
  normalized: string,
  filters: EnterpriseSearchFilters,
): Promise<EnterpriseSearchResult[]> {
  const enterprise = await db.enterpriseArchive.findUnique({
    where: {
      unifiedSocialCreditCodeBlind: blindEnterpriseUscc(normalized),
    },
    select: usccSummarySelect,
  });
  if (
    !enterprise ||
    enterprise.deletedAt !== null ||
    !matchesEnterpriseFilters(enterprise, filters)
  ) {
    return [];
  }

  const { deletedAt, ...summary } = enterprise;
  void deletedAt;
  return summaryResults([summary], 1000);
}

function identifierTypes(
  options: EnterpriseSearchOptions,
): EnterpriseIdentifierType[] {
  if (options.identifierType) return [options.identifierType];
  return options.identifierLabel?.trim()
    ? [...STANDARD_IDENTIFIER_TYPES, "OTHER"]
    : [...STANDARD_IDENTIFIER_TYPES];
}

async function searchIdentifiers(
  db: EnterpriseSearchDatabase,
  normalized: string,
  options: EnterpriseSearchOptions,
): Promise<EnterpriseSearchResult[]> {
  const types = identifierTypes(options);
  const label = types.includes("OTHER")
    ? requireEnterpriseIdentifierLabel(options.identifierLabel)
    : null;
  const blindIndexes = types.map((type) =>
    blindEnterpriseIdentifier(
      type,
      normalized,
      type === "OTHER" ? label : null,
    ),
  );
  const rows = await db.enterpriseIdentifier.findMany({
    where: {
      blindIndex: { in: blindIndexes },
      enterprise: {
        is: enterpriseFilterWhere(options.filters),
      },
    },
    select: {
      enterprise: { select: enterpriseSummarySelect },
    },
    orderBy: [
      { enterprise: { updatedAt: "desc" } },
      { enterprise: { id: "asc" } },
      { id: "asc" },
    ],
    take: ENTERPRISE_FUZZY_CANDIDATE_LIMIT,
  });
  return mergeEnterpriseSearchResults(
    summaryResults(
      rows.map((row) => row.enterprise),
      950,
    ),
  );
}

async function searchContacts(
  db: EnterpriseSearchDatabase,
  type: EnterpriseContactType,
  normalized: string,
  filters: EnterpriseSearchFilters,
): Promise<EnterpriseSearchResult[]> {
  const where = {
    blindIndex: blindEnterpriseContact(type, normalized),
    enterprise: { is: enterpriseFilterWhere(filters) },
  };
  const select = {
    enterprise: { select: enterpriseSummarySelect },
  };
  const orderBy = [
    { enterprise: { updatedAt: "desc" as const } },
    { enterprise: { id: "asc" as const } },
    { id: "asc" as const },
  ];
  const rows: EnterpriseSummaryRow[] =
    type === "PHONE"
      ? await db.enterprisePhone.findMany({
          where,
          select,
          orderBy,
          take: ENTERPRISE_FUZZY_CANDIDATE_LIMIT,
        })
      : await db.enterpriseEmail.findMany({
          where,
          select,
          orderBy,
          take: ENTERPRISE_FUZZY_CANDIDATE_LIMIT,
        });

  return mergeEnterpriseSearchResults(
    summaryResults(
      rows.map((row) => row.enterprise),
      900,
    ),
  );
}

async function searchText(
  db: EnterpriseSearchDatabase,
  normalized: string,
  filters: EnterpriseSearchFilters,
): Promise<EnterpriseSearchResult[]> {
  const queryLength = [...normalized].length;
  const nameQuery = buildEnterpriseNameCandidateQuery(
    normalized,
    filters,
  );
  const legalQuery = buildEnterpriseLegalRepresentativeCandidateQuery(
    normalized,
    filters,
  );
  // statement_timeout bounds each SQL; Prisma timeout bounds both statements.
  const candidateRows = await db.$transaction(async (tx) => {
    if (queryLength === 2) {
      await tx.$queryRaw(Prisma.sql`
        SELECT set_config(
          'statement_timeout',
          ${`${TWO_CHARACTER_SEARCH_STATEMENT_TIMEOUT_MS}ms`},
          true
        )
      `);
    } else {
      await tx.$queryRaw(Prisma.sql`
        SELECT set_config(
          'pg_trgm.similarity_threshold',
          ${String(ENTERPRISE_NAME_SIMILARITY_THRESHOLD)},
          true
        )
      `);
    }
    const nameRows = await tx.$queryRaw<FuzzySearchRow[]>(nameQuery);
    const legalRows = await tx.$queryRaw<LegalCandidateRow[]>(legalQuery);
    return { legalRows, nameRows };
  }, queryLength === 2
    ? { timeout: TWO_CHARACTER_SEARCH_TRANSACTION_TIMEOUT_MS }
    : undefined);

  const mergedCandidates = [
    ...candidateRows.nameRows.map((row) => ({
      id: row.id,
      name: row.name,
      unifiedSocialCreditCodeLast4:
        row.unifiedSocialCreditCodeLast4,
      legalRepresentative: row.legalRepresentative,
      registrationStatus: row.registrationStatus,
      province: row.province,
      city: row.city,
      district: row.district,
      industry: row.industry,
      updatedAt: row.updatedAt,
      rank: Number(row.score),
    })),
    ...candidateRows.legalRows.map((row) => ({
      id: row.id,
      name: row.name,
      unifiedSocialCreditCodeLast4:
        row.unifiedSocialCreditCodeLast4,
      legalRepresentative: row.legalRepresentative,
      registrationStatus: row.registrationStatus,
      province: row.province,
      city: row.city,
      district: row.district,
      industry: row.industry,
      updatedAt: row.updatedAt,
      rank:
        queryLength === 2
          ? legalRepresentativeFallbackRank(Number(row.similarity))
          : legalRepresentativeRank(Number(row.similarity)),
    })),
  ].sort((left, right) => {
    if (left.rank !== right.rank) return right.rank - left.rank;
    const updatedDifference =
      right.updatedAt.getTime() - left.updatedAt.getTime();
    if (updatedDifference !== 0) return updatedDifference;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });

  return mergeEnterpriseSearchResults(mergedCandidates);
}

async function executeEnterpriseSearch(
  input: string,
  options: EnterpriseSearchOptions,
  db: EnterpriseSearchDatabase,
): Promise<EnterpriseSearchResult[]> {
  const bounded = boundEnterpriseSearchQuery(input);
  const explicitIdentifier =
    options.identifierType !== undefined ||
    Boolean(options.identifierLabel?.trim());
  const classification = explicitIdentifier
    ? normalizeEnterpriseIdentifierValue(bounded)
      ? {
          kind: "IDENTIFIER" as const,
          normalized: normalizeEnterpriseIdentifierValue(bounded)!,
        }
      : { kind: "TOO_SHORT" as const, normalized: bounded }
    : classifyEnterpriseQuery(bounded);

  switch (classification.kind) {
    case "EMPTY":
      return hasEnterpriseSearchFilters(options.filters)
        ? browseFilteredEnterprises(db, options.filters ?? {})
        : [];
    case "TOO_SHORT":
      return [];
    case "USCC":
      return searchUscc(db, classification.normalized, options.filters ?? {});
    case "IDENTIFIER":
      return searchIdentifiers(db, classification.normalized, options);
    case "PHONE":
      return searchContacts(
        db,
        "PHONE",
        classification.normalized,
        options.filters ?? {},
      );
    case "EMAIL":
      return searchContacts(
        db,
        "EMAIL",
        classification.normalized,
        options.filters ?? {},
      );
    case "TEXT":
      return searchText(
        db,
        classification.normalized,
        options.filters ?? {},
      );
  }
}

export async function searchEnterpriseArchives(
  input: string,
  options: EnterpriseSearchOptions = {},
  db: EnterpriseSearchDatabase = prisma,
): Promise<EnterpriseSearchResult[]> {
  try {
    return await executeEnterpriseSearch(input, options, db);
  } catch (error) {
    if (error instanceof ActionError) throw error;
    throw new Error(SEARCH_FAILED_MESSAGE);
  }
}
