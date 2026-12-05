import { Prisma } from "@prisma/client";
import { z } from "zod/v3";
import { ActionError } from "@/lib/action-error";
import {
  decryptEnterpriseUscc,
} from "@/lib/enterprise/contact-crypto";
import { clientVisibilityFilter } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import {
  hasCustomPermission,
  type RoleUser,
} from "@/lib/roles/catalog";
import { auditTx } from "@/server/audit";
import {
  requireEnterpriseSession,
  type EnterpriseSession,
} from "@/server/enterprise/access";

const ENTERPRISE_NOT_FOUND = "企业档案不存在";
const ENTERPRISE_DETAIL_FAILED = "企业档案读取失败";
const ENTERPRISE_DETAIL_INPUT_INVALID = "企业档案编号无效";
export const ENTERPRISE_DETAIL_TRANSACTION_TIMEOUT_MS = 5_000;

const enterpriseIdSchema = z
  .string()
  .transform((value) => value.normalize("NFKC").trim())
  .pipe(z.string().min(1).max(100));

const detailSelect = {
  id: true,
  name: true,
  unifiedSocialCreditCodeEncrypted: true,
  legalRepresentative: true,
  registrationStatus: true,
  enterpriseType: true,
  registeredCapitalRaw: true,
  registeredCapitalAmount: true,
  registeredCapitalCurrency: true,
  registeredCapitalUnit: true,
  paidCapitalRaw: true,
  paidCapitalAmount: true,
  paidCapitalCurrency: true,
  paidCapitalUnit: true,
  establishedAt: true,
  approvedAt: true,
  businessTermRaw: true,
  province: true,
  city: true,
  district: true,
  registeredAddress: true,
  annualReportAddress: true,
  industry: true,
  insuredCount: true,
  website: true,
  businessScope: true,
  updatedAt: true,
  formerNames: {
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 100,
  },
  identifiers: {
    select: {
      type: true,
      label: true,
      last4: true,
    },
    orderBy: [{ type: "asc" }, { label: "asc" }, { last4: "asc" }],
    take: 100,
  },
  phones: {
    select: {
      id: true,
      kind: true,
      last4: true,
      verifiedAt: true,
      isSourceManaged: true,
    },
    orderBy: [{ kind: "asc" }, { id: "asc" }],
    take: 100,
  },
  emails: {
    select: {
      id: true,
      kind: true,
      last4: true,
      verifiedAt: true,
      isSourceManaged: true,
    },
    orderBy: [{ kind: "asc" }, { id: "asc" }],
    take: 100,
  },
} satisfies Prisma.EnterpriseArchiveSelect;

type StringableAmount = {
  toString(): string;
};

export type EnterpriseDetailRow = {
  id: string;
  name: string;
  unifiedSocialCreditCodeEncrypted: string;
  legalRepresentative: string | null;
  registrationStatus: string | null;
  enterpriseType: string | null;
  registeredCapitalRaw: string | null;
  registeredCapitalAmount: StringableAmount | null;
  registeredCapitalCurrency: string | null;
  registeredCapitalUnit: string | null;
  paidCapitalRaw: string | null;
  paidCapitalAmount: StringableAmount | null;
  paidCapitalCurrency: string | null;
  paidCapitalUnit: string | null;
  establishedAt: Date | null;
  approvedAt: Date | null;
  businessTermRaw: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  registeredAddress: string | null;
  annualReportAddress: string | null;
  industry: string | null;
  insuredCount: number | null;
  website: string | null;
  businessScope: string | null;
  updatedAt: Date;
  formerNames: Array<{ id: string; name: string }>;
  identifiers: Array<{
    type: string;
    label: string | null;
    last4: string;
  }>;
  phones: Array<{
    id: string;
    kind: string;
    last4: string;
    verifiedAt: Date | null;
    isSourceManaged: boolean;
  }>;
  emails: Array<{
    id: string;
    kind: string;
    last4: string;
    verifiedAt: Date | null;
    isSourceManaged: boolean;
  }>;
};

export type EnterpriseDetailDatabase = {
  $transaction: <T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { timeout?: number },
  ) => Promise<T>;
};

export type EnterpriseDetailDeps = {
  requireEnterpriseSession?: (
    permission: "enterprise.read",
  ) => Promise<EnterpriseSession>;
  db?: EnterpriseDetailDatabase;
  decryptUscc?: typeof decryptEnterpriseUscc;
  auditTx?: typeof auditTx;
};

const nullableString = z.string().nullable();
const capitalSchema = z
  .object({
    raw: nullableString,
    amount: nullableString,
    currency: nullableString,
    unit: nullableString,
  })
  .strict();
const maskedContactSchema = z
  .object({
    id: z.string(),
    kind: z.string(),
    maskedValue: z.string(),
    last4: z.string(),
    verifiedAt: z.date().nullable(),
    isSourceManaged: z.boolean(),
  })
  .strict();

const enterpriseDetailSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    unifiedSocialCreditCode: z.string(),
    legalRepresentative: nullableString,
    registrationStatus: nullableString,
    enterpriseType: nullableString,
    registeredCapital: capitalSchema,
    paidCapital: capitalSchema,
    establishedAt: z.date().nullable(),
    approvedAt: z.date().nullable(),
    businessTermRaw: nullableString,
    province: nullableString,
    city: nullableString,
    district: nullableString,
    registeredAddress: nullableString,
    annualReportAddress: nullableString,
    industry: nullableString,
    insuredCount: z.number().int().nullable(),
    website: nullableString,
    businessScope: nullableString,
    updatedAt: z.date(),
    formerNames: z.array(
      z.object({ id: z.string(), name: z.string() }).strict(),
    ),
    identifiers: z.array(
      z
        .object({
          type: z.string(),
          label: nullableString,
          last4: z.string(),
          maskedValue: z.string(),
        })
        .strict(),
    ),
    phones: z.array(maskedContactSchema),
    emails: z.array(maskedContactSchema),
    linkedClients: z.array(
      z.object({ id: z.string(), name: z.string() }).strict(),
    ),
    salesLeads: z.array(z.never()),
  })
  .strict();

