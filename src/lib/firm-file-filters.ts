import type { FirmFileCategory } from "@prisma/client";

export const FIRM_DOC_CATEGORIES: FirmFileCategory[] = ["CONTRACT", "LETTER", "LICENSE", "OTHER_FIRM"];

export type FirmFileQuery = Record<string, string | string[] | undefined>;

// 与客户端 URLSearchParams.get 一致，重复参数取第一项。
function first(value: FirmFileQuery[string]) {
  return Array.isArray(value) ? value[0] : value;
}

export function firmFileFilters(params: FirmFileQuery) {
  const category = first(params.category);
  return {
    category: FIRM_DOC_CATEGORIES.find((item) => item === category),
    search: first(params.q)?.trim() || undefined,
    includeSuperseded: first(params.includeOld) === "1"
  };
}
