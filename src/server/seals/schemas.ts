import { z } from "zod";

const sealTypes = [
  "OFFICIAL_SEAL",
  "CONTRACT_SEAL",
  "FINANCE_SEAL",
  "LEGAL_REP_SEAL",
  "CONTRACT_REVIEW_SEAL"
] as const;

export const sealCreateSchema = z.object({
  sealType: z.enum(sealTypes),
  sealTypes: z.array(z.enum(sealTypes)).min(1).max(5).optional(),
  matterId: z.string().cuid().optional().nullable(),
  purposeConfigId: z.string().cuid().optional().nullable(),
  sealDocTypeId: z.string().min(1).optional().nullable(),
  // 2026-09-19：说明＝申请人一句话写清这次为什么盖章，限 60 字；与前端 maxLength 一致，服务端兜底
  purpose: z.string().min(1, "用章事由必填").max(60, "本次用印说明限 60 字"),
  documentTitle: z.string().min(1, "文件标题必填").max(200),
  pageCount: z.coerce.number().int().positive().default(1),
  requireCrossPageSeal: z.coerce.boolean().default(false),
  copies: z.coerce.number().int().positive().default(1),
  urgency: z.enum(["NORMAL", "URGENT"]).default("NORMAL"),
  requestNote: z.string().max(500).optional().or(z.literal("")),
  parentSealRequestId: z.string().cuid().optional().nullable()
});

export const sealApproveSchema = z.object({
  id: z.string().cuid(),
  note: z.string().max(500).optional().or(z.literal(""))
});

export const sealRejectSchema = z.object({
  id: z.string().cuid(),
  reason: z.string().min(1, "请说明驳回原因").max(500)
});

export const sealCancelSchema = z.object({
  id: z.string().cuid(),
  reason: z.string().trim().max(500).optional().or(z.literal(""))
});

export const sealListFilterSchema = z.object({
  scope: z.enum(["mine", "approval", "all"]).default("mine"),
  status: z
    .enum(["PENDING", "APPROVED", "STAMPED", "REJECTED", "CANCELLED"])
    .optional(),
  sealType: z.enum(sealTypes).optional()
});

export type SealCreateInput = z.input<typeof sealCreateSchema>;
