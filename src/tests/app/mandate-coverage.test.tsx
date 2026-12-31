import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { MandateCoverage } from "@/app/(app)/matters/[id]/_components/mandate-coverage";

const procedures = [
  { id: "p1", type: "FIRST_INSTANCE" as const, caseNumber: null, customLabel: null },
  { id: "p2", type: "SECOND_INSTANCE" as const, caseNumber: "二审案号", customLabel: null }
];

it("按程序显示范围缺口，不将已有合同当作所有程序的委托依据", () => {
  const { container } = render(<MandateCoverage matterId="m1" procedures={procedures} contracts={[
    { id:"b1", title:"原委托", procedureScopes:[{procedureId:"p1",state:"COVERED",note:"第一条"}] }
  ]} />);
  expect(container.querySelector("details")).toHaveAttribute("open");
  expect(screen.getByText("1 个程序待核对")).toBeInTheDocument();
  expect(screen.getByText("未登记范围")).toBeInTheDocument();
  expect(screen.getByRole("link",{name:"合同与代理范围"})).toHaveAttribute("href","/finance/reconciliation?matterId=m1&from=matter&tab=contracts");
  expect(screen.queryByRole("link",{name:/冲突复核/})).toBeNull();
});

it("同一程序多份协议并列显示，未决事项按程序计数", () => {
  render(<MandateCoverage matterId="m1" procedures={procedures.slice(1)} contracts={[
    { id:"a", title:"协议一", procedureScopes:[{procedureId:"p2",state:"SUPPLEMENT_REQUIRED",note:"补签"}] },
    { id:"b", title:"协议二", procedureScopes:[{procedureId:"p2",state:"PENDING_REVIEW",note:"核对"}] }
  ]} />);
  expect(screen.getByText("1 个程序待核对")).toBeInTheDocument();
  expect(screen.getByText("需补充委托")).toBeInTheDocument();
  expect(screen.getByText("待复核")).toBeInTheDocument();
  expect(screen.queryByText("查看利益冲突复核")).not.toBeInTheDocument();
});
