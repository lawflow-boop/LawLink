import type { Prisma } from "@prisma/client";
import type { ReportPeriod } from "./queries";

/** 历史案件没有收案日时才按建档日归期。 */
export function newMatterWhere(period: ReportPeriod, scope: Prisma.MatterWhereInput): Prisma.MatterWhereInput {
  const range = { gte: period.start, lt: period.end };
  return {
    deletedAt: null, AND: [scope],
    OR: [{ intakeDate: range }, { intakeDate: null, createdAt: range }]
  };
}
