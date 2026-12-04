"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  LoaderCircle,
  ShieldAlert,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { actionErrorMessage } from "@/lib/action-error";
import {
  normalizeIndividualInputPhone,
} from "@/lib/enterprise/contact-phone";
import { searchSalesIndividualDuplicatesAction } from "@/server/crm/customer-entry/actions";
import type { SalesIndividualDuplicate } from "@/server/crm/customer-entry/search";
import type { CustomerRelation } from "@/server/crm/customer-entry/status";

const SEARCH_DEBOUNCE_MS = 300;
const NAME_MAX_LENGTH = 120;
const PHONE_MAX_LENGTH = 30;
const ADDRESS_MAX_LENGTH = 200;
const NOTES_MAX_LENGTH = 1000;
const DUPLICATE_SEARCH_FALLBACK =
  "个人客户查重失败，请稍后重试";
const ACTION_ERROR_PREFIX = "ACTION_ERROR:";
const UNUSABLE_STRONG_DUPLICATE_MESSAGE =
  "匹配到已有客户，但当前状态无法继续，请联系管理员/销售负责人";

export type IndividualCustomerGender = "" | "MALE" | "FEMALE";

export type IndividualCustomerSelectedRelation =
  | {
      status: "REUSE";
      clientId: string;
    }
  | {
      status: "OWN_OPEN";
      clientId: string;
      leadId: string;
    };

export type IndividualCustomerSubmissionState =
  | "INCOMPLETE"
  | "CHECKING"
  | "STRONG_DUPLICATE"
  | "WEAK_DUPLICATE"
  | "BLOCKED"
  | "READY_EXISTING"
  | "READY_NEW";

export type IndividualCustomerFormValue = {
  name: string;
  phone: string;
  address: string;
  gender: IndividualCustomerGender;
  notes: string;
  existingClientId: string | null;
  confirmPossibleDuplicate: boolean;
  selectedRelation: IndividualCustomerSelectedRelation | null;
  submissionState: IndividualCustomerSubmissionState;
};

export type IndividualCustomerFormProps = {
  value: IndividualCustomerFormValue;
  onValueChange: (value: IndividualCustomerFormValue) => void;
  submitError?: string | null;
};

export type IndividualCustomerSubmitFields = Pick<
  IndividualCustomerFormValue,
  | "name"
  | "phone"
  | "address"
  | "gender"
  | "notes"
  | "existingClientId"
  | "confirmPossibleDuplicate"
>;

type DuplicatePhase =
  | { kind: "idle" }
  | { kind: "debouncing" }
  | { kind: "searching" }
  | { kind: "retrying" }
  | {
      kind: "results";
      items: SalesIndividualDuplicate[];
    }
  | { kind: "empty" }
  | { kind: "error"; message: string };

type DuplicateSearchInput = {
  name?: string;
  phone?: string;
};

const RELATION_META: Record<
  CustomerRelation["status"],
  {
    label: string;
    creatable: boolean;
  }
> = {
  // The current individual search reads only active clients and emits
  // REUSE/OWN_OPEN/OTHER_OPEN. NEW/INACTIVE/MULTIPLE_CLIENTS remain closed
  // fallbacks so a future DTO widening cannot turn them into submit actions.
  NEW: {
    label: "系统未返回可用客户标识，请重新检索",
    creatable: false,
  },
  REUSE: {
    label: "已有客户档案",
    creatable: true,
  },
  OWN_OPEN: {
    label: "继续跟进",
    creatable: true,
  },
  OTHER_OPEN: {
    label: "已有其他销售正在跟进，当前不可创建",
    creatable: false,
  },
  INACTIVE: {
    label: "客户档案已停用，当前不可创建",
    creatable: false,
  },
  MULTIPLE_CLIENTS: {
    label: "存在多个客户档案，需联系管理员合并",
    creatable: false,
  },
};

export function createEmptyIndividualCustomerSelection(): IndividualCustomerFormValue {
  return {
    name: "",
    phone: "",
    address: "",
    gender: "",
    notes: "",
    existingClientId: null,
    confirmPossibleDuplicate: false,
    selectedRelation: null,
    submissionState: "INCOMPLETE",
  };
}

