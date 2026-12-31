import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { numberKey } from "@/lib/matters/number-search";
import { summarySearch } from "./summary";

export function phoneDigits(query: string) {
  const digits = query.replace(/[\s()+（）\-－–—]/g, "");
  return /^[0-9]+$/.test(digits) ? digits : "";
}

// 请求内复用候选，避免页签计数、列表分别扫描。候选仅在服务端参与后续权限查询。
const findNumberCandidates = cache((key: string) =>
  prisma.$queryRaw<{ id: string }[]>`
      SELECT "matterId" AS id FROM "MatterProcedure"
      WHERE engagement = 'ENGAGED' AND
        strpos(lower(regexp_replace(normalize("caseNumber", NFKC), '[[:space:]()]', '', 'g')), ${key}) > 0
      UNION
      SELECT id FROM "Matter"
      WHERE "deletedAt" IS NULL AND (
        strpos(lower(regexp_replace(normalize("firmCaseNo", NFKC), '[[:space:]()]', '', 'g')), ${key}) > 0 OR
        strpos(lower(regexp_replace(normalize("internalCode", NFKC), '[[:space:]()]', '', 'g')), ${key}) > 0)`
);

/** 案号按概要范围查找，联系人和电话只在详情权限范围内匹配。 */
export async function matterSearch(q: string, detail: Prisma.MatterWhereInput): Promise<Prisma.MatterWhereInput> {
  const digits = phoneDigits(q);
  const fields = ["handlingAgency", "presidingJudge", "presidingJudgeContact", "judgeAssistant", "judgeAssistantContact", "handler", "panel"];
  const alternatives: Prisma.MatterProcedureWhereInput[] = fields.map(field => ({
    [field]: { contains: q, mode: "insensitive" }
  }));
  if (digits) {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "MatterProcedure"
      WHERE strpos(regexp_replace("presidingJudgeContact", '[^0-9]', '', 'g'), ${digits}) > 0
         OR strpos(regexp_replace("judgeAssistantContact", '[^0-9]', '', 'g'), ${digits}) > 0`;
    if (rows.length) alternatives.push({ id: { in: rows.map(r => r.id) } });
  }
  const matches: Prisma.MatterWhereInput[] = [
    summarySearch(q), { AND: [detail, { procedures: { some: { OR: alternatives } } }] }
  ];
  // 格式化编号额外取候选；最终仍由列表和全局搜索的案件概要范围限制。
  const key = numberKey(q);
  if (/\d/.test(key)) {
    const numbers = await findNumberCandidates(key);
    if (numbers.length) matches.push({ id: { in: numbers.map(n => n.id) } });
  }
  return { OR: matches };
}
