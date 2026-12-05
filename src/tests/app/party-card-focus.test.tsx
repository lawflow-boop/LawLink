import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FormProvider, useFieldArray, useForm, useWatch } from "react-hook-form";
import type { PartyType } from "@prisma/client";
import { PartyCard } from "@/app/(app)/matters/_components/party-card";

vi.mock("@/server/yuandian/enterprise", () => ({
  searchEnterpriseCandidates: vi.fn(async () => ({ configured: false, items: [] })),
  getEnterpriseDetail: vi.fn(async () => ({ configured: false, info: null })),
}));

function Harness({ identityRequired = true }: { identityRequired?: boolean }) {
  const methods = useForm({
    defaultValues: {
      parties: [
        {
          role: "OPPOSING_PARTY",
          standing: undefined,
          ordinal: 1,
          partyType: "NATURAL_PERSON" as PartyType,
          name: "张三",
          idType: "ID_CARD",
          idNumber: "",
          enterpriseSocialCode: "",
          enterpriseName: "",
          phone: "",
          address: "",
          legalRep: "",
          contactName: "",
          notes: "",
        },
      ],
    },
  });

  return (
    <FormProvider {...methods}>
      <PartyCard
        index={0}
        fieldPrefix="parties"
        onRemove={() => undefined}
        roleSlot={<span>相对方</span>}
        showStanding={false}
        defaultExpanded
        identityRequired={identityRequired}
      />
    </FormProvider>
  );
}

function WizardLikeHarness({ conditionalBanner = true }: { conditionalBanner?: boolean }) {
  const methods = useForm({
    defaultValues: {
      parties: [
        {
          role: "CLIENT_PARTY",
          standing: undefined,
          ordinal: 1,
          partyType: "NATURAL_PERSON" as PartyType,
          name: "张三",
          idType: "ID_CARD",
          idNumber: "",
          enterpriseSocialCode: "",
          enterpriseName: "",
          phone: "",
          address: "",
          legalRep: "",
          contactName: "",
          notes: "",
        },
      ],
    },
  });
  const watched = useWatch({ control: methods.control });
  const { fields } = useFieldArray({ control: methods.control, name: "parties" });
  const idValue = watched.parties?.[0]?.idNumber ?? "";

  return (
    <FormProvider {...methods}>
      {conditionalBanner ? idValue ? <div>即时查重提示</div> : null : <div>固定提示区</div>}
      <div data-testid="party-wrapper" data-field-id={`${fields[0].role}-${fields[0].ordinal}`}>
        <PartyCard
          key={`0-${fields[0].role}-${fields[0].ordinal}`}
          index={0}
          fieldPrefix="parties"
          onRemove={() => undefined}
          roleSlot={<span>委托方</span>}
          showStanding={false}
          defaultExpanded
        />
      </div>
    </FormProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PartyCard 身份证输入", () => {
  it("诉讼对方身份信息可选时显示后补提示且不标必填", () => {
    render(<Harness identityRequired={false} />);

    expect(screen.getByText("可暂不填写，后续补录")).toBeVisible();
    const label = screen.getByText((_, element) =>
      element?.tagName === "LABEL" &&
      Boolean(element.textContent?.includes("身份证号")),
    );
    expect(label).not.toHaveTextContent("*");
  });

  it("连续输入时保持焦点", () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText("18 位，仅数字或末位 X");
    input.focus();

    for (const value of ["1", "13", "131"]) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveFocus();
      expect(input).toHaveValue(value);
    }
  });

  it("父级监听整张表单和条件横幅出现时仍保持焦点", () => {
    render(<WizardLikeHarness />);
    const input = screen.getByPlaceholderText("18 位，仅数字或末位 X");
    input.focus();

    for (const value of ["1", "13", "131"]) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveFocus();
      expect(input).toHaveValue(value);
    }
    expect(screen.getByText("即时查重提示")).toBeVisible();
  });

  it("父级监听整张表单但结构稳定时仍保持焦点", () => {
    render(<WizardLikeHarness conditionalBanner={false} />);
    const input = screen.getByPlaceholderText("18 位，仅数字或末位 X");
    const initialFieldId = screen.getByTestId("party-wrapper").getAttribute("data-field-id");
    input.focus();

    for (const value of ["1", "13", "131"]) {
      fireEvent.change(input, { target: { value } });
      expect(screen.getByTestId("party-wrapper")).toHaveAttribute("data-field-id", initialFieldId);
      expect(input).toHaveFocus();
      expect(input).toHaveValue(value);
    }
  });
});
