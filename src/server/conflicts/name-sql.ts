/**
 * 冲突检索候选的 SQL 侧名称归一（2026-12-23 回归修复 P1-02）。
 *
 * 此前候选只靠查询侧探针（原名/归一核/去省域前缀核）做 contains：历史登记名
 * 带括号地域（「星河（广州）科技有限公司」）或查询名带市级前缀（「广州市星河
 * 科技有限公司」）时，候选在进比对算法前就被滤掉，双向归一匹配形同虚设。
 * 这里把与 lib/conflicts/name-normalize.ts 相同的保守归一搬到 SQL 侧，对存储名
 * 归一后做双向包含取候选——候选面是 JS 匹配的超集，命中仍由 nameMatchLevel 分级。
 *
 * 归一步骤与 JS 对齐：全角→半角、去空白、去括号段、按长序剥离组织后缀（三层）、
 * ASCII 小写。不做繁简转换、不去裸地域前缀（与 JS 同口径）。
 * 门槛：正向（存储核⊇查询核）沿用 ≥3 字；反向（查询核⊇存储核）放宽到 ≥2 字
 * ——两字商号简称（「星河」）是真实漏检面；单字仍排除（噪音，精确分支已覆盖同名）。
 */
import { Prisma } from "@prisma/client";
import { normalizeOrgName, stripLeadingRegion } from "@/lib/conflicts/name-normalize";

/** 全角→半角 translate 对照（U+FF01–U+FF5E → 0x21–0x7E，U+3000 → 空格） */
const FULL_WIDTH = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0xff01 + i)).join("") + "　";
const HALF_WIDTH = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i)).join("") + " ";

/** 与 JS ORG_SUFFIXES 同序（长在前）；逐后缀替换避免 POSIX 交替的最长前缀歧义 */
const ORG_SUFFIXES = ["股份有限公司", "有限责任公司", "有限公司", "合伙企业", "集团公司", "公司", "集团"];

/** SQL 表达式：对列值做与 normalizeOrgName 相同的归一 */
export function sqlNormalized(col: Prisma.Sql): Prisma.Sql {
  let e = Prisma.sql`translate(${col}, ${FULL_WIDTH}, ${HALF_WIDTH})`;
  // JS \s 含 Unicode 空白；PG \s 仅 ASCII，用 ARE 的 \u 转义显式补齐
  e = Prisma.sql`regexp_replace(${e}, ${"[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\ufeff]+"}, '', 'g')`;
  e = Prisma.sql`regexp_replace(${e}, ${"\\([^()]*\\)"}, '', 'g')`;
  // JS 循环剥离至稳定；三层嵌套覆盖现实名称（≤3 层后缀），(.+) 守卫「名等于后缀」不剥
  for (let pass = 0; pass < 3; pass++) {
    for (const suf of ORG_SUFFIXES) {
      e = Prisma.sql`regexp_replace(${e}, ${"(.+)" + suf + "$"}, ${"\\1"})`;
    }
  }
  return Prisma.sql`lower(${e})`;
}

/**
 * 归一双向包含的候选 id（支持主名 + 曾用名数组，以及省市剥离后的 ≥3 字核心商号探针）。
 * fromAndWhere 由调用方提供表别名 x、连接与范围条件（案件/收案/删除标记/排除自身），以 WHERE 收尾。
 */
export async function normalizedCandidateIds(
  db: Prisma.TransactionClient,
  names: string | string[],
  fromAndWhere: Prisma.Sql
): Promise<string[]> {
  const rawList = Array.isArray(names) ? names : [names];
  const nqs = [...new Set(rawList.map((n) => normalizeOrgName(n)).filter((n) => n.length >= 2))];
  if (nqs.length === 0) return [];
  const cores = [...new Set(nqs.map((nq) => stripLeadingRegion(nq) ?? (nq.length >= 3 ? nq : "")).filter((c) => c.length >= 3))];
  const candidateNorm = sqlNormalized(Prisma.sql`cand_name`);
  const nqConditions = nqs.map(
    (nq) => Prisma.sql`(
      (char_length(${candidateNorm}) >= 3 AND strpos(${candidateNorm}, ${nq}) > 0)
      OR (char_length(${candidateNorm}) >= 2 AND strpos(${nq}, ${candidateNorm}) > 0)
    )`
  );
  const coreConditions = cores.map(
    (core) => Prisma.sql`(char_length(${candidateNorm}) >= 3 AND strpos(${candidateNorm}, ${core}) > 0)`
  );
  const allConds = [...nqConditions, ...coreConditions];
  const disj = allConds.reduce((acc, cur) => Prisma.sql`${acc} OR ${cur}`);
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT x.id FROM ${fromAndWhere}
    AND EXISTS (
      SELECT 1 FROM unnest(ARRAY[x.name] || COALESCE(x."formerNames", ARRAY[]::text[])) AS cand_name
      WHERE ${disj}
    )`);
  return rows.map((r) => r.id);
}