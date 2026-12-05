"use client";

import {
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Building2,
  ClipboardCheck,
  LoaderCircle,
  UserRound,
} from "lucide-react";
import { PageHeader } from "@/components/patterns/moan";
import { Button } from "@/components/ui/button";
import {
  userFacingActionErrorMessage,
} from "@/lib/action-error";
import {
  normalizeDialableContactPhone,
} from "@/lib/enterprise/contact-phone";
import { cn } from "@/lib/utils";
import {
  createSalesCustomerWithLeadAction,
} from "@/server/crm/customer-entry/actions";
import {
  EnterpriseCustomerPicker,
  createEmptyEnterpriseCustomerSelection,
  type EnterpriseCustomerPickerValue,
} from "./enterprise-customer-picker";
import {
  IndividualCustomerForm,
  createEmptyIndividualCustomerSelection,
  toIndividualCustomerSubmitFields,
  type IndividualCustomerFormValue,
} from "./individual-customer-form";
import {
  CustomerLeadFields,
  createEmptyCustomerLeadFields,
  toCustomerLeadInput,
  validateCustomerLeadFields,
  type CustomerLeadFieldsValue,
  type CustomerLeadInput,
} from "./customer-lead-fields";

type CustomerType = "ENTERPRISE" | "INDIVIDUAL";

type CustomerPayloadWithoutOperation =
  | {
      kind: "ENTERPRISE";
      enterpriseArchiveId: string;
      contactName: string;
      contactPhone?: string;
      lead: CustomerLeadInput;
    }
  | {
      kind: "INDIVIDUAL";
      name: string;
      phone: string;
      address: string;
      gender: "" | "MALE" | "FEMALE";
      notes: string;
      existingClientId: string | undefined;
      confirmPossibleDuplicate: boolean;
      lead: CustomerLeadInput;
    };

const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  ENTERPRISE: "企业客户",
  INDIVIDUAL: "个人客户",
};

const ENTERPRISE_SUBMIT_RELATIONS = new Set([
  "NEW",
  "REUSE",
  "OWN_OPEN",
]);

function clearIndividualSelectedState(
  value: IndividualCustomerFormValue,
): IndividualCustomerFormValue {
  return {
    ...value,
    existingClientId: null,
    confirmPossibleDuplicate: false,
    selectedRelation: null,
    submissionState:
      value.name.trim() && value.phone.trim()
        ? "CHECKING"
        : "INCOMPLETE",
  };
}

function individualReady(value: IndividualCustomerFormValue) {
  if (
    value.submissionState === "READY_NEW" &&
    !value.existingClientId &&
    !value.selectedRelation
  ) {
    return true;
  }
  return Boolean(
    value.submissionState === "READY_EXISTING" &&
      value.existingClientId &&
      value.selectedRelation &&
      (value.selectedRelation.status === "REUSE" ||
        value.selectedRelation.status === "OWN_OPEN") &&
      value.selectedRelation.clientId === value.existingClientId,
  );
}

function enterpriseReady(value: EnterpriseCustomerPickerValue) {
  const trimmedPhone = value.contactPhone.trim();
  const normalizedPhone = trimmedPhone
    ? normalizeDialableContactPhone(trimmedPhone)
    : "";
  return Boolean(
    normalizedPhone !== null &&
    value.enterpriseId &&
      value.relation &&
      ENTERPRISE_SUBMIT_RELATIONS.has(value.relation.status),
  );
}

function buildCustomerPayload(
  customerType: CustomerType,
  enterpriseValue: EnterpriseCustomerPickerValue,
  individualValue: IndividualCustomerFormValue,
  leadValue: CustomerLeadFieldsValue,
): CustomerPayloadWithoutOperation | null {
  const lead = toCustomerLeadInput(leadValue);
  if (customerType === "ENTERPRISE") {
    if (!enterpriseReady(enterpriseValue)) return null;
    const trimmedPhone = enterpriseValue.contactPhone.trim();
    const normalizedPhone = trimmedPhone
      ? normalizeDialableContactPhone(trimmedPhone)
      : null;
    return {
      kind: "ENTERPRISE",
      enterpriseArchiveId: enterpriseValue.enterpriseId!,
      contactName: enterpriseValue.contactName,
      ...(normalizedPhone
        ? { contactPhone: normalizedPhone }
        : {}),
      lead,
    };
  }

  if (!individualReady(individualValue)) return null;
  const projected = toIndividualCustomerSubmitFields(
    individualValue,
  );
  return {
    kind: "INDIVIDUAL",
    name: projected.name,
    phone: projected.phone,
    address: projected.address,
    gender: projected.gender,
    notes: projected.notes,
    existingClientId: projected.existingClientId ?? undefined,
    confirmPossibleDuplicate:
      projected.confirmPossibleDuplicate,
    lead,
  };
}