export type EnterpriseArchiveDetail = z.infer<
  typeof enterpriseDetailSchema
>;

export function canReadEnterpriseLinkedClients(user: RoleUser): boolean {
  if (user.role === "CLIENT_ADVISOR") return false;
  return hasCustomPermission(user, "clients.read");
}

function maskedValue(last4: string): string {
  return `***${last4}`;
}

export function enterpriseDetailLockQuery(id: string): Prisma.Sql {
  return Prisma.sql`
    SELECT "id", "deletedAt"
    FROM "EnterpriseArchive"
    WHERE "id" = ${id}
      AND "deletedAt" IS NULL
    FOR SHARE
  `;
}

export async function getEnterpriseArchive(
  id: string,
  deps: EnterpriseDetailDeps = {},
): Promise<EnterpriseArchiveDetail> {
  const session = await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.read");
  const parsedId = enterpriseIdSchema.safeParse(id);
  if (!parsedId.success) {
    throw new ActionError(ENTERPRISE_DETAIL_INPUT_INVALID);
  }
  const enterpriseId = parsedId.data;
  const db =
    deps.db ?? (prisma as unknown as EnterpriseDetailDatabase);
  try {
    return await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; deletedAt: Date | null }>
      >(enterpriseDetailLockQuery(enterpriseId));
      if (!locked[0]) throw new ActionError(ENTERPRISE_NOT_FOUND);

      const row = await tx.enterpriseArchive.findFirst({
        where: { id: enterpriseId, deletedAt: null },
        select: detailSelect,
      });
      if (!row) throw new ActionError(ENTERPRISE_NOT_FOUND);

      const linkedClients = canReadEnterpriseLinkedClients(session.user)
        ? await tx.client.findMany({
            where: {
              enterpriseArchiveId: enterpriseId,
              deletedAt: null,
              AND: [
                clientVisibilityFilter(
                  session.user.id,
                  session.user.role,
                  session.user.rolePermissions,
                ),
              ],
            },
            select: { id: true, name: true },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: 100,
          })
        : [];

      const detail = enterpriseDetailSchema.parse({
        id: row.id,
        name: row.name,
        unifiedSocialCreditCode: (
          deps.decryptUscc ?? decryptEnterpriseUscc
        )(row.unifiedSocialCreditCodeEncrypted),
        legalRepresentative: row.legalRepresentative,
        registrationStatus: row.registrationStatus,
        enterpriseType: row.enterpriseType,
        registeredCapital: {
          raw: row.registeredCapitalRaw,
          amount: row.registeredCapitalAmount?.toString() ?? null,
          currency: row.registeredCapitalCurrency,
          unit: row.registeredCapitalUnit,
        },
        paidCapital: {
          raw: row.paidCapitalRaw,
          amount: row.paidCapitalAmount?.toString() ?? null,
          currency: row.paidCapitalCurrency,
          unit: row.paidCapitalUnit,
        },
        establishedAt: row.establishedAt,
        approvedAt: row.approvedAt,
        businessTermRaw: row.businessTermRaw,
        province: row.province,
        city: row.city,
        district: row.district,
        registeredAddress: row.registeredAddress,
        annualReportAddress: row.annualReportAddress,
        industry: row.industry,
        insuredCount: row.insuredCount,
        website: row.website,
        businessScope: row.businessScope,
        updatedAt: row.updatedAt,
        formerNames: row.formerNames.map(({ id, name }) => ({ id, name })),
        identifiers: row.identifiers.map((identifier) => ({
          type: identifier.type,
          label: identifier.label,
          last4: identifier.last4,
          maskedValue: maskedValue(identifier.last4),
        })),
        phones: row.phones.map((phone) => ({
          id: phone.id,
          kind: phone.kind,
          maskedValue: maskedValue(phone.last4),
          last4: phone.last4,
          verifiedAt: phone.verifiedAt,
          isSourceManaged: phone.isSourceManaged,
        })),
        emails: row.emails.map((email) => ({
          id: email.id,
          kind: email.kind,
          maskedValue: maskedValue(email.last4),
          last4: email.last4,
          verifiedAt: email.verifiedAt,
          isSourceManaged: email.isSourceManaged,
        })),
        linkedClients: linkedClients.map(({ id, name }) => ({ id, name })),
        // SalesLead 尚未建模；后续 CRM 接入时由详情服务补充真实关联。
        salesLeads: [],
      });

      await (deps.auditTx ?? auditTx)(tx, {
        userId: session.user.id,
        action: "ENTERPRISE_DETAIL_OPEN",
        targetType: "EnterpriseArchive",
        targetId: enterpriseId,
        detail: {},
      });
      return detail;
    }, {
      timeout: ENTERPRISE_DETAIL_TRANSACTION_TIMEOUT_MS,
    });
  } catch (error) {
    if (
      error instanceof ActionError &&
      error.message === ENTERPRISE_NOT_FOUND
    ) {
      throw error;
    }
    throw new ActionError(ENTERPRISE_DETAIL_FAILED);
  }
}
