import { z } from "zod";

export const archiveClosedReasonSchema = z.enum([
  "JUDGMENT",
  "MEDIATION",
  "WITHDRAWAL",
  "SETTLEMENT",
  "RULING",
  "OTHER",
]);

export const supplementSchema = z.object({
  kind: z.enum(["ADD", "FILL", "CORRECT"]),
  target: z.string().max(120),
  reason: z.string().trim().min(1).max(1000),
});
export type SupplementInput = z.infer<typeof supplementSchema>;

export const adminFields = z.object({
  summary: z.string().max(4000),
  closedReason: archiveClosedReasonSchema.or(z.literal("")),
  reasonDetail: z.string().trim().max(80).default(""),
  originals: z.string().trim().max(500).default(""),
  judgmentSummary: z.string().max(2000).default(""),
});
export const archivePreviewSchema = z.object({
  matterId: z.string().cuid(),
  supplement: supplementSchema.optional(),
  fields: adminFields.optional(),
  assignments: z.record(z.string(), z.array(z.string().cuid()).max(200)),
  order: z.array(z.string().cuid()),
});

export const archiveSubmitSchema = z.object({
  supplement: supplementSchema.optional(),
  reasonDetail: z.string().trim().max(80).default(""),
  originals: z.string().trim().max(500).default(""),
  draftRevision: z.number().int().nonnegative(),
  catalogFingerprint: z.string().length(64),
  order: archivePreviewSchema.shape.order,
  matterId: z.string().cuid(),
  summary: z.string().min(1, "结案小结必填").max(4000),
  closedReason: archiveClosedReasonSchema,
  completedAt: z.coerce.date(),
  judgmentSummary: z.string().max(2000).optional().or(z.literal("")),
  checklistItems: z.record(z.string(),
    z.object({
      status: z.enum(["ATTACHED", "MISSING", "NOT_APPLICABLE"]),
      documentIds: z.array(z.string().cuid()).max(200),
      note: z.string().trim().max(1000).default(""),
    }),
  ),
  manualChecks: z.record(z.string(),
    z.object({
      confirmed: z.boolean(),
      note: z.string().trim().max(1000).default(""),
    }),
  ),
  // 必交项缺失时须逐项说明并明确申请例外审批。
  forceWithMissing: z.boolean().default(false),
});

export type ArchiveSubmitInput = z.infer<typeof archiveSubmitSchema>;

export const archiveApproveSchema = z.object({
  archiveId: z.string().cuid(),
  note: z.string().trim().max(500).optional(),
  verificationIds: z.array(z.string().max(120)).max(500),
  exceptionApproved: z.boolean().default(false),
});

export type ArchiveApproveInput = z.infer<typeof archiveApproveSchema>;

export const CLOSED_REASON_CN: Record<z.infer<typeof archiveClosedReasonSchema>, string> = {
  JUDGMENT: "判决",
  MEDIATION: "调解",
  WITHDRAWAL: "撤诉",
  SETTLEMENT: "和解",
  RULING: "裁定",
  OTHER: "其他",
};

const itemNotes = z.record(z.string(), z.string().max(1000));
export const draftSchema = z.object({
  status: z.string().max(30),
  assignments: archivePreviewSchema.shape.assignments,
  versions: z.record(z.string(), z.string().max(96)),
  order: archivePreviewSchema.shape.order,
  details: z
    .object({
      summary: z.string().max(4000),
      completedAt: z.string().max(10),
      closedReason: archiveClosedReasonSchema.or(z.literal("")),
      judgmentSummary: z.string().max(2000),
      itemNotes,
      manualNotes: itemNotes,
      itemStatuses: z.record(z.string(), z.enum(["MISSING", "NOT_APPLICABLE"])),
      change: supplementSchema.extend({ reason: z.string().max(1000) }),
      reasonDetail: z.string().max(80).optional(),
      originals: z.string().max(500).optional(),
    })
    .optional(),
  verification: z.object({ fingerprint: z.string().length(64), manualChecks: z.record(z.string(), z.boolean()) }).optional(),
});
export type ArchiveDraftInput = z.infer<typeof draftSchema>;
export const draftSaveSchema = z.object({
  matterId: z.string().cuid(),
  revision: z.number().int().nonnegative(),
  payload: draftSchema,
});

export const formLabels = {
  intake_form: "收案登记表",
  closing_form: "结案登记表",
  case_summary: "办案小结",
  term_summary: "顾问服务总结",
};
export type FormKind = keyof typeof formLabels;
export const formInput = adminFields.extend({
  matterId: z.string().cuid(),
  kind: z.enum(["intake_form", "closing_form", "case_summary", "term_summary"]),
  confirmHash: z.string().length(64).optional(),
});
