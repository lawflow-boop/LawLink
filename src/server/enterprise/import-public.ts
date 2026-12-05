import { z } from "zod/v3";
import {
  IMPORT_ERROR_REASON,
  SAFE_IMPORT_REASON_PATTERN,
} from "@/lib/enterprise/import-policy";
import { AIQICHA_COLUMNS } from "@/server/enterprise/import-schema";

export const publicEnterpriseImportStatusSchema = z.enum([
  "PREVIEW",
  "RUNNING",
  "COMPLETED",
  "FAILED",
]);

const PUBLIC_IMPORT_HEADERS = new Set<string>(
  AIQICHA_COLUMNS.map((column) => column.header),
);

const publicEnterpriseImportIssueSchema = z
  .object({
    row: z.number().int().nonnegative(),
    column: z.number().int().positive().nullable(),
    header: z
      .string()
      .refine(
        (value) =>
          value === "" || PUBLIC_IMPORT_HEADERS.has(value),
      )
      .nullable(),
    reason: z
      .string()
      .max(64)
      .regex(SAFE_IMPORT_REASON_PATTERN),
  })
  .strict();

export const publicEnterpriseImportSummarySchema = z
  .object({
    batchId: z.string(),
    status: publicEnterpriseImportStatusSchema,
    fileName: z.string(),
    totalRows: z.number().int().nonnegative(),
    insertedRows: z.number().int().nonnegative(),
    updatedRows: z.number().int().nonnegative(),
    skippedRows: z.number().int().nonnegative(),
    failedRows: z.number().int().nonnegative(),
    startedAt: z.date().nullable(),
    completedAt: z.date().nullable(),
    issues: z.array(publicEnterpriseImportIssueSchema),
    issueCount: z.number().int().nonnegative(),
    conflictCount: z.number().int().nonnegative(),
    infrastructureFailure: z.boolean(),
    reused: z.boolean(),
  })
  .strict();

export type PublicEnterpriseImportSummary = z.infer<
  typeof publicEnterpriseImportSummarySchema
>;

export type PublicEnterpriseImportIssue = z.infer<
  typeof publicEnterpriseImportIssueSchema
>;

type PublicEnterpriseImportSummarySource = {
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
  issues: readonly unknown[];
  issueCount: number;
  conflictCount: number;
  infrastructureFailure: boolean;
  reused: boolean;
};

export function projectPublicEnterpriseImportIssue(
  input: unknown,
): PublicEnterpriseImportIssue | null {
  if (!input || typeof input !== "object") return null;
  const source = input as Record<string, unknown>;
  const row = source.row;
  if (
    typeof row !== "number" ||
    !Number.isSafeInteger(row) ||
    row < 0
  ) {
    return null;
  }
  const column = source.column;
  if (
    column !== null &&
    (typeof column !== "number" ||
      !Number.isSafeInteger(column) ||
      column <= 0)
  ) {
    return null;
  }
  const rawHeader = source.header;
  const header =
    rawHeader === null ||
    rawHeader === "" ||
    (typeof rawHeader === "string" &&
      PUBLIC_IMPORT_HEADERS.has(rawHeader))
      ? rawHeader
      : null;
  const rawReason = source.reason;
  const reason =
    typeof rawReason === "string" &&
    rawReason.length <= 64 &&
    SAFE_IMPORT_REASON_PATTERN.test(rawReason)
      ? rawReason
      : IMPORT_ERROR_REASON;
  return { row, column, header, reason };
}

export function toPublicEnterpriseImportSummary(
  source: PublicEnterpriseImportSummarySource,
): PublicEnterpriseImportSummary {
  return publicEnterpriseImportSummarySchema.parse({
    batchId: source.batchId,
    status: source.status,
    fileName: source.fileName,
    totalRows: source.totalRows,
    insertedRows: source.insertedRows,
    updatedRows: source.updatedRows,
    skippedRows: source.skippedRows,
    failedRows: source.failedRows,
    startedAt: source.startedAt,
    completedAt: source.completedAt,
    issues: (Array.isArray(source.issues) ? source.issues : []).flatMap(
      (issue) => {
        const projected = projectPublicEnterpriseImportIssue(issue);
        return projected ? [projected] : [];
      },
    ),
    issueCount: source.issueCount,
    conflictCount: source.conflictCount,
    infrastructureFailure: source.infrastructureFailure,
    reused: source.reused,
  });
}

export function isTerminalEnterpriseImportStatus(status: string): boolean {
  return status === "COMPLETED" || status === "FAILED";
}
