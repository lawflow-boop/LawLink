"use server";

import { ActionError } from "@/lib/action-error";
import {
  previewSalesEnterpriseCandidate,
  searchSalesEnterpriseCandidates,
  searchSalesIndividualDuplicates,
} from "@/server/crm/customer-entry/search";
import { createSalesCustomerWithLead } from "@/server/crm/customer-entry/create";
import {
  INDIVIDUAL_DUPLICATE_INPUT_INVALID,
  salesIndividualDuplicateSearchSchema,
  type SalesCustomerCreateInput,
  type SalesIndividualDuplicateSearchInput,
} from "@/server/crm/customer-entry/schemas";

export async function searchSalesEnterpriseCandidatesAction(input: {
  query: string;
}) {
  return searchSalesEnterpriseCandidates(input);
}

export async function previewSalesEnterpriseCandidateAction(
  enterpriseId: string,
) {
  return previewSalesEnterpriseCandidate(enterpriseId);
}

export async function searchSalesIndividualDuplicatesAction(
  input: SalesIndividualDuplicateSearchInput,
) {
  const parsed =
    salesIndividualDuplicateSearchSchema.safeParse(input);
  if (!parsed.success) {
    throw new ActionError(INDIVIDUAL_DUPLICATE_INPUT_INVALID);
  }
  return searchSalesIndividualDuplicates(parsed.data);
}

export async function createSalesCustomerWithLeadAction(
  input: SalesCustomerCreateInput,
) {
  return createSalesCustomerWithLead(input);
}
