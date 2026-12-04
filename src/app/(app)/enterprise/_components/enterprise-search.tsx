"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Building2,
  FileSpreadsheet,
  Filter,
  LoaderCircle,
  RotateCcw,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { EmptyState, PageHeader, Panel } from "@/components/patterns/moan";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDate } from "@/lib/utils";
import { searchEnterpriseArchiveAction } from "@/server/enterprise/client-actions";
import type {
  EnterpriseSearchItem,
  EnterpriseSearchResponse,
} from "@/server/enterprise/actions";
import {
  EnterpriseResultAction,
  EnterpriseResultCard,
} from "./enterprise-result-card";

type Filters = {
  status: string;
  industry: string;
  province: string;
  city: string;
  district: string;
};

const EMPTY_FILTERS: Filters = {
  status: "",
  industry: "",
  province: "",
  city: "",
  district: "",
};

const FILTER_FIELDS: Array<{
  key: keyof Filters;
  label: string;
  placeholder: string;
}> = [
  { key: "status", label: "状态", placeholder: "如：开业或存续" },
  { key: "industry", label: "行业", placeholder: "如：软件和信息技术服务业" },
  { key: "province", label: "省", placeholder: "如：广东省" },
  { key: "city", label: "市", placeholder: "如：深圳市" },
  { key: "district", label: "区", placeholder: "如：南山区" },
];

function normalizeQuery(value: string) {
  return value.normalize("NFKC").trim();
}

function normalizeFilters(filters: Filters): Filters {
  return {
    status: filters.status.normalize("NFKC").trim(),
    industry: filters.industry.normalize("NFKC").trim(),
    province: filters.province.normalize("NFKC").trim(),
    city: filters.city.normalize("NFKC").trim(),
    district: filters.district.normalize("NFKC").trim(),
  };
}

function searchKey(query: string, filters: Filters) {
  return `${normalizeQuery(query)}\u0000${JSON.stringify(normalizeFilters(filters))}`;
}

function filtersActive(filters: Filters) {
  return Object.values(normalizeFilters(filters)).some(Boolean);
}

type ResultGroup = {
  key: "filter" | "exact" | "prefix" | "fuzzy";
  label: string;
  items: EnterpriseSearchItem[];
};

