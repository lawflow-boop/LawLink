"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Building2,
  LoaderCircle,
  RotateCcw,
  Search,
} from "lucide-react";
import {
  FieldGrid,
  FieldItem,
} from "@/components/patterns/moan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { actionErrorMessage } from "@/lib/action-error";
import { cn } from "@/lib/utils";
import {
  previewSalesEnterpriseCandidateAction,
  searchSalesEnterpriseCandidatesAction,
} from "@/server/crm/customer-entry/actions";
import type {
  SalesEnterpriseCandidate,
  SalesEnterprisePreview,
} from "@/server/crm/customer-entry/search";
import type { CustomerRelation } from "@/server/crm/customer-entry/status";

const SEARCH_DEBOUNCE_MS = 300;
const MIN_QUERY_LENGTH = 2;

export type EnterpriseCustomerPickerValue = {
  enterpriseId: string | null;
  contactName: string;
  contactPhone: string;
  relation: CustomerRelation | null;
};

export type EnterpriseCustomerPickerProps = {
  canSearchEnterprise: boolean;
  value: EnterpriseCustomerPickerValue;
  onValueChange: (value: EnterpriseCustomerPickerValue) => void;
};

export function createEmptyEnterpriseCustomerSelection(): EnterpriseCustomerPickerValue {
  return {
    enterpriseId: null,
    contactName: "",
    contactPhone: "",
    relation: null,
  };
}

const RELATION_META: Record<
  CustomerRelation["status"],
  {
    label: string;
    selectable: boolean;
    className: string;
  }
> = {
  NEW: {
    label: "新客户，可创建",
    selectable: true,
    className:
      "border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]",
  },
  REUSE: {
    label: "已有客户档案，可复用",
    selectable: true,
    className:
      "border-[var(--blue-line)] bg-[var(--blue-bg)] text-[var(--blue)]",
  },
  OWN_OPEN: {
    label: "继续跟进",
    selectable: true,
    className:
      "border-[var(--teal-line)] bg-[var(--teal-soft)] text-[var(--teal-deep)]",
  },
  OTHER_OPEN: {
    label: "已有其他销售正在跟进",
    selectable: false,
    className:
      "border-[var(--red-line)] bg-[var(--red-bg)] text-[var(--red)]",
  },
  INACTIVE: {
    label: "企业档案已停用，暂不可选择",
    selectable: false,
    className:
      "border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)]",
  },
  MULTIPLE_CLIENTS: {
    label: "存在多个客户档案，请联系管理员合并",
    selectable: false,
    className:
      "border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)]",
  },
};

function normalizeQuery(value: string) {
  return value.normalize("NFKC").trim();
}

function queryLength(value: string) {
  return Array.from(normalizeQuery(value)).length;
}

function relationMeta(status: CustomerRelation["status"]) {
  return RELATION_META[status];
}

function RelationBadge({
  status,
}: {
  status: CustomerRelation["status"];
}) {
  const meta = relationMeta(status);
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-[2px] text-[11px] font-[550]",
        meta.className,
      )}
    >
      {meta.label}
    </span>
  );
}

export function EnterpriseCustomerPicker(
  props: EnterpriseCustomerPickerProps,
) {
  if (!props.canSearchEnterprise) {
    return (
      <div
        role="status"
        className="rounded-[10px] border border-dashed border-[var(--bd-default)] bg-[var(--bg-sunken)] px-4 py-3 text-sm text-[var(--t-secondary)]"
      >
        当前账号无企业档案检索权限，请选择个人客户。
      </div>
    );
  }

  return <EnterpriseCustomerPickerContent {...props} />;
}