export function toIndividualCustomerSubmitFields(
  value: IndividualCustomerFormValue,
): IndividualCustomerSubmitFields {
  const selectedRelationIsSafe =
    value.selectedRelation?.status === "REUSE" ||
    value.selectedRelation?.status === "OWN_OPEN";
  const hasMatchingExistingSelection =
    Boolean(value.existingClientId) &&
    selectedRelationIsSafe &&
    value.selectedRelation?.clientId === value.existingClientId;
  const existingClientId = hasMatchingExistingSelection
    ? value.existingClientId
    : null;

  return {
    name: value.name,
    phone: value.phone,
    address: value.address,
    gender: value.gender,
    notes: value.notes,
    existingClientId,
    confirmPossibleDuplicate: value.existingClientId
      ? false
      : value.selectedRelation
        ? false
        : value.confirmPossibleDuplicate,
  };
}

function bounded(value: string, maxLength: number) {
  return value.slice(0, maxLength);
}

function normalizedName(value: string) {
  return value.normalize("NFKC").trim();
}

function identityKey(name: string, phone: string) {
  return `${normalizedName(name)}\u0000${normalizeIndividualInputPhone(phone) ?? ""}`;
}

function duplicateSearchInput(
  value: IndividualCustomerFormValue,
): DuplicateSearchInput | null {
  const name = normalizedName(value.name);
  const validPhone = normalizeIndividualInputPhone(value.phone);
  if (value.phone.trim() && !validPhone) return null;
  if (!name && !validPhone) return null;
  return {
    ...(name ? { name } : {}),
    ...(validPhone ? { phone: validPhone } : {}),
  };
}

function selectedRelationFor(
  item: SalesIndividualDuplicate,
): IndividualCustomerSelectedRelation | null {
  if (item.matchStrength !== "STRONG") return null;
  if (item.relation.status === "REUSE") {
    return {
      status: "REUSE",
      clientId: item.relation.clientId,
    };
  }
  if (item.relation.status === "OWN_OPEN") {
    return {
      status: "OWN_OPEN",
      clientId: item.relation.clientId,
      leadId: item.relation.leadId,
    };
  }
  return null;
}

function duplicateSearchErrorMessage(error: unknown) {
  if (!(error instanceof Error)) return DUPLICATE_SEARCH_FALLBACK;

  const digest = (error as Error & { digest?: unknown }).digest;
  if (
    typeof digest !== "string" ||
    !digest.startsWith(ACTION_ERROR_PREFIX)
  ) {
    return DUPLICATE_SEARCH_FALLBACK;
  }

  const message = actionErrorMessage(error).trim();
  if (
    !message ||
    !/\p{Script=Han}/u.test(message) ||
    /[A-Za-z]{3,}/.test(message)
  ) {
    return DUPLICATE_SEARCH_FALLBACK;
  }

  return `查重失败：${message}`;
}

function isCreationBlocked(item: SalesIndividualDuplicate) {
  return !RELATION_META[item.relation.status].creatable;
}

function hasSelection(value: IndividualCustomerFormValue) {
  return Boolean(
    value.existingClientId ||
      value.confirmPossibleDuplicate ||
      value.selectedRelation,
  );
}

function deriveSubmissionState(
  value: IndividualCustomerFormValue,
  phase: DuplicatePhase,
): IndividualCustomerSubmissionState {
  if (
    !normalizedName(value.name) ||
    !normalizeIndividualInputPhone(value.phone)
  ) {
    return "INCOMPLETE";
  }

  if (
    value.existingClientId &&
    value.selectedRelation &&
    (value.selectedRelation.status === "REUSE" ||
      value.selectedRelation.status === "OWN_OPEN") &&
    value.selectedRelation.clientId === value.existingClientId
  ) {
    return "READY_EXISTING";
  }

  if (value.existingClientId || value.selectedRelation) {
    return "BLOCKED";
  }

  if (phase.kind === "error") {
    return "BLOCKED";
  }

  if (phase.kind === "results") {
    const strongItems = phase.items.filter(
      (item) => item.matchStrength === "STRONG",
    );
    if (strongItems.length > 0) {
      return strongItems.some((item) => selectedRelationFor(item))
        ? "STRONG_DUPLICATE"
        : "BLOCKED";
    }
    if (phase.items.some(isCreationBlocked)) {
      return "BLOCKED";
    }
    if (value.confirmPossibleDuplicate) {
      return "READY_NEW";
    }
    if (phase.items.length > 0) {
      return "WEAK_DUPLICATE";
    }
  }

  if (
    phase.kind === "idle" ||
    phase.kind === "debouncing" ||
    phase.kind === "searching" ||
    phase.kind === "retrying"
  ) {
    return "CHECKING";
  }

  return "READY_NEW";
}

