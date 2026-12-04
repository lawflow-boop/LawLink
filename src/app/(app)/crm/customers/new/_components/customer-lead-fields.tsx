"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  parseShanghaiDateTimeLocal,
} from "@/lib/ui/sh-time";

export type CustomerLeadIntentLevel = "" | "A" | "B" | "C";

export type CustomerLeadFieldsValue = {
  title: string;
  summary: string;
  sourceName: string;
  intentLevel: CustomerLeadIntentLevel;
  nextFollowUpAt: string;
};

export type CustomerLeadFieldsErrors = Partial<
  Record<keyof CustomerLeadFieldsValue, string>
>;

export type CustomerLeadInput = {
  title: string;
  summary: string;
  sourceName: string;
  intentLevel: "A" | "B" | "C" | null;
  nextFollowUpAt: Date | null;
};

const TITLE_MAX_LENGTH = 160;
const SUMMARY_MAX_LENGTH = 2000;
const SOURCE_MAX_LENGTH = 80;

export function createEmptyCustomerLeadFields(): CustomerLeadFieldsValue {
  return {
    title: "法律咨询",
    summary: "",
    sourceName: "",
    intentLevel: "",
    nextFollowUpAt: "",
  };
}

export function validateCustomerLeadFields(
  value: CustomerLeadFieldsValue,
): CustomerLeadFieldsErrors {
  const errors: CustomerLeadFieldsErrors = {};
  if (!value.title.trim()) {
    errors.title = "请填写咨询事项";
  }
  if (
    value.nextFollowUpAt &&
    !parseShanghaiDateTimeLocal(value.nextFollowUpAt)
  ) {
    errors.nextFollowUpAt = "请选择有效的下次跟进时间";
  }
  return errors;
}

export function toCustomerLeadInput(
  value: CustomerLeadFieldsValue,
): CustomerLeadInput {
  return {
    title: value.title.trim(),
    summary: value.summary.trim(),
    sourceName: value.sourceName.trim(),
    intentLevel: value.intentLevel || null,
    nextFollowUpAt: value.nextFollowUpAt
      ? parseShanghaiDateTimeLocal(value.nextFollowUpAt)
      : null,
  };
}

function FieldError({
  id,
  message,
}: {
  id: string;
  message?: string;
}) {
  if (!message) return null;
  return (
    <p
      id={id}
      className="text-[11.5px] leading-5 text-[var(--red)]"
    >
      {message}
    </p>
  );
}

export function CustomerLeadFields({
  value,
  onValueChange,
  showErrors = false,
}: {
  value: CustomerLeadFieldsValue;
  onValueChange: (value: CustomerLeadFieldsValue) => void;
  showErrors?: boolean;
}) {
  const idPrefix = useId().replaceAll(":", "");
  const [touched, setTouched] = useState({
    title: false,
    nextFollowUpAt: false,
  });
  const errors = validateCustomerLeadFields(value);
  const titleError =
    showErrors || touched.title ? errors.title : undefined;
  const nextFollowUpError =
    showErrors || touched.nextFollowUpAt
      ? errors.nextFollowUpAt
      : undefined;
  const titleErrorId = `${idPrefix}-title-error`;
  const nextFollowUpErrorId =
    `${idPrefix}-next-follow-up-error`;
  const descriptionId = `${idPrefix}-description`;

  return (
    <fieldset
      aria-describedby={descriptionId}
      className="mt-4 min-w-0"
    >
      <legend className="text-sm font-semibold text-foreground">
        销售机会
      </legend>
      <p
        id={descriptionId}
        className="mt-1 text-[11.5px] leading-5 text-[var(--t-muted)]"
      >
        咨询事项必填，其余信息可稍后补充。
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 md:grid-cols-1">
        <div className="space-y-1.5 sm:col-span-2 md:col-span-1">
          <Label htmlFor={`${idPrefix}-title`}>
            <span>咨询事项</span>
            <span aria-hidden="true">*</span>
          </Label>
          <Input
            id={`${idPrefix}-title`}
            name="lead-title"
            value={value.title}
            required
            maxLength={TITLE_MAX_LENGTH}
            autoComplete="off"
            aria-invalid={Boolean(titleError)}
            aria-describedby={
              titleError ? titleErrorId : undefined
            }
            onBlur={() =>
              setTouched((current) => ({
                ...current,
                title: true,
              }))
            }
            onChange={(event) =>
              onValueChange({
                ...value,
                title: event.target.value,
              })
            }
            className="min-h-11"
            placeholder="如：劳动争议咨询"
          />
          <FieldError id={titleErrorId} message={titleError} />
        </div>

        <div className="space-y-1.5 sm:col-span-2 md:col-span-1">
          <Label htmlFor={`${idPrefix}-summary`}>简要说明</Label>
          <Textarea
            id={`${idPrefix}-summary`}
            name="lead-summary"
            value={value.summary}
            maxLength={SUMMARY_MAX_LENGTH}
            onChange={(event) =>
              onValueChange({
                ...value,
                summary: event.target.value,
              })
            }
            placeholder="选填，记录客户诉求或沟通背景"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-source`}>来源</Label>
          <Input
            id={`${idPrefix}-source`}
            name="lead-source"
            value={value.sourceName}
            maxLength={SOURCE_MAX_LENGTH}
            autoComplete="off"
            onChange={(event) =>
              onValueChange({
                ...value,
                sourceName: event.target.value,
              })
            }
            className="min-h-11"
            placeholder="选填，如：老客户介绍"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-intent`}>意向等级</Label>
          <select
            id={`${idPrefix}-intent`}
            name="lead-intent"
            value={value.intentLevel}
            onChange={(event) =>
              onValueChange({
                ...value,
                intentLevel: event.target
                  .value as CustomerLeadIntentLevel,
              })
            }
            className="ll-form-control flex h-11 w-full rounded-[8px] border border-input bg-card px-[11px] text-[13px] focus-visible:outline-none"
          >
            <option value="">未填写</option>
            <option value="A">A 级</option>
            <option value="B">B 级</option>
            <option value="C">C 级</option>
          </select>
        </div>

        <div className="space-y-1.5 sm:col-span-2 md:col-span-1">
          <Label htmlFor={`${idPrefix}-next-follow-up`}>
            下次跟进时间
          </Label>
          <Input
            id={`${idPrefix}-next-follow-up`}
            name="lead-next-follow-up"
            type="datetime-local"
            value={value.nextFollowUpAt}
            aria-invalid={Boolean(nextFollowUpError)}
            aria-describedby={
              nextFollowUpError
                ? nextFollowUpErrorId
                : undefined
            }
            onBlur={() =>
              setTouched((current) => ({
                ...current,
                nextFollowUpAt: true,
              }))
            }
            onChange={(event) =>
              onValueChange({
                ...value,
                nextFollowUpAt: event.target.value,
              })
            }
            className="min-h-11"
          />
          <FieldError
            id={nextFollowUpErrorId}
            message={nextFollowUpError}
          />
        </div>
      </div>
    </fieldset>
  );
}
