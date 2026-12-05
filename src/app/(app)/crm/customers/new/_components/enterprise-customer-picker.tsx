"use client";

import { useEffect, useId, useRef, useState } from "react";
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
import {
  userFacingActionErrorMessage,
} from "@/lib/action-error";
import {
  normalizeDialableContactPhone,
} from "@/lib/enterprise/contact-phone";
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
const MAX_QUERY_LENGTH = 100;

type PickerPhase =
  | { kind: "idle" }
  | { kind: "tooShort" }
  | { kind: "debouncing" }
  | { kind: "searching" }
  | { kind: "retryingSearch" }
  | {
      kind: "results";
      visibleCount: number;
      total: number;
      hasMore: boolean;
    }
  | { kind: "empty" }
  | { kind: "searchError"; message: string }
  | { kind: "selecting"; candidateId: string }
  | { kind: "retryingPreview"; candidateId: string }
  | { kind: "previewError"; message: string }
  | {
      kind: "selected";
      name: string;
      blocked: boolean;
      blockedReason: string | null;
    };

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

function isPreviewSelectable(preview: SalesEnterprisePreview) {
  return relationMeta(preview.relation.status).selectable;
}

function candidateRegion(item: SalesEnterpriseCandidate) {
  return (
    [item.province, item.city, item.district]
      .filter(Boolean)
      .join(" · ") || "地区未记录"
  );
}

function candidateAccessibleName(item: SalesEnterpriseCandidate) {
  return [
    item.name,
    `统一社会信用代码 ${item.unifiedSocialCreditCode}`,
    `法定代表人 ${item.legalRepresentative ?? "未记录"}`,
    candidateRegion(item),
    `登记状态 ${item.registrationStatus ?? "未记录"}`,
    relationMeta(item.relation.status).label,
  ].join("；");
}

function phaseAnnouncement(phase: PickerPhase) {
  switch (phase.kind) {
    case "idle":
      return "尚未搜索企业";
    case "tooShort":
      return "请输入至少 2 个字符后搜索企业";
    case "debouncing":
      return "等待输入停顿后搜索企业";
    case "searching":
      return "正在搜索企业";
    case "retryingSearch":
      return "正在重试企业检索";
    case "results":
      return phase.hasMore
        ? `检索完成，当前显示 ${phase.visibleCount} 家，共 ${phase.total} 家；可能还有更多，请补充条件`
        : `检索完成，找到 ${phase.visibleCount} 家企业`;
    case "empty":
      return "未找到匹配企业";
    case "searchError":
      return `企业检索失败：${phase.message}`;
    case "selecting":
      return "正在读取企业可信预览";
    case "retryingPreview":
      return "正在重试企业可信预览";
    case "previewError":
      return `企业可信预览失败：${phase.message}`;
    case "selected":
      return phase.blocked
        ? `已读取企业预览，但当前不可提交：${phase.blockedReason}`
        : `已选择 ${phase.name}，请填写联系人信息`;
  }
}

