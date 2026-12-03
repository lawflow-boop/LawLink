import { z } from "zod";

export const salesLeadStageSchema = z.enum([
  "NEW",
  "CONTACTED",
  "NEED_CONFIRMED",
  "VISIT_BOOKED",
  "VISITED",
  "HANDED_TO_LAWYER",
  "CONVERTED",
  "NURTURING",
  "LOST",
]);

export const createSalesLeadSchema = z.object({
  clientId: z.string().cuid(),
  title: z.string().trim().min(1, "请填写咨询事项").max(160),
  summary: z.string().trim().max(2000).optional().or(z.literal("")),
  sourceName: z.string().trim().max(80).optional().or(z.literal("")),
  ownerId: z.string().cuid().optional().or(z.literal("")),
  stage: salesLeadStageSchema.default("NEW"),
  intentLevel: z.enum(["A", "B", "C"]).optional().nullable(),
  nextFollowUpAt: z.coerce.date().optional().nullable(),
});

export const salesLeadListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  scope: z.enum(["mine", "all", "pool"]).default("mine"),
  stage: salesLeadStageSchema.optional(),
  intentLevel: z.enum(["A", "B", "C"]).optional(),
  ownerId: z.string().cuid().optional(),
  poolStatus: z.enum(["OWNED", "WARNING", "POOL", "CLOSED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

export type CreateSalesLeadInput = z.infer<typeof createSalesLeadSchema>;
export type SalesLeadListQuery = z.infer<typeof salesLeadListQuerySchema>;