function phaseAnnouncement(phase: DuplicatePhase) {
  switch (phase.kind) {
    case "idle":
      return "填写姓名或有效手机号后自动检查重复客户";
    case "debouncing":
      return "等待输入停顿后检查重复客户";
    case "searching":
      return "正在检查重复客户";
    case "retrying":
      return "正在重试重复客户查重";
    case "empty":
      return "未发现匹配客户，可继续填写客户信息";
    case "error":
      return phase.message;
    case "results": {
      const strongItems = phase.items.filter(
        (item) => item.matchStrength === "STRONG",
      );
      if (strongItems.length > 0) {
        return strongItems.some((item) => selectedRelationFor(item))
          ? "发现姓名和手机号均匹配的已有客户，请选择已有客户"
          : UNUSABLE_STRONG_DUPLICATE_MESSAGE;
      }
      if (phase.items.some(isCreationBlocked)) {
        return "发现当前不可用的客户档案，请按提示处理";
      }
      return "发现可能重复的客户，请确认是否仍按新客户创建";
    }
  }
}

function FieldError({
  id,
  message,
}: {
  id: string;
  message: string | null;
}) {
  if (!message) return null;
  return (
    <p id={id} className="text-[11.5px] leading-5 text-[var(--red)]">
      {message}
    </p>
  );
}