export function SalesCustomerCreatePage({
  canSearchEnterprise,
}: {
  canSearchEnterprise: boolean;
}) {
  const router = useRouter();
  const idPrefix = useId().replaceAll(":", "");
  const enterpriseTypeId = `${idPrefix}-enterprise-type`;
  const enterpriseTypeLabelId = `${enterpriseTypeId}-label`;
  const enterpriseTypeDescriptionId =
    `${enterpriseTypeId}-description`;
  const individualTypeId = `${idPrefix}-individual-type`;
  const individualTypeLabelId = `${individualTypeId}-label`;
  const individualTypeDescriptionId =
    `${individualTypeId}-description`;
  const offlineNoteId = `${idPrefix}-offline-note`;
  const customerEntryTitleId = `${idPrefix}-customer-entry-title`;
  const customerConfirmTitleId =
    `${idPrefix}-customer-confirm-title`;
  const [customerType, setCustomerType] = useState<CustomerType>(
    canSearchEnterprise ? "ENTERPRISE" : "INDIVIDUAL",
  );
  const [enterpriseValue, setEnterpriseValue] =
    useState<EnterpriseCustomerPickerValue>(
      createEmptyEnterpriseCustomerSelection,
    );
  const [individualValue, setIndividualValue] =
    useState<IndividualCustomerFormValue>(
      createEmptyIndividualCustomerSelection,
    );
  const [leadValue, setLeadValue] =
    useState<CustomerLeadFieldsValue>(
      createEmptyCustomerLeadFields,
    );
  const [leadValidationRequested, setLeadValidationRequested] =
    useState(false);
  const [pending, setPending] = useState(false);
  const [online, setOnline] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [individualSubmitError, setIndividualSubmitError] =
    useState<string | null>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const operationIdRef = useRef<string | null>(null);
  const operationSignatureRef = useRef<string | null>(null);
  const submittedCustomerTypeRef = useRef<CustomerType | null>(
    null,
  );
  const pageErrorRef = useRef<HTMLDivElement | null>(null);
  const enterpriseSelected = customerType === "ENTERPRISE";
  const leadErrors = useMemo(
    () => validateCustomerLeadFields(leadValue),
    [leadValue],
  );
  const currentPayload = useMemo(
    () =>
      buildCustomerPayload(
        customerType,
        enterpriseValue,
        individualValue,
        leadValue,
      ),
    [customerType, enterpriseValue, individualValue, leadValue],
  );
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submittingRef.current = false;
    };
  }, []);

  useEffect(() => {
    const updateOnlineState = () => {
      setOnline(
        typeof navigator === "undefined" ||
          navigator.onLine !== false,
      );
    };
    updateOnlineState();
    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);
    return () => {
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
    };
  }, []);

  useEffect(() => {
    if (pageError) pageErrorRef.current?.focus();
  }, [pageError]);

  const selectCustomerType = (nextType: CustomerType) => {
    if (pending) return;
    if (nextType === customerType) return;
    if (nextType === "INDIVIDUAL") {
      setEnterpriseValue(
        createEmptyEnterpriseCustomerSelection(),
      );
    } else {
      setIndividualValue((current) =>
        clearIndividualSelectedState(current),
      );
    }
    setPageError(null);
    setIndividualSubmitError(null);
    setCustomerType(nextType);
  };

  const updateLeadValue = (nextValue: CustomerLeadFieldsValue) => {
    setLeadValue(nextValue);
    setPageError(null);
    setIndividualSubmitError(null);
  };

  const updateIndividualValue = (
    nextValue: IndividualCustomerFormValue,
  ) => {
    setIndividualValue(nextValue);
    setIndividualSubmitError(null);
  };

  const showValidationError = () => {
    setLeadValidationRequested(true);
    setPageError(
      customerType === "ENTERPRISE"
        ? "请先选择可继续跟进的企业，并检查销售机会信息"
        : "请先完成个人客户信息与查重确认，并检查销售机会信息",
    );
  };

  const handleSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (submittingRef.current) return;

    if (!online) {
      setPageError(null);
      setIndividualSubmitError(null);
      return;
    }

    setLeadValidationRequested(true);
    if (!currentPayload || Object.keys(leadErrors).length > 0) {
      showValidationError();
      return;
    }

    const payloadSignature = JSON.stringify(currentPayload);
    let operationId = operationIdRef.current;
    if (
      !operationId ||
      operationSignatureRef.current !== payloadSignature
    ) {
      operationId = crypto.randomUUID();
      operationIdRef.current = operationId;
      operationSignatureRef.current = payloadSignature;
    }

    setPageError(null);
    setIndividualSubmitError(null);
    submittedCustomerTypeRef.current = customerType;
    submittingRef.current = true;
    setPending(true);

    let result: Awaited<
      ReturnType<typeof createSalesCustomerWithLeadAction>
    >;
    try {
      result = await createSalesCustomerWithLeadAction({
        ...currentPayload,
        operationId,
      });
    } catch (caught) {
      if (!mountedRef.current) return;
      submittingRef.current = false;
      setPending(false);
      const message = userFacingActionErrorMessage(
        caught,
        "新增客户失败，请稍后重试",
      );
      if (submittedCustomerTypeRef.current === "INDIVIDUAL") {
        setIndividualSubmitError(message);
      } else {
        setPageError(message);
      }
      return;
    }

    if (!mountedRef.current) return;
    router.push(`/crm/leads/${result.leadId}`);
  };

  return (
    <div
      data-testid="sales-customer-layout"
      className="mx-auto max-w-6xl pb-[calc(9rem+env(safe-area-inset-bottom))] md:pb-8"
    >
      <PageHeader
        title="新增客户"
        sub="选择企业或录入个人客户，确认后补充本次销售机会。"
        back={{ href: "/crm/leads", label: "返回销售机会" }}
        backClassName="min-h-11 min-w-11 px-1.5"
      />

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
        <fieldset>
          <legend className="text-sm font-semibold text-foreground">
            客户类型
          </legend>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              htmlFor={enterpriseTypeId}
              className={cn(
                "flex min-h-12 items-center gap-3 rounded-[10px] border px-4 text-sm transition-colors motion-reduce:transition-none",
                enterpriseSelected
                  ? "border-[var(--teal)] bg-[var(--teal-soft)] text-foreground"
                  : "border-[var(--bd-default)] text-[var(--t-secondary)]",
                !canSearchEnterprise &&
                  "cursor-not-allowed border-dashed opacity-60",
              )}
            >
              <input
                id={enterpriseTypeId}
                type="radio"
                name="customer-type"
                value="ENTERPRISE"
                checked={enterpriseSelected}
                disabled={pending || !canSearchEnterprise}
                aria-labelledby={enterpriseTypeLabelId}
                aria-describedby={enterpriseTypeDescriptionId}
                onChange={() => selectCustomerType("ENTERPRISE")}
                className="size-4 shrink-0 accent-[var(--teal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2"
              />
              <Building2
                aria-hidden="true"
                className="shrink-0 text-[var(--teal)]"
                size={18}
              />
              <span className="min-w-0 flex-1">
                <span
                  id={enterpriseTypeLabelId}
                  className="block font-medium"
                >
                  企业客户
                </span>
                <span
                  id={enterpriseTypeDescriptionId}
                  className="mt-0.5 block text-xs text-[var(--t-muted)]"
                >
                  {canSearchEnterprise
                    ? "从本地企业档案检索"
                    : "无企业档案权限"}
                </span>
              </span>
            </label>

            <label
              htmlFor={individualTypeId}
              className={cn(
                "flex min-h-12 items-center gap-3 rounded-[10px] border px-4 text-sm transition-colors motion-reduce:transition-none",
                !enterpriseSelected
                  ? "border-[var(--teal)] bg-[var(--teal-soft)] text-foreground"
                  : "border-[var(--bd-default)] text-[var(--t-secondary)]",
              )}
            >
              <input
                id={individualTypeId}
                type="radio"
                name="customer-type"
                value="INDIVIDUAL"
                checked={!enterpriseSelected}
                disabled={pending}
                aria-labelledby={individualTypeLabelId}
                aria-describedby={individualTypeDescriptionId}
                onChange={() => selectCustomerType("INDIVIDUAL")}
                className="size-4 shrink-0 accent-[var(--teal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2"
              />
              <UserRound
                aria-hidden="true"
                className="shrink-0 text-[var(--teal)]"
                size={18}
              />
              <span className="min-w-0">
                <span
                  id={individualTypeLabelId}
                  className="block font-medium"
                >
                  个人客户
                </span>
                <span
                  id={individualTypeDescriptionId}
                  className="mt-0.5 block text-xs text-[var(--t-muted)]"
                >
                  姓名与手机号快速建档
                </span>
              </span>
            </label>
          </div>
        </fieldset>
        <p
          role="status"
          aria-label="当前客户类型"
          className="sr-only"
        >
          当前选择：{CUSTOMER_TYPE_LABELS[customerType]}
        </p>
        {!online ? (
          <p
            id={offlineNoteId}
            role="status"
            aria-label="联网状态"
            className="mt-3 rounded-[9px] border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-2 text-[12.5px] text-[var(--amber)]"
          >
            新增客户需要联网完成
          </p>
        ) : null}
      </section>

      <form
        aria-label="新增客户与销售机会"
        aria-busy={pending}
        onSubmit={handleSubmit}
        noValidate
      >
        {pageError ? (
          <div
            ref={pageErrorRef}
            role="alert"
            tabIndex={-1}
            className="mt-4 rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[13px] text-[var(--red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--red)] focus-visible:ring-offset-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
              />
              <p>{pageError}</p>
            </div>
          </div>
        ) : null}

        <fieldset
          disabled={pending}
          aria-label="新增客户表单字段"
          className="min-w-0 border-0 p-0"
        >
          <div
            data-testid="sales-customer-layout-grid"
            className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]"
          >
          <section
            aria-labelledby={customerEntryTitleId}
            className="min-w-0 rounded-[14px] border border-[var(--bd-default)] bg-card p-4"
          >
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-[var(--teal-soft)] text-[var(--teal)]">
                {enterpriseSelected ? (
                  <Building2 aria-hidden="true" size={19} />
                ) : (
                  <UserRound aria-hidden="true" size={19} />
                )}
              </span>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--teal)]">
                  客户来源
                </p>
                <h2
                  id={customerEntryTitleId}
                  className="mt-1 text-base font-semibold text-foreground"
                >
                  {enterpriseSelected
                    ? "查找企业客户"
                    : "填写个人客户信息"}
                </h2>
              </div>
            </div>
            {enterpriseSelected ? (
              canSearchEnterprise ? (
                <div className="mt-4">
                  <EnterpriseCustomerPicker
                    canSearchEnterprise={canSearchEnterprise}
                    value={enterpriseValue}
                    onValueChange={(nextValue) => {
                      setEnterpriseValue(nextValue);
                      setPageError(null);
                    }}
                  />
                </div>
              ) : (
                <div className="mt-4 rounded-[10px] border border-dashed border-[var(--bd-default)] bg-[var(--bg-sunken)] px-4 py-6 text-sm text-[var(--t-secondary)]">
                  当前账号无企业档案检索权限，请选择个人客户。
                </div>
              )
            ) : (
              <div className="mt-4">
                <IndividualCustomerForm
                  value={individualValue}
                  onValueChange={updateIndividualValue}
                  submitError={individualSubmitError}
                />
              </div>
            )}
          </section>

          <section
            aria-labelledby={customerConfirmTitleId}
            className="min-w-0 rounded-[14px] border border-[var(--bd-default)] bg-card p-4"
          >
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-[var(--blue-bg)] text-[var(--blue)]">
                <ClipboardCheck aria-hidden="true" size={19} />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--blue)]">
                  下一步
                </p>
                <h2
                  id={customerConfirmTitleId}
                  className="mt-1 text-base font-semibold text-foreground"
                >
                  客户确认与销售机会
                </h2>
              </div>
            </div>
            <dl className="mt-4 grid gap-3 rounded-[10px] bg-[var(--bg-sunken)] p-3 text-sm sm:grid-cols-2 md:grid-cols-1">
              <div>
                <dt className="text-xs text-[var(--t-muted)]">
                  客户类型
                </dt>
                <dd className="mt-1 font-medium text-foreground">
                  {CUSTOMER_TYPE_LABELS[customerType]}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--t-muted)]">
                  提交结果
                </dt>
                <dd className="mt-1 text-[var(--t-secondary)]">
                  创建或复用客户，并进入销售机会详情
                </dd>
              </div>
            </dl>

            <CustomerLeadFields
              value={leadValue}
              onValueChange={updateLeadValue}
              showErrors={leadValidationRequested}
            />

            <div
              data-testid="customer-submit-bar"
              className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 border-t bg-card p-3 md:static md:border-0 md:bg-transparent md:p-0"
            >
              <Button
                type="submit"
                disabled={pending || !online}
                aria-disabled={pending || !online}
                aria-describedby={
                  !online ? offlineNoteId : undefined
                }
                className="min-h-11 w-full"
              >
                {pending ? (
                  <>
                    <LoaderCircle
                      aria-hidden="true"
                      className="size-4 animate-spin motion-reduce:animate-none"
                    />
                    正在提交…
                  </>
                ) : (
                  <>
                    <ClipboardCheck
                      aria-hidden="true"
                      className="size-4"
                    />
                    创建客户与销售机会
                  </>
                )}
              </Button>
            </div>
          </section>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
