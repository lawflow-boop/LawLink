import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { DecisionPanel } from "@/app/(app)/approvals/reimbursements/[id]/decision";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/matters/payment-task-picker", () => ({ PaymentTaskPicker: () => null }));
vi.mock("@/components/patterns/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => false) }));
vi.mock("@/server/reimbursements/actions", () => ({ processReimbursement: vi.fn() }));

it("财务实付在确认前拦截早于批准日的日期，当日允许确认", () => {
  render(<DecisionPanel id="r1" summary="交通" actions={["POST"]} earliestPayment="2025-02-02" />);
  const input = screen.getByLabelText("实际付款日");
  const post = screen.getByRole("button", { name: "确认实付记账" });
  fireEvent.change(screen.getByLabelText("付款凭证号"), { target: { value: "QA" } });
  fireEvent.change(input, { target: { value: "2025-02-01" } });
  fireEvent.click(post);
  expect(confirmDialog).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("2025-02-02");
  expect(input.getAttribute("min")).toBe("2025-02-02");
  fireEvent.change(input, { target: { value: "2025-02-02" } });
  fireEvent.click(post);
  expect(confirmDialog).toHaveBeenCalledTimes(1);
});