export function IndividualCustomerForm({
  value,
  onValueChange,
  submitError = null,
}: IndividualCustomerFormProps) {
  const idPrefix = useId().replaceAll(":", "");
  const [phase, setPhase] = useState<DuplicatePhase>({ kind: "idle" });
  const [touched, setTouched] = useState({
    name: false,
    phone: false,
  });
  const valueRef = useRef(value);
  const onValueChangeRef = useRef(onValueChange);
  const requestSequence = useRef(0);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const selectionIdentityRef = useRef<string | null>(
    hasSelection(value) ? identityKey(value.name, value.phone) : null,
  );
  const submitErrorRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const phoneRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    onValueChangeRef.current = onValueChange;
  }, [onValueChange]);

  useEffect(() => {
    if (submitError) submitErrorRef.current?.focus();
  }, [submitError]);

  const patchValue = useCallback(
    (patch: Partial<IndividualCustomerFormValue>) => {
      const next = {
        ...valueRef.current,
        ...patch,
      };
      valueRef.current = next;
      onValueChangeRef.current(next);
    },
    [],
  );

  const clearDebounce = useCallback(() => {
    if (!debounceTimer.current) return;
    clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
  }, []);

  const runSearch = useCallback(
    async (
      input: DuplicateSearchInput,
      mode: "normal" | "retry" = "normal",
    ) => {
      clearDebounce();
      const sequence = ++requestSequence.current;
      setPhase({
        kind: mode === "retry" ? "retrying" : "searching",
      });
      try {
        const response =
          await searchSalesIndividualDuplicatesAction(input);
        if (sequence !== requestSequence.current) return;
        setPhase(
          response.items.length > 0
            ? { kind: "results", items: response.items }
            : { kind: "empty" },
        );
      } catch (caught) {
        if (sequence !== requestSequence.current) return;
        setPhase({
          kind: "error",
          message: duplicateSearchErrorMessage(caught),
        });
      }
    },
    [clearDebounce],
  );

  useEffect(() => {
    requestSequence.current += 1;
    clearDebounce();
    setPhase({ kind: "idle" });

    const currentValue = valueRef.current;
    const currentIdentity = identityKey(
      currentValue.name,
      currentValue.phone,
    );
    if (
      hasSelection(currentValue) &&
      selectionIdentityRef.current !== null &&
      selectionIdentityRef.current !== currentIdentity
    ) {
      selectionIdentityRef.current = null;
      patchValue({
        existingClientId: null,
        confirmPossibleDuplicate: false,
        selectedRelation: null,
        submissionState: "INCOMPLETE",
      });
    }

    const input = duplicateSearchInput(currentValue);
    if (!input) return;

    setPhase({ kind: "debouncing" });
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      void runSearch(input);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      requestSequence.current += 1;
      clearDebounce();
    };
  }, [
    clearDebounce,
    patchValue,
    runSearch,
    value.name,
    value.phone,
  ]);

  useEffect(() => {
    const nextState = deriveSubmissionState(value, phase);
    if (value.submissionState !== nextState) {
      patchValue({ submissionState: nextState });
    }
  }, [patchValue, phase, value]);

  useEffect(() => {
    if (
      phase.kind !== "results" ||
      !phase.items.some((item) => item.matchStrength === "STRONG") ||
      !value.confirmPossibleDuplicate
    ) {
      return;
    }
    selectionIdentityRef.current = null;
    patchValue({ confirmPossibleDuplicate: false });
  }, [patchValue, phase, value.confirmPossibleDuplicate]);

  useEffect(() => {
    return () => {
      requestSequence.current += 1;
      clearDebounce();
    };
  }, [clearDebounce]);

  const updateIdentityField = (
    field: "name" | "phone",
    nextValue: string,
  ) => {
    requestSequence.current += 1;
    clearDebounce();
    selectionIdentityRef.current = null;
    setPhase({ kind: "idle" });
    patchValue({
      [field]: nextValue,
      existingClientId: null,
      confirmPossibleDuplicate: false,
      selectedRelation: null,
      submissionState: "INCOMPLETE",
    });
  };

  const selectDuplicate = (item: SalesIndividualDuplicate) => {
    const relation = selectedRelationFor(item);
    if (!relation) return;
    selectionIdentityRef.current = identityKey(value.name, value.phone);
    patchValue({
      existingClientId: item.id,
      confirmPossibleDuplicate: false,
      selectedRelation: relation,
      submissionState: "READY_EXISTING",
    });
  };

  const toggleNewCustomerConfirmation = (checked: boolean) => {
    selectionIdentityRef.current = checked
      ? identityKey(value.name, value.phone)
      : null;
    patchValue({
      existingClientId: null,
      confirmPossibleDuplicate: checked,
      selectedRelation: null,
      submissionState: checked ? "READY_NEW" : "WEAK_DUPLICATE",
    });
  };

  const retrySearch = () => {
    const input = duplicateSearchInput(valueRef.current);
    if (!input) return;
    if (normalizedName(valueRef.current.name)) {
      nameRef.current?.focus();
    } else {
      phoneRef.current?.focus();
    }
    void runSearch(input, "retry");
  };

  const nameError =
    touched.name && !normalizedName(value.name) ? "请填写姓名" : null;
  const phoneError = !touched.phone
    ? null
    : !value.phone.trim()
      ? "请填写手机号"
      : !normalizeIndividualInputPhone(value.phone)
        ? "请填写有效手机号"
        : null;
  const nameErrorId = `${idPrefix}-name-error`;
  const phoneErrorId = `${idPrefix}-phone-error`;
  const statusId = `${idPrefix}-duplicate-status`;

  const resultItems = phase.kind === "results" ? phase.items : [];
  const hasStrongDuplicate = resultItems.some(
    (item) => item.matchStrength === "STRONG",
  );
  const hasSelectableStrongDuplicate = resultItems.some(
    (item) =>
      item.matchStrength === "STRONG" && Boolean(selectedRelationFor(item)),
  );
  const hasWeakDuplicate = resultItems.some(
    (item) => item.matchStrength === "WEAK",
  );
  const hasBlockedCreation = resultItems.some(isCreationBlocked);
  const showWeakConfirmation =
    hasWeakDuplicate &&
    !hasStrongDuplicate &&
    !hasBlockedCreation &&
    !value.existingClientId &&
    !value.selectedRelation;

  return (
    <div
      role="form"
      aria-label="个人客户信息表单"
      data-submission-state={value.submissionState}
      className="space-y-4"
    >
      {submitError ? (
        <div
          ref={submitErrorRef}
          role="alert"
          tabIndex={-1}
          className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)] focus-visible:ring-offset-2"
        >
          保存失败：{submitError}
        </div>
      ) : null}

      <fieldset className="min-w-0">
        <legend className="text-sm font-semibold text-foreground">
          个人客户信息
        </legend>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-name`}>
              <span>姓名</span>
              <span aria-hidden="true">*</span>
            </Label>
            <Input
              ref={nameRef}
              id={`${idPrefix}-name`}
              name="individual-name"
              value={value.name}
              required
              maxLength={NAME_MAX_LENGTH}
              autoComplete="name"
              inputMode="text"
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? nameErrorId : undefined}
              onBlur={() =>
                setTouched((current) => ({
                  ...current,
                  name: true,
                }))
              }
              onChange={(event) =>
                updateIdentityField("name", event.target.value)
              }
              className="min-h-11"
              placeholder="请输入客户姓名"
            />
            <FieldError id={nameErrorId} message={nameError} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-phone`}>
              <span>手机号</span>
              <span aria-hidden="true">*</span>
            </Label>
            <Input
              ref={phoneRef}
              id={`${idPrefix}-phone`}
              name="individual-phone"
              type="tel"
              value={value.phone}
              required
              maxLength={PHONE_MAX_LENGTH}
              autoComplete="tel"
              inputMode="tel"
              aria-invalid={Boolean(phoneError)}
              aria-describedby={
                phoneError ? phoneErrorId : `${idPrefix}-phone-help`
              }
              onBlur={() =>
                setTouched((current) => ({
                  ...current,
                  phone: true,
                }))
              }
              onChange={(event) =>
                updateIdentityField("phone", event.target.value)
              }
              className="min-h-11"
              placeholder="请输入完整手机号"
            />
            {phoneError ? (
              <FieldError id={phoneErrorId} message={phoneError} />
            ) : (
              <p
                id={`${idPrefix}-phone-help`}
                className="text-[11.5px] leading-5 text-[var(--t-muted)]"
              >
                输入姓名或有效手机号后自动查重
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-gender`}>性别</Label>
            <select
              id={`${idPrefix}-gender`}
              name="individual-gender"
              value={value.gender}
              onChange={(event) =>
                patchValue({
                  gender: event.target
                    .value as IndividualCustomerGender,
                })
              }
              className="ll-form-control flex h-11 w-full rounded-[8px] border border-input bg-card px-[11px] text-[13px] focus-visible:outline-none"
            >
              <option value="">未填写</option>
              <option value="MALE">男</option>
              <option value="FEMALE">女</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-address`}>地址</Label>
            <Input
              id={`${idPrefix}-address`}
              name="individual-address"
              value={value.address}
              maxLength={ADDRESS_MAX_LENGTH}
              autoComplete="street-address"
              onChange={(event) =>
                patchValue({
                  address: bounded(
                    event.target.value,
                    ADDRESS_MAX_LENGTH,
                  ),
                })
              }
              className="min-h-11"
              placeholder="选填"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${idPrefix}-notes`}>备注</Label>
            <Textarea
              id={`${idPrefix}-notes`}
              name="individual-notes"
              value={value.notes}
              maxLength={NOTES_MAX_LENGTH}
              onChange={(event) =>
                patchValue({
                  notes: bounded(
                    event.target.value,
                    NOTES_MAX_LENGTH,
                  ),
                })
              }
              placeholder="选填，可记录沟通偏好或其他说明"
            />
          </div>
        </div>
      </fieldset>

      <p
        id={statusId}
        role="status"
        aria-live="polite"
        aria-label="个人客户查重状态"
        className="sr-only"
      >
        {phaseAnnouncement(phase)}
      </p>

      {phase.kind === "searching" || phase.kind === "retrying" ? (
        <div className="flex min-h-11 items-center gap-2 rounded-[10px] border border-[var(--bd-subtle)] bg-[var(--bg-sunken)] px-3 text-[13px] text-[var(--t-secondary)]">
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          {phase.kind === "retrying"
            ? "正在重试重复客户查重"
            : "正在检查重复客户"}
        </div>
      ) : null}

      {phase.kind === "empty" ? (
        <div className="rounded-[10px] border border-dashed border-[var(--bd-default)] bg-[var(--bg-sunken)] px-4 py-3 text-[13px] text-[var(--t-secondary)]">
          未发现匹配客户，可继续填写客户信息
        </div>
      ) : null}

      {phase.kind === "error" ? (
        <div className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)]">
          <div className="flex items-start gap-2">
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p id={`${idPrefix}-search-error`}>{phase.message}</p>
              <button
                type="button"
                aria-describedby={`${idPrefix}-search-error`}
                onClick={retrySearch}
                className="mt-2 inline-flex min-h-11 items-center rounded-[8px] border border-[var(--red-line)] bg-card px-3 text-[13px] font-medium text-[var(--red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)] focus-visible:ring-offset-2"
              >
                重试查重
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {phase.kind === "results" ? (
        <fieldset className="min-w-0 rounded-[10px] border border-[var(--bd-default)] bg-[var(--bg-sunken)] p-3">
          <legend className="px-1 text-xs font-semibold text-foreground">
            疑似重复客户
          </legend>
          <p className="text-[12.5px] leading-5 text-[var(--t-secondary)]">
            {hasStrongDuplicate
              ? hasSelectableStrongDuplicate
                ? "姓名和手机号均匹配已有客户，必须选择一个可用的已有客户继续。"
                : UNUSABLE_STRONG_DUPLICATE_MESSAGE
              : hasBlockedCreation
                ? "发现当前不可用的客户档案，请按候选原因处理。"
                : "发现可能重复，仅作为查重提示；请确认是否仍按新客户创建。"}
          </p>
          <ul aria-label="个人客户重复候选" className="mt-2 space-y-2">
            {phase.items.map((item) => {
              const relationMeta = RELATION_META[item.relation.status];
              const relationId = `${idPrefix}-${item.id}-relation`;
              const strong = item.matchStrength === "STRONG";
              const selectable = Boolean(selectedRelationFor(item));

              if (!strong) {
                return (
                  <li
                    key={item.id}
                    aria-label={`${item.displayName}，可能重复，仅供查重提示`}
                  >
                    <div className="flex min-h-11 items-start gap-3 rounded-[10px] border border-dashed border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-2.5 text-sm">
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-foreground">
                            {item.displayName}
                          </span>
                          <span className="rounded-full border border-[var(--amber-line)] bg-card px-2 py-[2px] text-[11px] text-[var(--amber)]">
                            可能重复
                          </span>
                        </span>
                        <span className="mt-1 block text-[12px] text-[var(--amber)]">
                          仅供查重提示，不会复用或继续跟进此客户
                        </span>
                      </span>
                    </div>
                  </li>
                );
              }

              return (
                <li key={item.id}>
                  {selectable ? (
                    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[10px] border border-[var(--bd-default)] bg-card px-3 py-2.5 text-sm text-foreground transition-colors motion-reduce:transition-none hover:border-[var(--bd-strong)] hover:bg-[var(--bg-hover)]">
                      <input
                        type="radio"
                        name={`${idPrefix}-duplicate`}
                        value={item.id}
                        checked={value.existingClientId === item.id}
                        aria-describedby={relationId}
                        onChange={() => selectDuplicate(item)}
                        className="mt-1 size-4 shrink-0 accent-[var(--teal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">
                            {item.displayName}
                          </span>
                          <span className="rounded-full border border-[var(--bd-default)] bg-[var(--bg-sunken)] px-2 py-[2px] text-[11px]">
                            姓名和手机号均匹配
                          </span>
                        </span>
                        <span
                          id={relationId}
                          className="mt-1 block text-[12px] text-[var(--t-muted)]"
                        >
                          {relationMeta.label}
                        </span>
                      </span>
                    </label>
                  ) : (
                    <div
                      aria-describedby={relationId}
                      className="flex min-h-11 items-start gap-3 rounded-[10px] border border-dashed border-[var(--red-line)] bg-[var(--red-bg)] px-3 py-2.5 text-sm text-[var(--t-secondary)]"
                    >
                      <ShieldAlert
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-[var(--red)]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">
                            {item.displayName}
                          </span>
                          <span className="rounded-full border border-[var(--bd-default)] bg-card px-2 py-[2px] text-[11px]">
                            姓名和手机号均匹配
                          </span>
                        </span>
                        <span
                          id={relationId}
                          className="mt-1 block text-[12px] text-[var(--red)]"
                        >
                          {relationMeta.label}
                        </span>
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {showWeakConfirmation ? (
            <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-3 rounded-[9px] border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-2 text-[13px] text-[var(--amber)]">
              <input
                type="checkbox"
                checked={value.confirmPossibleDuplicate}
                onChange={(event) =>
                  toggleNewCustomerConfirmation(event.target.checked)
                }
                className="size-4 shrink-0 accent-[var(--amber)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--amber)] focus-visible:ring-offset-2"
              />
              仍按新客户创建
            </label>
          ) : null}

          {hasBlockedCreation && !hasStrongDuplicate ? (
            <p className="mt-3 flex items-start gap-2 rounded-[9px] border border-[var(--red-line)] bg-[var(--red-bg)] px-3 py-2 text-[12.5px] text-[var(--red)]">
              <ShieldAlert
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
              />
              当前结果包含不可用客户档案，不能通过新建客户绕过。
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  );
}