function groupResults(
  items: EnterpriseSearchItem[],
  browseByFilters = false,
): ResultGroup[] {
  if (browseByFilters) {
    return items.length
      ? [{ key: "filter", label: "筛选结果", items }]
      : [];
  }
  const groups: ResultGroup[] = [
    {
      key: "exact",
      label: "高置信精确",
      items: items.filter((item) => item.rank >= 750),
    },
    {
      key: "prefix",
      label: "名称前缀",
      items: items.filter((item) => item.rank >= 700 && item.rank < 750),
    },
    {
      key: "fuzzy",
      label: "模糊匹配",
      items: items.filter((item) => item.rank < 700),
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export function EnterpriseSearch({
  canImportEnterprise = false,
}: {
  canImportEnterprise?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [results, setResults] = useState<EnterpriseSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const requestSeq = useRef(0);
  const inFlight = useRef<{ key: string; seq: number } | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const invalidateCurrentSearch = useCallback(() => {
    requestSeq.current += 1;
    inFlight.current = null;
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    setResults(null);
    setHasSearched(false);
    setError(null);
    setLoading(false);
  }, []);

  const runSearch = useCallback(
    async (nextQuery: string, nextFilters: Filters) => {
      const normalizedQuery = normalizeQuery(nextQuery);
      const queryLength = Array.from(normalizedQuery).length;
      const normalizedFilters = normalizeFilters(nextFilters);
      if (
        queryLength === 1 ||
        (queryLength === 0 && !filtersActive(normalizedFilters))
      ) {
        return;
      }

      const key = searchKey(normalizedQuery, normalizedFilters);
      if (inFlight.current?.key === key) return;

      const seq = ++requestSeq.current;
      inFlight.current = { key, seq };
      setLoading(true);
      setError(null);
      try {
        const response = await searchEnterpriseArchiveAction({
          query: normalizedQuery,
          page: 1,
          filters: normalizedFilters,
        });
        if (seq !== requestSeq.current) return;
        setResults(response);
        setHasSearched(true);
      } catch (caught) {
        if (seq !== requestSeq.current) return;
        setResults(null);
        setHasSearched(false);
        setError(actionErrorMessage(caught) || "检索企业档案失败，请稍后重试");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
        if (inFlight.current?.seq === seq) inFlight.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    const queryLength = Array.from(normalizeQuery(query)).length;
    if (
      queryLength === 1 ||
      (queryLength === 0 && !filtersActive(filters))
    ) {
      return;
    }

    const scheduledQuery = query;
    const scheduledFilters = filters;
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      void runSearch(scheduledQuery, scheduledFilters);
    }, 300);
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
    };
  }, [query, filters, runSearch]);

  const submitImmediately = () => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    void runSearch(query, filters);
  };

  const hasFilters = Object.values(filters).some(Boolean);
  const queryLength = Array.from(normalizeQuery(query)).length;
  const canSubmit =
    queryLength >= 2 || (queryLength === 0 && filtersActive(filters));
  const browseByFilters = queryLength === 0 && hasFilters;
  const minQueryHint = queryLength === 1 ? "请至少输入2个字符" : null;
  const groups = results
    ? groupResults(results.items, browseByFilters)
    : [];
  const resultAnnouncement = loading
    ? "正在检索企业档案"
    : hasSearched && results
      ? `当前显示 ${results.total} 条企业档案`
      : "";

  return (
    <div className="mo-list min-w-0 max-w-full overflow-x-hidden">
      <PageHeader
        title="企业档案"
        sub="按企业名称、简称、统一社会信用代码、完整电话或法定代表人检索，也可只按地区、行业和状态浏览。"
        actions={
          canImportEnterprise ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/admin/enterprise-import">
                <FileSpreadsheet aria-hidden />
                导入爱企查数据
              </Link>
            </Button>
          ) : undefined
        }
      />

      <section className="card mb-4 min-w-0 p-4 sm:p-5" aria-labelledby="enterprise-search-title">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[var(--navy)] text-white shadow-[var(--sh-card)]">
            <Building2 className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div id="enterprise-search-title" className="text-[16px] font-semibold tracking-[-0.01em]">
              专业法律目录检索
            </div>
            <p className="mt-1 text-[12.5px] leading-5 text-[var(--t-muted)]">
              精确匹配优先显示。只填地区、行业或状态也可直接浏览，结果最多 30 条。
            </p>
          </div>
        </div>

        <form
          role="search"
          aria-label="企业档案搜索"
          className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            submitImmediately();
          }}
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="enterprise-query">搜索企业</Label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--t-faint)]"
                aria-hidden
              />
              <Input
                id="enterprise-query"
                type="search"
                inputMode="search"
                autoComplete="off"
                value={query}
                aria-describedby={
                  minQueryHint ? "enterprise-query-min-hint" : undefined
                }
                onChange={(event) => {
                  invalidateCurrentSearch();
                  setQuery(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.nativeEvent.isComposing &&
                    event.nativeEvent.keyCode !== 229
                  ) {
                    event.preventDefault();
                    submitImmediately();
                  }
                }}
                className="min-h-11 pl-9 text-[14px]"
                placeholder="企业名称 / 简称、信用代码、完整电话、法定代表人"
              />
            </div>
            {minQueryHint ? (
              <p
                id="enterprise-query-min-hint"
                aria-live="polite"
                className="text-[11.5px] text-[var(--amber)]"
              >
                {minQueryHint}
              </p>
            ) : null}
          </div>
          <Button
            type="submit"
            className="min-h-11 px-5"
            disabled={loading || !canSubmit}
          >
            {loading ? (
              <>
                <LoaderCircle className="animate-spin" aria-hidden />
                检索中
              </>
            ) : (
              <>
                <Search aria-hidden />
                搜索
              </>
            )}
          </Button>
        </form>

        <div className="mt-3 flex items-center justify-between gap-3">
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 md:hidden"
            aria-expanded={filtersOpen}
            aria-controls="enterprise-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <Filter aria-hidden />
            {filtersOpen ? "收起筛选" : "展开筛选"}
          </Button>
          <p className="text-[11.5px] text-[var(--t-muted)]">
            销售机会与客户关联将在后续 CRM 阶段开放
          </p>
        </div>

        <div
          id="enterprise-filters"
          className={`${filtersOpen ? "grid" : "hidden"} mt-3 gap-3 sm:grid-cols-2 lg:grid-cols-5 md:grid`}
        >
          {FILTER_FIELDS.map((field) => (
            <div key={field.key} className="space-y-1.5">
              <Label htmlFor={`enterprise-filter-${field.key}`}>{field.label}</Label>
              <Input
                id={`enterprise-filter-${field.key}`}
                value={filters[field.key]}
                onChange={(event) => {
                  invalidateCurrentSearch();
                  setFilters((current) => ({
                    ...current,
                    [field.key]: event.target.value,
                  }));
                }}
                className="min-h-11"
                placeholder={field.placeholder}
              />
            </div>
          ))}
        </div>
        {hasFilters ? (
          <div className="mt-3">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                invalidateCurrentSearch();
                setFilters(EMPTY_FILTERS);
              }}
            >
              <RotateCcw aria-hidden />
              重置筛选
            </Button>
          </div>
        ) : null}
      </section>

      <span className="sr-only" role="status" aria-live="polite">
        {resultAnnouncement}
      </span>

      {error ? (
        <div role="alert" className="mb-4 rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)]">
          {error}
        </div>
      ) : null}

      {!loading && !error && hasSearched && results?.atLimit ? (
        <div className="mb-4 rounded-[10px] border border-[var(--amber-line)] bg-[var(--amber-bg)] px-4 py-3 text-[12.5px] text-[var(--amber)]">
          可能还有更多，请补充条件
        </div>
      ) : null}

      {!loading && !error && hasSearched && results?.total === 0 ? (
        <Panel className="min-w-0" flush>
          <EmptyState
            icon={Building2}
            title={
              browseByFilters
                ? "没有符合筛选条件的企业"
                : "没有找到匹配企业，请尝试企业简称、信用代码或完整电话"
            }
            description={
              browseByFilters
                ? "请调整或重置地区、行业和登记状态筛选。"
                : "也可以补充地区、行业或登记状态筛选。"
            }
          />
        </Panel>
      ) : null}

      {!loading && results && results.total > 0 ? (
        <div className="min-w-0 space-y-5" aria-busy={loading}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] text-[var(--t-muted)]">
              本次快照可见 <span className="font-mono text-[var(--t-primary)]">{results.total}</span> 条
            </p>
            <Badge variant="outline">只显示单页结果</Badge>
          </div>
          {groups.map((group) => (
            <EnterpriseResultGroup key={group.key} group={group} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function EnterpriseResultGroup({ group }: { group: ResultGroup }) {
  return (
    <section aria-labelledby={`enterprise-group-${group.key}`}>
      <div className="mb-2 flex items-center gap-2">
        <h2 id={`enterprise-group-${group.key}`} className="h2">
          {group.label}
        </h2>
        <Badge variant={group.key === "exact" ? "teal" : "outline"}>
          {group.items.length}
        </Badge>
      </div>

      <div
        role="region"
        aria-label={`${group.label}桌面搜索结果`}
        className="hidden min-w-0 overflow-hidden md:block"
      >
        <div className="mo-scroll-x max-w-full">
          <table className="mo-table min-w-[1050px]">
            <caption className="sr-only">
              {group.label}桌面搜索结果
            </caption>
            <thead>
              <tr>
                <th>企业名称</th>
                <th>统一社会信用代码</th>
                <th>法定代表人</th>
                <th>地区</th>
                <th>状态</th>
                <th>电话</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {group.items.map((item) => (
                <tr key={item.id}>
                  <td className="max-w-[16rem]">
                    <span className="block truncate font-semibold" title={item.name}>
                      {item.name}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-[var(--t-muted)]">
                      {item.industry ?? "行业未记录"}
                    </span>
                  </td>
                  <td className="whitespace-nowrap font-mono text-[11.5px]">
                    {item.unifiedSocialCreditCode}
                  </td>
                  <td>{item.legalRepresentative ?? "—"}</td>
                  <td className="max-w-[13rem]">
                    {[item.province, item.city, item.district].filter(Boolean).join(" · ") || "—"}
                  </td>
                  <td>
                    <Badge variant="outline">{item.registrationStatus ?? "—"}</Badge>
                  </td>
                  <td className="font-mono">{item.maskedPrimaryPhone ?? "—"}</td>
                  <td className="whitespace-nowrap font-mono text-[11.5px]">
                    {formatDate(item.updatedAt)}
                  </td>
                  <td>
                    <EnterpriseResultAction id={item.id} name={item.name} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div
        role="region"
        aria-label={`${group.label}移动搜索结果`}
        className="grid min-w-0 gap-3 md:hidden"
      >
        {group.items.map((item) => (
          <EnterpriseResultCard key={item.id} item={item} />
        ))}
      </div>
    </section>
  );
}
