import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntakeAttributionFields } from "@/app/(app)/intakes/_components/intake-attribution-fields";

afterEach(cleanup);

const people = [
  { id: "advisor-1", name: "客户顾问甲", role: "CLIENT_ADVISOR" },
  { id: "consultant-1", name: "谈案助理乙", role: "CASE_CONSULTANT" },
  { id: "lawyer-1", name: "承办律师丙", role: "LAWYER" },
];

describe("收案业绩归属选择", () => {
  it("接案顾问可选客户顾问/谈案助理，谈案助理只选谈案助理", () => {
    render(
      <IntakeAttributionFields
        people={people}
        intakeAdvisorId=""
        caseConsultantId=""
        onIntakeAdvisorChange={vi.fn()}
        onCaseConsultantChange={vi.fn()}
      />,
    );

    const advisor = screen.getByLabelText("接案顾问");
    const consultant = screen.getByLabelText("谈案助理");

    expect(
      within(advisor).getByRole("option", { name: "客户顾问甲" }),
    ).toBeInTheDocument();
    expect(
      within(advisor).getByRole("option", { name: "谈案助理乙" }),
    ).toBeInTheDocument();
    expect(
      within(advisor).queryByRole("option", { name: "承办律师丙" }),
    ).not.toBeInTheDocument();
    expect(
      within(consultant).getByRole("option", { name: "谈案助理乙" }),
    ).toBeInTheDocument();
    expect(
      within(consultant).queryByRole("option", { name: "客户顾问甲" }),
    ).not.toBeInTheDocument();
  });

  it("同一人可以同时出现在两个字段", () => {
    const onAdvisor = vi.fn();
    const onConsultant = vi.fn();
    render(
      <IntakeAttributionFields
        people={people}
        intakeAdvisorId=""
        caseConsultantId=""
        onIntakeAdvisorChange={onAdvisor}
        onCaseConsultantChange={onConsultant}
      />,
    );

    fireEvent.change(screen.getByLabelText("接案顾问"), {
      target: { value: "consultant-1" },
    });
    fireEvent.change(screen.getByLabelText("谈案助理"), {
      target: { value: "consultant-1" },
    });

    expect(onAdvisor).toHaveBeenCalledWith("consultant-1");
    expect(onConsultant).toHaveBeenCalledWith("consultant-1");
  });

  it("归属字段以全宽分组渲染，避免被提示文案挤压", () => {
    render(
      <IntakeAttributionFields
        people={people}
        intakeAdvisorId=""
        caseConsultantId=""
        onIntakeAdvisorChange={vi.fn()}
        onCaseConsultantChange={vi.fn()}
      />,
    );

    const group = screen.getByTestId("intake-attribution-fields");
    expect(group).toHaveClass("fitem");
    expect(group).toHaveStyle({ flexBasis: "100%" });
    expect(within(group).getByLabelText("接案顾问")).toBeVisible();
    expect(within(group).getByLabelText("谈案助理")).toBeVisible();
    expect(
      within(group).getByText("用于统计接案和谈案业绩，可选择同一人。"),
    ).toBeVisible();
  });
});