function RelationBadge({
  id,
  status,
}: {
  id?: string;
  status: CustomerRelation["status"];
}) {
  const meta = relationMeta(status);
  return (
    <span
      id={id}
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
  const idPrefix = useId().replaceAll(":", "");
  const queryId = `${idPrefix}-query`;
  const searchHelpId = `${idPrefix}-search-help`;
  const statusId = `${idPrefix}-status`;
  const queryErrorId = `${idPrefix}-query-error`;
  const searchErrorId = `${idPrefix}-search-error`;
  const previewErrorId = `${idPrefix}-preview-error`;
  const previewTitleId = `${idPrefix}-preview-title`;
  const previewWarningId = `${idPrefix}-preview-warning`;
  const contactNameId = `${idPrefix}-contact-name`;
  const contactPhoneId = `${idPrefix}-contact-phone`;
  const contactPhoneErrorId =
    `${idPrefix}-contact-phone-error`;
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<SalesEnterpriseCandidate[]>(
    [],
  );
  const [phase, setPhase] = useState<PickerPhase>({ kind: "idle" });
  const [trustedPreview, setTrustedPreview] =
    useState<SalesEnterprisePreview | null>(null);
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
  const searchRef = useRef<HTMLInputElement | null>(null);
  const previewTitleRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    if (phase.kind === "selected") {
      previewTitleRef.current?.focus();
    }
  }, [phase, trustedPreview]);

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

  const clearIdentityState = (resetContacts: boolean) => {
    previewSequence.current += 1;
    setTrustedPreview(null);
    setLastPreviewCandidate(null);

    const current = valueRef.current;
    const hasSelectedEnterprise = Boolean(
      current.enterpriseId || current.relation,
    );
    const hasContacts = Boolean(
      current.contactName || current.contactPhone,
    );
    if (hasSelectedEnterprise || (resetContacts && hasContacts)) {
      onValueChange({
        ...current,
        enterpriseId: null,
        relation: null,
        ...(resetContacts
          ? { contactName: "", contactPhone: "" }
          : {}),
      });
    }
  };

  const runSearch = async (
    rawQuery: string,
    mode: "normal" | "retry" = "normal",
  ) => {
    clearDebounce();
    const normalizedQuery = normalizeQuery(rawQuery);
    if (queryLength(normalizedQuery) < MIN_QUERY_LENGTH) return;
    if (
      inFlightSearch.current?.query === normalizedQuery &&
      inFlightSearch.current.sequence === requestSequence.current
    ) {
      return;
    }

    clearIdentityState(true);
    const sequence = ++requestSequence.current;
    inFlightSearch.current = {
      query: normalizedQuery,
      sequence,
    };
    setPhase(
      mode === "retry"
        ? { kind: "retryingSearch" }
        : { kind: "searching" },
    );
    setCandidates([]);

    try {
      const response =
        await searchSalesEnterpriseCandidatesAction({
          query: normalizedQuery,
        });
      if (sequence !== requestSequence.current) return;
      setCandidates(response.items);
      if (response.items.length === 0) {
        setPhase({ kind: "empty" });
      } else {
        setPhase({
          kind: "results",
          visibleCount: response.items.length,
          total: response.total,
          hasMore:
            response.atLimit ||
            response.items.length < response.total,
        });
      }
    } catch (caught) {
      if (sequence !== requestSequence.current) return;
      setCandidates([]);
      setPhase({
        kind: "searchError",
        message: userFacingActionErrorMessage(
          caught,
          "企业档案检索失败，请稍后重试",
        ),
      });
    } finally {
      if (inFlightSearch.current?.sequence === sequence) {
        inFlightSearch.current = null;
      }
    }
  };

  const handleQueryChange = (nextQuery: string) => {
    const boundedQuery = nextQuery.slice(0, MAX_QUERY_LENGTH);
    requestSequence.current += 1;
    inFlightSearch.current = null;
    clearDebounce();
    setQuery(boundedQuery);
    setCandidates([]);
    clearIdentityState(true);

    const normalizedQuery = normalizeQuery(boundedQuery);
    const length = queryLength(normalizedQuery);
    if (length === 0) {
      setPhase({ kind: "idle" });
      return;
    }
    if (length < MIN_QUERY_LENGTH) {
      setPhase({ kind: "tooShort" });
      return;
    }

    setPhase({ kind: "debouncing" });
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
    setPhase({ kind: "idle" });
    setTrustedPreview(null);
    setLastPreviewCandidate(null);
    onValueChange(createEmptyEnterpriseCustomerSelection());
    searchRef.current?.focus();
  };

  const selectCandidate = async (
    selectedCandidate: SalesEnterpriseCandidate,
    mode: "normal" | "retry" = "normal",
  ) => {
    if (!relationMeta(selectedCandidate.relation.status).selectable) {
      return;
    }

    const retryingSameIdentity =
      mode === "retry" &&
      lastPreviewCandidate?.id === selectedCandidate.id;
    if (!retryingSameIdentity) {
      clearIdentityState(true);
    }

    const sequence = ++previewSequence.current;
    setLastPreviewCandidate(selectedCandidate);
    setTrustedPreview(null);
    setPhase({
      kind:
        mode === "retry" ? "retryingPreview" : "selecting",
      candidateId: selectedCandidate.id,
    });

    try {
      const preview =
        await previewSalesEnterpriseCandidateAction(
          selectedCandidate.id,
        );
      if (sequence !== previewSequence.current) return;

      setTrustedPreview(preview);
      setCandidates([]);
      const previewMeta = relationMeta(preview.relation.status);
      const selectable = isPreviewSelectable(preview);
      setPhase({
        kind: "selected",
        name: preview.name,
        blocked: !selectable,
        blockedReason: selectable ? null : previewMeta.label,
      });
      if (selectable) {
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
          contactName: "",
          contactPhone: "",
        });
      }
    } catch (caught) {
      if (sequence !== previewSequence.current) return;
      setTrustedPreview(null);
      setPhase({
        kind: "previewError",
        message: userFacingActionErrorMessage(
          caught,
          "企业可信预览读取失败，请稍后重试",
        ),
      });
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

  const canClear =
    Boolean(query) ||
    candidates.length > 0 ||
    Boolean(trustedPreview) ||
    Boolean(value.enterpriseId) ||
    Boolean(value.contactName) ||
    Boolean(value.contactPhone);
  const searchLoading =
    phase.kind === "searching" ||
    phase.kind === "retryingSearch";
  const previewLoading =
    phase.kind === "selecting" ||
    phase.kind === "retryingPreview";
  const searchError =
    phase.kind === "searchError" ? phase.message : null;
  const previewError =
    phase.kind === "previewError" ? phase.message : null;
  const resultsPhase =
    phase.kind === "results" ? phase : null;
  const previewingId =
    phase.kind === "selecting" ||
    phase.kind === "retryingPreview"
      ? phase.candidateId
      : null;
  const previewIsBlocked = Boolean(
    trustedPreview && !isPreviewSelectable(trustedPreview),
  );
  const contactPhoneError =
    value.contactPhone.trim() &&
    !normalizeDialableContactPhone(value.contactPhone)
      ? "联系人电话格式不正确"
      : null;
  const queryTooShort = phase.kind === "tooShort";
  const statusAnnouncement = resultsPhase
    ? `检索完成，当前显示 ${resultsPhase.visibleCount} 家，共 ${resultsPhase.total} 家${
        resultsPhase.hasMore
          ? "；可能还有更多，请补充条件"
          : ""
      }`
    : phaseAnnouncement(phase);
  const searchDescriptionIds = [
    searchHelpId,
    queryTooShort ? queryErrorId : null,
    searchError ? searchErrorId : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={queryId}>搜索企业</Label>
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
          ref={searchRef}
          id={queryId}
          type="search"
          name="enterprise-search"
          inputMode="search"
          autoComplete="off"
          maxLength={MAX_QUERY_LENGTH}
          aria-invalid={queryTooShort}
          aria-describedby={searchDescriptionIds || undefined}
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
      <p
        id={searchHelpId}
        className="text-[11.5px] leading-5 text-[var(--t-muted)]"
      >
        支持企业名称、简称、曾用名、统一社会信用代码、完整电话或法定代表人检索。
        请至少输入 2 个字符。
      </p>
      <p
        id={statusId}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          resultsPhase
            ? "mb-2 text-[12px] text-[var(--t-muted)]"
            : "sr-only",
        )}
      >
        {statusAnnouncement}
      </p>
      {phase.kind === "tooShort" ? (
        <p
          id={queryErrorId}
          className="text-[11.5px] text-[var(--amber)]"
        >
          请至少输入 2 个字符
        </p>
      ) : null}

      {searchLoading ? (
        <div
          className="flex min-h-11 items-center gap-2 rounded-[10px] border border-[var(--bd-subtle)] bg-[var(--bg-sunken)] px-3 text-[13px] text-[var(--t-secondary)]"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          {phase.kind === "retryingSearch"
            ? "正在重试企业检索"
            : "正在搜索企业"}
        </div>
      ) : null}

      {searchError ? (
        <div className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)]">
          <div className="flex items-start gap-2">
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p id={searchErrorId}>
                {searchError}
              </p>
              <Button
                type="button"
                variant="outline"
                className="mt-2 min-h-11"
                aria-describedby={searchErrorId}
                onClick={() => {
                  void runSearch(query, "retry");
                  searchRef.current?.focus();
                }}
              >
                重试搜索
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {phase.kind === "empty" ? (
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
          {resultsPhase?.hasMore ? (
            <p className="mb-2 rounded-[8px] border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-2 text-[12px] text-[var(--amber)]">
              可能还有更多，请补充条件
            </p>
          ) : null}
          <ul
            aria-label="企业搜索结果"
            aria-describedby={statusId}
            className="space-y-2"
          >
            {candidates.map((item) => {
              const meta = relationMeta(item.relation.status);
              const previewing = previewingId === item.id;
              const interactionDisabled =
                !meta.selectable ||
                Boolean(previewingId) ||
                searchLoading;
              const reasonId =
                `${idPrefix}-candidate-${item.id}-reason`;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-disabled={interactionDisabled}
                    aria-busy={previewing}
                    aria-label={candidateAccessibleName(item)}
                    aria-describedby={
                      meta.selectable ? undefined : reasonId
                    }
                    onClick={() => {
                      if (interactionDisabled) return;
                      void selectCandidate(item);
                    }}
                    onKeyDown={(event) => {
                      if (
                        !meta.selectable &&
                        (event.key === "Enter" ||
                          event.key === " ")
                      ) {
                        event.preventDefault();
                      }
                    }}
                    className={cn(
                      "flex min-h-11 w-full flex-col items-stretch gap-2 rounded-[10px] border border-[var(--bd-default)] bg-card px-3 py-2.5 text-left text-sm transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2",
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
                      <RelationBadge
                        id={reasonId}
                        status={item.relation.status}
                      />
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

      {previewLoading ? (
        <div
          className="flex min-h-11 items-center gap-2 rounded-[10px] border border-[var(--bd-subtle)] bg-[var(--bg-sunken)] px-3 text-[13px] text-[var(--t-secondary)]"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          {phase.kind === "retryingPreview"
            ? "正在重试企业可信预览"
            : "正在读取企业可信预览"}
        </div>
      ) : null}

      {previewError ? (
        <div className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)]">
          <p id={previewErrorId}>
            {previewError}
          </p>
          {lastPreviewCandidate ? (
            <Button
              type="button"
              variant="outline"
              className="mt-2 min-h-11"
              aria-describedby={previewErrorId}
              onClick={() => {
                void selectCandidate(
                  lastPreviewCandidate,
                  "retry",
                );
                searchRef.current?.focus();
              }}
            >
              重试预览
            </Button>
          ) : null}
        </div>
      ) : null}

      {trustedPreview ? (
        <section
          aria-labelledby={previewTitleId}
          className="rounded-[10px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] p-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-medium text-[var(--teal)]">
                服务端可信预览
              </p>
              <h3
                ref={previewTitleRef}
                id={previewTitleId}
                tabIndex={-1}
                aria-describedby={
                  previewIsBlocked
                    ? previewWarningId
                    : undefined
                }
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
              id={previewWarningId}
              className="mt-3 rounded-[8px] border border-[var(--red-line)] bg-[var(--red-bg)] px-3 py-2 text-[12.5px] text-[var(--red)]"
            >
              该企业当前不可继续提交，请按上方关系提示处理。
            </p>
          ) : (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={contactNameId}>
                  联系人姓名（选填）
                </Label>
                <Input
                  id={contactNameId}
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
                <Label htmlFor={contactPhoneId}>
                  联系人电话（选填）
                </Label>
                <Input
                  id={contactPhoneId}
                  value={value.contactPhone}
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={30}
                  aria-invalid={Boolean(contactPhoneError)}
                  aria-describedby={
                    contactPhoneError
                      ? contactPhoneErrorId
                      : undefined
                  }
                  onChange={(event) =>
                    updateContact(
                      "contactPhone",
                      event.target.value,
                    )
                  }
                  className="min-h-11"
                  placeholder="如：13800000000"
                />
                {contactPhoneError ? (
                  <p
                    id={contactPhoneErrorId}
                    className="text-[11.5px] leading-5 text-[var(--red)]"
                  >
                    {contactPhoneError}
                  </p>
                ) : null}
              </div>
            </div>
          )}
        </section>
      ) : null}

    </div>
  );
}
