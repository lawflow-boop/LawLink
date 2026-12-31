import type { Prisma } from "@prisma/client";

// 早期原合同未填 amendmentType。终止协议、已被生效协议替代的版本均不作为覆盖依据。
export const currentContract = {
  status: "ACTIVE",
  signedAt: { not: null },
  OR: [{ amendmentType: null }, { amendmentType: { not: "TERMINATION" } }],
  amendments: { none: { status: "ACTIVE" } }
} satisfies Prisma.BillingWhereInput;
