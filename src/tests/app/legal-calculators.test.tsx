import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LateInterestCalc } from "@/app/(app)/tools/calc/_components/late-interest-calc";
import { CourtFeeCalc } from "@/app/(app)/tools/calc/_components/court-fee-calc";
import { DaysCalc } from "@/app/(app)/tools/calc/_components/days-calc";

afterEach(cleanup);
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("明确计息起止日，待核一般利息不合计，编辑时清除旧数值", () => {
  render(<LateInterestCalc />);
  click("计算");
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fill(/初始加倍部分/, "1000000");
  fill(/首个计息日/, "2026-01-01");
  fill(/最后计息日/, "2026-12-31");
  click("计算");
  expect(screen.getByText("63875.00 元")).toBeInTheDocument();
  expect(screen.queryByText(/两项利息合计/)).toBeNull();
  click("文书未确定给付");
  expect(screen.queryByText("63875.00 元")).toBeNull();
  click("计算");
  expect(screen.getByText("1063875.00 元")).toBeInTheDocument();
  fill(/首个计息日/, "2014-07-31");
  click("计算");
  expect(screen.getByRole("alert")).toHaveTextContent("旧规则");
  expect(screen.queryByText("1063875.00 元")).toBeNull();
});

it("金额为空不取默认值，切换案由清空旧结果，知识产权区分有无争议金额", () => {
  render(<CourtFeeCalc />);
  click("计算");
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fill(/诉讼请求金额/, "10020");
  click("计算");
  expect(screen.getByText(/50\.50/)).toBeInTheDocument();
  expect(screen.getByText(/25\.25/)).toBeInTheDocument();
  click("知识产权");
  expect(screen.queryByText(/25\.25/)).toBeNull();
  fill(/争议金额/, "0");
  click("计算");
  expect(screen.getByText(/幅度内/)).toBeInTheDocument();
  fill(/争议金额/, "100000");
  click("计算");
  expect(screen.getByText(/2,300\.00/)).toBeInTheDocument();
});

it("拒绝截断小数天，切换基准日即清除旧日期", () => {
  render(<DaysCalc />);
  click("加减天数");
  fill(/基准日/, "2024-02-28");
  fill(/加减天数（/, "1.5");
  click("计算");
  expect(screen.getByRole("alert")).toHaveTextContent("整数");
  fill(/加减天数（/, "1");
  click("计算");
  expect(screen.getByText("2024-02-29")).toBeInTheDocument();
  fill(/基准日/, "2024-02-27");
  expect(screen.queryByText("2024-02-29")).toBeNull();
});
