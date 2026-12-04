"use client";

import { useState } from "react";
import {
  Building2,
  ClipboardCheck,
  UserRound,
} from "lucide-react";
import { PageHeader } from "@/components/patterns/moan";
import { cn } from "@/lib/utils";
import {
  EnterpriseCustomerPicker,
  createEmptyEnterpriseCustomerSelection,
  type EnterpriseCustomerPickerValue,
} from "./enterprise-customer-picker";
import {
  IndividualCustomerForm,
  createEmptyIndividualCustomerSelection,
  type IndividualCustomerFormValue,
} from "./individual-customer-form";

type CustomerType = "ENTERPRISE" | "INDIVIDUAL";

const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  ENTERPRISE: "企业客户",
  INDIVIDUAL: "个人客户",
};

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

export function SalesCustomerCreatePage({
  canSearchEnterprise,
}: {
  canSearchEnterprise: boolean;
}) {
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
  const enterpriseSelected = customerType === "ENTERPRISE";

  const selectCustomerType = (nextType: CustomerType) => {
    if (nextType === customerType) return;
    if (nextType === "INDIVIDUAL") {
      setEnterpriseValue(createEmptyEnterpriseCustomerSelection());
    } else {
      setIndividualValue((current) =>
        clearIndividualSelectedState(current),
      );
    }
    setCustomerType(nextType);
  };

  return (
    <div
      data-testid="sales-customer-layout"
      className="mx-auto max-w-6xl pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-8"
    >
      <PageHeader
        title="新增客户"
        sub="选择企业或录入个人客户，确认后补充本次销售机会。"
        back={{ href: "/crm/leads", label: "返回销售机会" }}
      />

      <section className="rounded-[14px] border border-[var(--bd-default)] bg-card p-4">
        <fieldset>
          <legend className="text-sm font-semibold text-foreground">
            客户类型
          </legend>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              className={cn(
                "flex min-h-12 items-center gap-3 rounded-[10px] border px-4 text-sm transition-colors",
                enterpriseSelected
                  ? "border-[var(--teal)] bg-[var(--teal-soft)] text-foreground"
                  : "border-[var(--bd-default)] text-[var(--t-secondary)]",
                !canSearchEnterprise &&
                  "cursor-not-allowed border-dashed opacity-60",
              )}
            >
              <input
                type="radio"
                name="customer-type"
                value="ENTERPRISE"
                checked={enterpriseSelected}
                disabled={!canSearchEnterprise}
                aria-label="企业客户"
                aria-describedby={
                  canSearchEnterprise
                    ? undefined
                    : "enterprise-permission-note"
                }
                onChange={() => selectCustomerType("ENTERPRISE")}
                className="size-4 shrink-0 accent-[var(--teal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2"
              />
              <Building2
                aria-hidden="true"
                className="shrink-0 text-[var(--teal)]"
                size={18}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">企业客户</span>
                <span
                  id={
                    canSearchEnterprise
                      ? undefined
                      : "enterprise-permission-note"
                  }
                  className="mt-0.5 block text-xs text-[var(--t-muted)]"
                >
                  {canSearchEnterprise
                    ? "从本地企业档案检索"
                    : "无企业档案权限"}
                </span>
              </span>
            </label>

            <label
              className={cn(
                "flex min-h-12 items-center gap-3 rounded-[10px] border px-4 text-sm transition-colors",
                !enterpriseSelected
                  ? "border-[var(--teal)] bg-[var(--teal-soft)] text-foreground"
                  : "border-[var(--bd-default)] text-[var(--t-secondary)]",
              )}
            >
              <input
                type="radio"
                name="customer-type"
                value="INDIVIDUAL"
                checked={!enterpriseSelected}
                aria-label="个人客户"
                onChange={() => selectCustomerType("INDIVIDUAL")}
                className="size-4 shrink-0 accent-[var(--teal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] focus-visible:ring-offset-2"
              />
              <UserRound
                aria-hidden="true"
                className="shrink-0 text-[var(--teal)]"
                size={18}
              />
              <span className="min-w-0">
                <span className="block font-medium">个人客户</span>
                <span className="mt-0.5 block text-xs text-[var(--t-muted)]">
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
      </section>

      <div
        data-testid="sales-customer-layout-grid"
        className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]"
      >
        <section
          aria-labelledby="customer-entry-title"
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
                id="customer-entry-title"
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
                  onValueChange={setEnterpriseValue}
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
                onValueChange={setIndividualValue}
              />
            </div>
          )}
        </section>

        <section
          aria-labelledby="customer-confirm-title"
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
                id="customer-confirm-title"
                className="mt-1 text-base font-semibold text-foreground"
              >
                客户确认与销售机会
              </h2>
            </div>
          </div>
          <dl className="mt-4 grid gap-3 rounded-[10px] bg-[var(--bg-sunken)] p-3 text-sm sm:grid-cols-2 md:grid-cols-1">
            <div>
              <dt className="text-xs text-[var(--t-muted)]">客户类型</dt>
              <dd className="mt-1 font-medium text-foreground">
                {CUSTOMER_TYPE_LABELS[customerType]}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--t-muted)]">后续补充</dt>
              <dd className="mt-1 text-[var(--t-secondary)]">
                咨询事项、意向级别与跟进安排
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}
