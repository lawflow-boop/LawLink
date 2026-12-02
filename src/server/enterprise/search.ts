import { Prisma, type PrismaClient } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { prisma } from "@/lib/prisma";
import {
  blindEnterpriseContact,
  blindEnterpriseIdentifier,
  blindEnterpriseUscc,
  normalizeEnterpriseEmail,
  normalizeEnterpriseIdentifierValue,
  normalizeEnterpriseIdentifierLabel,
  normalizeEnterpriseUscc,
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
export const MAX_ENTERPRISE_SEARCH_QUERY_LENGTH = 200;
export const MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH = 40;
export const ENTERPRISE_NAME_SIMILARITY_THRESHOLD = 0.22;

const LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD = 0.35;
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

function enterpriseCandidateBranch(
  condition: Prisma.Sql,
  filters: EnterpriseSearchFilters,
): Prisma.Sql {
  return Prisma.sql`
    SELECT e."id" AS "enterpriseId"
    FROM "EnterpriseArchive" e
    WHERE e."deletedAt" IS NULL
      ${filterSql(filters)}
      AND (${condition})
  `;
}

function formerCandidateBranch(
  condition: Prisma.Sql,
  filters: EnterpriseSearchFilters,
): Prisma.Sql {
  return Prisma.sql`
    SELECT f."enterpriseId", f."normalizedName"
    FROM "EnterpriseFormerName" f
    JOIN "EnterpriseArchive" e ON e."id" = f."enterpriseId"
    WHERE e."deletedAt" IS NULL
      ${filterSql(filters)}
      AND (${condition})
  `;
}

export function buildEnterpriseFuzzySearchQuery(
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
  const currentExact = Prisma.sql`e."normalizedName" = ${normalized}`;
  const currentPrefix = Prisma.sql`
    e."normalizedName" ILIKE ${prefixPattern} ESCAPE '\\'
  `;
  const currentContains = Prisma.sql`
    e."normalizedName" ILIKE ${containsPattern} ESCAPE '\\'
  `;
  const currentTrigram = Prisma.sql`
    e."normalizedName" % ${normalized}
  `;
  const legalRepresentativeTrigram = Prisma.sql`
    e."normalizedLegalRepresentative" IS NOT NULL
    AND e."normalizedLegalRepresentative" % ${normalized}
  `;
  const formerExact = Prisma.sql`
    f."normalizedName" = ${normalized}
  `;
  const formerPrefix = Prisma.sql`
    f."normalizedName" ILIKE ${prefixPattern} ESCAPE '\\'
  `;
  const formerContains = Prisma.sql`
    f."normalizedName" ILIKE ${containsPattern} ESCAPE '\\'
  `;
  const formerTrigram = Prisma.sql`
    f."normalizedName" % ${normalized}
  `;

  const currentCandidates = Prisma.join(
    [
      enterpriseCandidateBranch(currentExact, filters),
      enterpriseCandidateBranch(currentPrefix, filters),
      enterpriseCandidateBranch(currentContains, filters),
      enterpriseCandidateBranch(currentTrigram, filters),
      enterpriseCandidateBranch(legalRepresentativeTrigram, filters),
    ],
    " UNION ",
  );
  const formerCandidates = Prisma.join(
    [
      formerCandidateBranch(formerExact, filters),
      formerCandidateBranch(formerPrefix, filters),
      formerCandidateBranch(formerContains, filters),
      formerCandidateBranch(formerTrigram, filters),
    ],
    " UNION ",
  );

  return Prisma.sql`
    WITH "currentCandidates" AS MATERIALIZED (
      ${currentCandidates}
    ),
    "formerCandidates" AS MATERIALIZED (
      ${formerCandidates}
    ),
    "formerMatches" AS MATERIALIZED (
      SELECT
        f."enterpriseId",
        BOOL_OR(f."normalizedName" = ${normalized}) AS "exactMatch",
        BOOL_OR(
          f."normalizedName" ILIKE ${prefixPattern} ESCAPE '\\'
        ) AS "prefixMatch",
        BOOL_OR(
          f."normalizedName" ILIKE ${containsPattern} ESCAPE '\\'
        ) AS "containsMatch",
        BOOL_OR(f."normalizedName" % ${normalized}) AS "trigramMatch",
        MAX(
          similarity(f."normalizedName", ${normalized})
        )::double precision AS "bestSimilarity"
      FROM "formerCandidates" f
      GROUP BY f."enterpriseId"
    ),
    "candidateIds" AS MATERIALIZED (
      SELECT c."enterpriseId" FROM "currentCandidates" c
      UNION
      SELECT f."enterpriseId" FROM "formerCandidates" f
    ),
    "matches" AS (
      SELECT
        e."id",
        e."name",
        e."unifiedSocialCreditCodeLast4",
        e."legalRepresentative",
        e."registrationStatus",
        e."province",
        e."city",
        e."district",
        e."industry",
        e."updatedAt",
        e."normalizedName",
        e."normalizedName" = ${normalized} AS "currentExact",
        e."normalizedName" ILIKE ${prefixPattern} ESCAPE '\\'
          AS "currentPrefix",
        similarity(e."normalizedName", ${normalized})::double precision
          AS "currentSimilarity",
        COALESCE(f."exactMatch", FALSE) AS "formerExact",
        COALESCE(f."prefixMatch", FALSE) AS "formerPrefix",
        COALESCE(f."containsMatch", FALSE) AS "formerContains",
        COALESCE(f."trigramMatch", FALSE) AS "formerTrigram",
        COALESCE(f."bestSimilarity", 0)::double precision
          AS "formerSimilarity",
        CASE
          WHEN e."normalizedLegalRepresentative" IS NULL THEN 0
          ELSE similarity(
            e."normalizedLegalRepresentative",
            ${normalized}
          )::double precision
        END AS "legalRepresentativeSimilarity"
      FROM "EnterpriseArchive" e
      JOIN "candidateIds" c ON c."enterpriseId" = e."id"
      LEFT JOIN "formerMatches" f ON f."enterpriseId" = e."id"
      WHERE
        e."deletedAt" IS NULL
        ${filterSql(filters)}
        AND (
          e."normalizedName" = ${normalized}
          OR COALESCE(f."exactMatch", FALSE)
          OR e."normalizedName" ILIKE ${prefixPattern} ESCAPE '\\'
          OR COALESCE(f."prefixMatch", FALSE)
          OR e."normalizedName" ILIKE ${containsPattern} ESCAPE '\\'
          OR COALESCE(f."containsMatch", FALSE)
          OR e."normalizedName" % ${normalized}
          OR COALESCE(f."trigramMatch", FALSE)
          OR (
            e."normalizedLegalRepresentative" IS NOT NULL
            AND similarity(
              e."normalizedLegalRepresentative",
              ${normalized}
            ) >= ${LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD}
          )
        )
    )
    SELECT
      "id",
      "name",
      "unifiedSocialCreditCodeLast4",
      "legalRepresentative",
      "registrationStatus",
      "province",
      "city",
      "district",
      "industry",
      "updatedAt",
      (
        CASE
          WHEN "currentExact" THEN 800::double precision
          WHEN "formerExact" THEN 750::double precision
          WHEN "currentPrefix" OR "formerPrefix"
            THEN 700::double precision
          ELSE GREATEST(
            600::double precision * GREATEST(
              "currentSimilarity",
              "formerSimilarity"
            ),
            CASE
              WHEN "legalRepresentativeSimilarity" >=
                ${LEGAL_REPRESENTATIVE_SIMILARITY_THRESHOLD}
                THEN 400::double precision *
                  "legalRepresentativeSimilarity"
              ELSE 0::double precision
            END
          )
        END
      ) AS "score"
    FROM "matches"
    ORDER BY "score" DESC, "updatedAt" DESC, "id" ASC
    LIMIT ${Prisma.raw(String(ENTERPRISE_FUZZY_CANDIDATE_LIMIT))}
  `;
}

function summaryResults(
  enterprises: readonly EnterpriseSummary[],
  rank: number,
): EnterpriseSearchResult[] {
  return enterprises.map((enterprise) => ({ ...enterprise, rank }));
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

function identifierLabelForTypes(
  types: readonly EnterpriseIdentifierType[],
  options: EnterpriseSearchOptions,
): string | null {
  if (!types.includes("OTHER")) return null;

  const label = normalizeEnterpriseIdentifierLabel(
    options.identifierLabel,
  );
  if (!label) {
    throw new ActionError("自定义企业编号必须填写编号名称");
  }
  if ([...label].length > MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH) {
    throw new ActionError(
      `企业编号名称不能超过 ${MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH} 个字符`,
    );
  }
  return label;
}

async function searchIdentifiers(
  db: EnterpriseSearchDatabase,
  normalized: string,
  options: EnterpriseSearchOptions,
): Promise<EnterpriseSearchResult[]> {
  const types = identifierTypes(options);
  const label = identifierLabelForTypes(types, options);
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
    orderBy: { createdAt: "desc" },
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
  const query = buildEnterpriseFuzzySearchQuery(normalized, filters);
  const fuzzyRows = await db.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`
      SELECT set_config(
        'pg_trgm.similarity_threshold',
        ${String(ENTERPRISE_NAME_SIMILARITY_THRESHOLD)},
        true
      )
    `);
    return tx.$queryRaw<FuzzySearchRow[]>(query);
  });

  return mergeEnterpriseSearchResults([
    ...fuzzyRows.map((row) => ({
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
  ]);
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
