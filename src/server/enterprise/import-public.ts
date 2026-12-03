import { z } from "zod";

export const publicEnterpriseImportStatusSchema = z.enum([
  "PREVIEW",
  "RUNNING",
  "COMPLETED",
  "FAILED",
]);

const publicEnterpriseImportIssueSchema = z
  .object({
    row: z.number().int().nonnegative(),
    column: z.number().int().positive().nullable(),
    header: z.string().nullable(),
    reason: z.string(),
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
    issues: source.issues.map((issue) => ({
      row: issue.row,
      column: issue.column,
      header: issue.header,
      reason: issue.reason,
    })),
    issueCount: source.issueCount,
    conflictCount: source.conflictCount,
    infrastructureFailure: source.infrastructureFailure,
    reused: source.reused,
  });
}

export function isTerminalEnterpriseImportStatus(status: string): boolean {
  return status === "COMPLETED" || status === "FAILED";
}
