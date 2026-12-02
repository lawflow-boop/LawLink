import { cleanEnterpriseText } from "@/lib/enterprise/normalize";

export const AIQICHA_HEADER_ROW = 3;
export const AIQICHA_COLUMN_COUNT = 27;

export const AIQICHA_COLUMNS = [
  { key: "name", header: "企业名称" },
  { key: "registrationStatus", header: "经营状态" },
  { key: "legalRepresentative", header: "法定代表人" },
  { key: "registeredCapital", header: "注册资本" },
  { key: "paidCapital", header: "实缴资本" },
  { key: "establishedAt", header: "成立日期" },
  { key: "approvedAt", header: "核准日期" },
  { key: "businessTerm", header: "营业期限" },
  { key: "province", header: "所属省份" },
  { key: "city", header: "所属城市" },
  { key: "district", header: "所属区县" },
  { key: "phone", header: "电话" },
  { key: "morePhones", header: "更多电话" },
  { key: "email", header: "邮箱" },
  { key: "moreEmails", header: "更多邮箱" },
  { key: "uscc", header: "统一社会信用代码" },
  { key: "taxpayerId", header: "纳税人识别号" },
  { key: "registrationNumber", header: "工商注册号" },
  { key: "organizationCode", header: "组织机构代码" },
  { key: "insuredCount", header: "参保人数" },
  { key: "enterpriseType", header: "企业类型" },
  { key: "industry", header: "所属行业" },
  { key: "formerNames", header: "曾用名" },
  { key: "registeredAddress", header: "注册地址" },
  { key: "annualReportAddress", header: "最新年报地址" },
  { key: "website", header: "网址" },
  { key: "businessScope", header: "经营范围" },
] as const satisfies readonly {
  key: string;
  header: string;
}[];

export type AiqichaColumn = (typeof AIQICHA_COLUMNS)[number];
export type AiqichaColumnKey = AiqichaColumn["key"];

export const AIQICHA_HEADERS = AIQICHA_COLUMNS.map(
  (column) => column.header,
) as readonly string[];

export const AIQICHA_COLUMN_NUMBER = Object.freeze(
  Object.fromEntries(
    AIQICHA_COLUMNS.map((column, index) => [column.key, index + 1]),
  ),
) as Readonly<Record<AiqichaColumnKey, number>>;

export type AiqichaHeaderValidation =
  | { ok: true }
  | {
      ok: false;
      column: number;
      header: string;
      reason: "MISMATCH" | "EXTRA_COLUMN";
    };

export function validateAiqichaHeaders(
  values: readonly (string | null | undefined)[],
): AiqichaHeaderValidation {
  for (let index = 0; index < AIQICHA_COLUMN_COUNT; index += 1) {
    const expected = AIQICHA_HEADERS[index];
    const actual = cleanEnterpriseText(values[index]);
    if (actual !== expected) {
      return {
        ok: false,
        column: index + 1,
        header: expected,
        reason: "MISMATCH",
      };
    }
  }

  for (let index = AIQICHA_COLUMN_COUNT; index < values.length; index += 1) {
    if (cleanEnterpriseText(values[index])) {
      return {
        ok: false,
        column: index + 1,
        header: "",
        reason: "EXTRA_COLUMN",
      };
    }
  }

  return { ok: true };
}