function EnterpriseCustomerPickerContent({
  value,
  onValueChange,
}: EnterpriseCustomerPickerProps) {
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<SalesEnterpriseCandidate[]>(
    [],
  );
  const [hasSearched, setHasSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [trustedPreview, setTrustedPreview] =
    useState<SalesEnterprisePreview | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [lastPreviewCandidate, setLastPreviewCandidate] =
    useState<SalesEnterpriseCandidate | null>(null);

  const requestSequence = useRef(0);
  const previewSequence = useRef(0);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const inFlightSearch = useRef<{
    query: string;
    sequence: number;
  } | null>(null);
  const valueRef = useRef(value);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    return () => {
      requestSequence.current += 1;
      previewSequence.current += 1;
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
    };
  }, []);

  const clearDebounce = () => {
    if (!debounceTimer.current) return;
    clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
  };

  const clearTransientSelection = (resetContacts: boolean) => {
    previewSequence.current += 1;
    setTrustedPreview(null);
    setPreviewingId(null);
    setPreviewError(null);
    setLastPreviewCandidate(null);

    if (valueRef.current.enterpriseId || valueRef.current.relation) {
      onValueChange({
        ...valueRef.current,
        enterpriseId: null,
        relation: null,
        ...(resetContacts
          ? { contactName: "", contactPhone: "" }
          : {}),
      });
    } else if (
      resetContacts &&
      (valueRef.current.contactName || valueRef.current.contactPhone)
    ) {
      onValueChange({
        ...valueRef.current,
        contactName: "",
        contactPhone: "",
      });
    }
  };

  const runSearch = async (rawQuery: string) => {
    clearDebounce();
    const normalizedQuery = normalizeQuery(rawQuery);
    if (queryLength(normalizedQuery) < MIN_QUERY_LENGTH) return;
    if (
      inFlightSearch.current?.query === normalizedQuery &&
      inFlightSearch.current.sequence === requestSequence.current
    ) {
      return;
    }

    const sequence = ++requestSequence.current;
    inFlightSearch.current = {
      query: normalizedQuery,
      sequence,
    };
    setSearching(true);
    setSearchError(null);
    setCandidates([]);
    setHasSearched(false);

    try {
      const response =
        await searchSalesEnterpriseCandidatesAction({
          query: normalizedQuery,
        });
      if (sequence !== requestSequence.current) return;
      setCandidates(response.items);
      setHasSearched(true);
    } catch (caught) {
      if (sequence !== requestSequence.current) return;
      setCandidates([]);
      setHasSearched(false);
      setSearchError(
        actionErrorMessage(caught) ||
          "企业档案检索失败，请稍后重试",
      );
    } finally {
      if (sequence === requestSequence.current) {
        setSearching(false);
        if (inFlightSearch.current?.sequence === sequence) {
          inFlightSearch.current = null;
        }
      }
    }
  };

  const handleQueryChange = (nextQuery: string) => {
    requestSequence.current += 1;
    inFlightSearch.current = null;
    clearDebounce();
    setQuery(nextQuery);
    setCandidates([]);
    setHasSearched(false);
    setSearching(false);
    setSearchError(null);
    clearTransientSelection(false);

    const normalizedQuery = normalizeQuery(nextQuery);
    if (queryLength(normalizedQuery) < MIN_QUERY_LENGTH) return;

    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      void runSearch(normalizedQuery);
    }, SEARCH_DEBOUNCE_MS);
  };

  const clearAll = () => {
    requestSequence.current += 1;
    previewSequence.current += 1;
    inFlightSearch.current = null;
    clearDebounce();
    setQuery("");
    setCandidates([]);
    setHasSearched(false);
    setSearching(false);
    setSearchError(null);
    setTrustedPreview(null);
    setPreviewingId(null);
    setPreviewError(null);
    setLastPreviewCandidate(null);
    onValueChange(createEmptyEnterpriseCustomerSelection());
  };

  const selectCandidate = async (
    selectedCandidate: SalesEnterpriseCandidate,
  ) => {
    if (!relationMeta(selectedCandidate.relation.status).selectable) {
      return;
    }

    const sequence = ++previewSequence.current;
    setLastPreviewCandidate(selectedCandidate);
    setPreviewingId(selectedCandidate.id);
    setPreviewError(null);
    setTrustedPreview(null);
    if (valueRef.current.enterpriseId || valueRef.current.relation) {
      onValueChange({
        ...valueRef.current,
        enterpriseId: null,
        relation: null,
      });
    }

    try {
      const preview =
        await previewSalesEnterpriseCandidateAction(
          selectedCandidate.id,
        );
      if (sequence !== previewSequence.current) return;

      setTrustedPreview(preview);
      setCandidates([]);
      setHasSearched(false);
      if (relationMeta(preview.relation.status).selectable) {
        onValueChange({
          ...valueRef.current,
          enterpriseId: preview.id,
          relation: preview.relation,
        });
      } else {
        onValueChange({
          ...valueRef.current,
          enterpriseId: null,
          relation: null,
        });
      }
    } catch (caught) {
      if (sequence !== previewSequence.current) return;
      setTrustedPreview(null);
      setPreviewError(
        actionErrorMessage(caught) ||
          "企业可信预览读取失败，请稍后重试",
      );
    } finally {
      if (sequence === previewSequence.current) {
        setPreviewingId(null);
      }
    }
  };

  const updateContact = (
    field: "contactName" | "contactPhone",
    nextValue: string,
  ) => {
    onValueChange({
      ...value,
      [field]: nextValue,
    });
  };

  const queryLengthValue = queryLength(query);
  const canClear =
    Boolean(query) ||
    candidates.length > 0 ||
    Boolean(trustedPreview) ||
    Boolean(value.enterpriseId) ||
    Boolean(value.contactName) ||
    Boolean(value.contactPhone);
  const previewIsBlocked = Boolean(
    trustedPreview &&
      !relationMeta(trustedPreview.relation.status).selectable,
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor="sales-enterprise-query">搜索企业</Label>
        {canClear ? (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 px-2"
            onClick={clearAll}
          >
            <RotateCcw aria-hidden />
            清空搜索与选择
          </Button>
        ) : null}
      </div>

      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--t-faint)]"
        />
        <Input
          id="sales-enterprise-query"
          type="search"
          name="enterprise-search"
          inputMode="search"
          autoComplete="off"
          value={query}
          onChange={(event) => handleQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
              void runSearch(query);
            }
          }}
          className="min-h-11 pl-9 text-[14px]"
          placeholder="输入企业名称、统一社会信用代码或完整电话"
        />
      </div>
      <p className="text-[11.5px] leading-5 text-[var(--t-muted)]">
        支持企业名称、简称、曾用名、统一社会信用代码、完整电话或法定代表人检索。
        请至少输入 2 个字符。
      </p>
      {queryLengthValue === 1 ? (
        <p
          role="status"
          aria-live="polite"
          className="text-[11.5px] text-[var(--amber)]"
        >
          请至少输入 2 个字符
        </p>
      ) : null}

      {searching ? (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-11 items-center gap-2 rounded-[10px] border border-[var(--bd-subtle)] bg-[var(--bg-sunken)] px-3 text-[13px] text-[var(--t-secondary)]"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          正在搜索企业
        </div>
      ) : null}

      {searchError ? (
        <div
          role="alert"
          className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)]"
        >
          <div className="flex items-start gap-2">
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p>{searchError}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-2 min-h-11"
                onClick={() => void runSearch(query)}
              >
                重试搜索
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {!searching && !searchError && hasSearched && candidates.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-[var(--bd-default)] bg-[var(--bg-sunken)] px-4 py-5">
          <div className="flex items-start gap-3">
            <Building2
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 text-[var(--t-muted)]"
            />
            <div>
              <p className="text-sm font-semibold text-foreground">
                未找到匹配企业
              </p>
              <p className="mt-1 text-[12.5px] leading-5 text-[var(--t-muted)]">
                也可以切换为个人客户继续建档
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <div>
          <p
            aria-live="polite"
            className="mb-2 text-[12px] text-[var(--t-muted)]"
          >
            找到 {candidates.length} 家企业
          </p>
          <ul aria-label="企业候选" className="space-y-2">
            {candidates.map((item) => {
              const meta = relationMeta(item.relation.status);
              const previewing = previewingId === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={!meta.selectable || Boolean(previewingId)}
                    aria-busy={previewing}
                    aria-label={`${item.name}，${meta.label}`}
                    onClick={() => void selectCandidate(item)}
                    className={cn(
                      "flex min-h-11 w-full flex-col items-stretch gap-2 rounded-[10px] border border-[var(--bd-default)] bg-card px-3 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2",
                      meta.selectable
                        ? "text-foreground hover:border-[var(--bd-strong)] hover:bg-[var(--bg-hover)]"
                        : "cursor-not-allowed border-dashed bg-[var(--bg-sunken)] text-[var(--t-secondary)] opacity-80",
                    )}
                  >
                    <span className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">
                          {item.name}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[11.5px] text-[var(--t-muted)]">
                          {item.unifiedSocialCreditCode}
                        </span>
                      </span>
                      <RelationBadge status={item.relation.status} />
                    </span>
                    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-[var(--t-muted)]">
                      <span>
                        法定代表人：{item.legalRepresentative ?? "—"}
                      </span>
                      <span>
                        {[item.province, item.city, item.district]
                          .filter(Boolean)
                          .join(" · ") || "地区未记录"}
                      </span>
                      <span>
                        登记状态：{item.registrationStatus ?? "—"}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {previewingId ? (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-11 items-center gap-2 rounded-[10px] border border-[var(--bd-subtle)] bg-[var(--bg-sunken)] px-3 text-[13px] text-[var(--t-secondary)]"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          正在读取企业可信预览
        </div>
      ) : null}

      {previewError ? (
        <div
          role="alert"
          className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)]"
        >
          <p>{previewError}</p>
          {lastPreviewCandidate ? (
            <Button
              type="button"
              variant="outline"
              className="mt-2 min-h-11"
              onClick={() => void selectCandidate(lastPreviewCandidate)}
            >
              重试预览
            </Button>
          ) : null}
        </div>
      ) : null}

      {trustedPreview ? (
        <section
          aria-labelledby="trusted-enterprise-preview-title"
          className="rounded-[10px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] p-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-medium text-[var(--teal)]">
                服务端可信预览
              </p>
              <h3
                id="trusted-enterprise-preview-title"
                className="mt-1 text-sm font-semibold text-foreground"
              >
                已选择企业
              </h3>
            </div>
            <RelationBadge status={trustedPreview.relation.status} />
          </div>

          <FieldGrid cols={2} className="mt-3">
            <FieldItem label="企业名称">
              {trustedPreview.name}
            </FieldItem>
            <FieldItem label="统一社会信用代码" mono>
              {trustedPreview.unifiedSocialCreditCode}
            </FieldItem>
            <FieldItem label="法定代表人">
              {trustedPreview.legalRepresentative ?? "—"}
            </FieldItem>
            <FieldItem label="登记状态">
              {trustedPreview.registrationStatus ?? "—"}
            </FieldItem>
            <FieldItem label="注册地址" wide>
              {trustedPreview.registeredAddress ?? "—"}
            </FieldItem>
            <FieldItem label="行业">
              {trustedPreview.industry ?? "—"}
            </FieldItem>
            <FieldItem label="企业主电话" mono>
              {trustedPreview.maskedPrimaryPhone ?? "—"}
            </FieldItem>
          </FieldGrid>

          {previewIsBlocked ? (
            <p
              role="alert"
              className="mt-3 rounded-[8px] border border-[var(--red-line)] bg-[var(--red-bg)] px-3 py-2 text-[12.5px] text-[var(--red)]"
            >
              该企业当前不可继续提交，请按上方关系提示处理。
            </p>
          ) : (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sales-enterprise-contact-name">
                  联系人姓名（选填）
                </Label>
                <Input
                  id="sales-enterprise-contact-name"
                  value={value.contactName}
                  inputMode="text"
                  autoComplete="name"
                  maxLength={40}
                  onChange={(event) =>
                    updateContact(
                      "contactName",
                      event.target.value,
                    )
                  }
                  className="min-h-11"
                  placeholder="如：王经理"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sales-enterprise-contact-phone">
                  联系人电话（选填）
                </Label>
                <Input
                  id="sales-enterprise-contact-phone"
                  value={value.contactPhone}
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={30}
                  onChange={(event) =>
                    updateContact(
                      "contactPhone",
                      event.target.value,
                    )
                  }
                  className="min-h-11"
                  placeholder="如：13800000000"
                />
              </div>
            </div>
          )}
        </section>
      ) : null}

      {queryLengthValue >= MIN_QUERY_LENGTH &&
      !searching &&
      !hasSearched &&
      !searchError ? (
        <p className="sr-only" role="status" aria-live="polite">
          等待输入停顿后搜索企业
        </p>
      ) : null}
    </div>
  );
}
