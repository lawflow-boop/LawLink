import { Prisma } from "@prisma/client";
import { normalizeEnterprisePhone } from "@/lib/enterprise/normalize";
import {
  INDIVIDUAL_NAME_MAX_LENGTH,
  INDIVIDUAL_PHONE_MAX_LENGTH,
} from "@/server/crm/customer-entry/schemas";
import { openSalesLeadSelect } from "@/server/crm/customer-entry/selectors";

export const INDIVIDUAL_DUPLICATE_LIMIT = 10;
const INDIVIDUAL_NAME_IGNORABLE_CHARACTERS = [
  0x00ad,
  0x061c,
  0x180e,
  0x200b,
  0x200c,
  0x200d,
  0x200e,
  0x200f,
  0x202a,
  0x202b,
  0x202c,
  0x202d,
  0x202e,
  ...Array.from({ length: 16 }, (_, index) => 0x2060 + index),
  0xfeff,
]
  .map((codePoint) => String.fromCodePoint(codePoint))
  .join("");
const INDIVIDUAL_NAME_IGNORABLE = new RegExp(
  `[\\s${INDIVIDUAL_NAME_IGNORABLE_CHARACTERS}]+`,
  "gu",
);
const INDIVIDUAL_NAME_SQL_IGNORABLE = `[\\s${INDIVIDUAL_NAME_IGNORABLE_CHARACTERS}]+`;

export const individualIdentityClientSelect = {
  id: true,
  name: true,
  phone: true,
  type: true,
  deletedAt: true,
  salesLeads: openSalesLeadSelect,
} satisfies Prisma.ClientSelect;

export type IndividualIdentityMatch = {
  nameMatch: boolean;
  phoneMatch: boolean;
  matchStrength: "STRONG" | "WEAK" | null;
};

export function normalizeIndividualName(
  value: string | null | undefined,
) {
  if (
    typeof value !== "string" ||
    value.length > INDIVIDUAL_NAME_MAX_LENGTH
  ) {
    return null;
  }
  const cleaned =
    value
      .normalize("NFKC")
      .replace(INDIVIDUAL_NAME_IGNORABLE, "")
      .trim();
  return cleaned && cleaned.length <= INDIVIDUAL_NAME_MAX_LENGTH
    ? cleaned
    : null;
}

export function normalizeIndividualPhone(
  value: string | null | undefined,
) {
  if (
    typeof value !== "string" ||
    value.length > INDIVIDUAL_PHONE_MAX_LENGTH
  ) {
    return null;
  }
  return normalizeEnterprisePhone(value);
}

function chinaPhoneAliases(nationalNumber: string): string[] {
  // Client.phone stores display formatting verbatim. These aliases cover
  // national, +86 and 0086 forms while keeping the same canonical semantics
  // used by individual search and create-time duplicate review.
  const aliases = new Set<string>();
  const isMobile = /^1[3-9]\d{9}$/.test(nationalNumber);
  const isServiceNumber = /^(?:400|800)\d{7}$/.test(nationalNumber);
  let national = nationalNumber;

  if (!isMobile && !isServiceNumber && !national.startsWith("0")) {
    national = `0${national}`;
  }

  aliases.add(national);
  if (isMobile || isServiceNumber) {
    aliases.add(`86${national}`);
    aliases.add(`0086${national}`);
    return [...aliases];
  }

  const trunkless = national.startsWith("0")
    ? national.slice(1)
    : national;
  if (trunkless) aliases.add(trunkless);
  aliases.add(`86${national}`);
  aliases.add(`0086${national}`);
  aliases.add(`86${trunkless}`);
  aliases.add(`0086${trunkless}`);
  return [...aliases];
}

export function individualPhoneAliases(
  value: string | null | undefined,
): string[] {
  const normalized = normalizeIndividualPhone(value);
  if (!normalized) return [];
  if (normalized.startsWith("+86")) {
    return chinaPhoneAliases(normalized.slice("+86".length));
  }
  if (normalized.startsWith("+")) {
    return [normalized.slice(1)];
  }
  return chinaPhoneAliases(normalized);
}

export function createIndividualIdentityMatcher(
  normalizedName: string | null,
  phoneAliases: readonly string[],
) {
  const inputAliases = new Set(phoneAliases);
  return (row: {
    name: string;
    phone: string | null;
  }): IndividualIdentityMatch => {
    const nameMatch =
      normalizedName !== null &&
      normalizeIndividualName(row.name) === normalizedName;
    const phoneMatch =
      inputAliases.size > 0 &&
      individualPhoneAliases(row.phone).some((alias) =>
        inputAliases.has(alias),
      );
    return {
      nameMatch,
      phoneMatch,
      matchStrength:
        nameMatch && phoneMatch
          ? "STRONG"
          : nameMatch || phoneMatch
            ? "WEAK"
            : null,
    };
  };
}

export function buildIndividualDuplicateCandidateIdsQuery(
  input: {
    normalizedName: string | null;
    phoneAliases: readonly string[];
  },
  options: { forShare?: boolean } = {},
): Prisma.Sql {
  const nameMatches = input.normalizedName
    ? Prisma.sql`
        regexp_replace(
          normalize(c."name", NFKC),
          ${INDIVIDUAL_NAME_SQL_IGNORABLE},
          '',
          'g'
        ) = ${input.normalizedName}
      `
    : Prisma.sql`FALSE`;
  const normalizedStoredPhone = Prisma.sql`
    regexp_replace(
      normalize(c."phone", NFKC),
      '[^0-9]',
      '',
      'g'
    )
  `;
  const phoneMatches =
    input.phoneAliases.length > 0
      ? Prisma.sql`
          (
            ${normalizedStoredPhone} IN (${Prisma.join(input.phoneAliases)})
            OR ${normalizedStoredPhone} ~
              ${`^(?:${input.phoneAliases.join("|")})[0-9]{1,6}$`}
          )
        `
      : Prisma.sql`FALSE`;
  // Deliberately no LIMIT: callers must lock and exact-review every broad
  // candidate before any presentation-only top-10 truncation.
  const candidateIds = Prisma.sql`
    SELECT c."id"
    FROM "Client" AS c
    WHERE c."type" = 'INDIVIDUAL'::"ClientType"
      AND c."deletedAt" IS NULL
      AND (${nameMatches} OR ${phoneMatches})
    ORDER BY "id" ASC
  `;
  return options.forShare
    ? Prisma.sql`${candidateIds} FOR SHARE`
    : candidateIds;
}
