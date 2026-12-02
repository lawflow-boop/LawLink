"use server";

import {
  searchEnterprises,
  type SearchEnterprisesInput,
} from "@/server/enterprise/actions";
import {
  revealEnterpriseEmail,
  revealEnterprisePhone,
} from "@/server/enterprise/access";

export async function searchEnterpriseArchiveAction(
  input: SearchEnterprisesInput,
) {
  return searchEnterprises(input);
}

export async function revealEnterprisePhoneAction(phoneId: string) {
  return revealEnterprisePhone(phoneId);
}

export async function revealEnterpriseEmailAction(emailId: string) {
  return revealEnterpriseEmail(emailId);
}
