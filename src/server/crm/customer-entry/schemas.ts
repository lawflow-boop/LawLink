import { z } from "zod";

export const customerEntryLeadSchema = z.object({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(2000).optional().or(z.literal("")),
  sourceName: z.string().trim().max(80).optional().or(z.literal("")),
  intentLevel: z.enum(["A", "B", "C"]).optional().nullable(),
  nextFollowUpAt: z.coerce.date().optional().nullable(),
});

export const enterpriseCustomerCreateSchema = z
  .object({
    kind: z.literal("ENTERPRISE"),
    enterpriseArchiveId: z.string().cuid(),
    contactName: z.string().trim().max(40).optional().or(z.literal("")),
    contactPhone: z.string().trim().max(30).optional().or(z.literal("")),
    operationId: z.string().uuid(),
    lead: customerEntryLeadSchema,
  })
  .strict();

export const individualCustomerCreateSchema = z
  .object({
    kind: z.literal("INDIVIDUAL"),
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(1).max(30),
    address: z.string().trim().max(200).optional().or(z.literal("")),
    gender: z.enum(["MALE", "FEMALE"]).optional().or(z.literal("")),
    notes: z.string().trim().max(1000).optional().or(z.literal("")),
    existingClientId: z.string().cuid().optional(),
    confirmPossibleDuplicate: z.boolean().default(false),
    operationId: z.string().uuid(),
    lead: customerEntryLeadSchema,
  })
  .strict();

export const salesCustomerCreateSchema = z.discriminatedUnion("kind", [
  enterpriseCustomerCreateSchema,
  individualCustomerCreateSchema,
]);

export const salesCustomerSearchSchema = z
  .object({
    type: z.enum(["ENTERPRISE", "INDIVIDUAL"]),
    query: z.string().trim().max(100).default(""),
    name: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(30).optional(),
  })
  .strict();

export type CustomerEntryLeadInput = z.infer<typeof customerEntryLeadSchema>;
export type EnterpriseCustomerCreateInput = z.infer<
  typeof enterpriseCustomerCreateSchema
>;
export type IndividualCustomerCreateInput = z.infer<
  typeof individualCustomerCreateSchema
>;
export type SalesCustomerCreateInput = z.infer<
  typeof salesCustomerCreateSchema
>;
export type SalesCustomerSearchInput = z.infer<
  typeof salesCustomerSearchSchema
>;
