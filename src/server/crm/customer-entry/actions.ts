"use server";

import {
  previewSalesEnterpriseCandidate,
  searchSalesEnterpriseCandidates,
  searchSalesIndividualDuplicates,
} from "@/server/crm/customer-entry/search";
import { createSalesCustomerWithLead } from "@/server/crm/customer-entry/create";
import type { SalesCustomerCreateInput } from "@/server/crm/customer-entry/schemas";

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

export async function searchSalesIndividualDuplicatesAction(input: {
  name?: string;
  phone?: string;
}) {
  return searchSalesIndividualDuplicates(input);
}

export async function createSalesCustomerWithLeadAction(
  input: SalesCustomerCreateInput,
) {
  return createSalesCustomerWithLead(input);
}
