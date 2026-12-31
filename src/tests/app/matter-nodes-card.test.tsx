// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  closeCompanionTask: vi.fn(async () => ({ ok: true })),
  createCompanionTasks: vi.fn(async () => ({ createdIds: ["n1"], skippedCodes: [] })),
  confirmDeadline: vi.fn(async () => ({ ok: true })),
  toggleTaskCompleted: vi.fn(async () => ({ ok: true }))
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/server/tasks/actions", () => ({
  closeCompanionTask: mocks.closeCompanionTask,
  createCompanionTasks: mocks.createCompanionTasks,
  toggleTaskCompleted: mocks.toggleTaskCompleted,
  createTask: vi.fn()
}));
vi.mock("@/server/deadlines/confirm", () => ({ confirmDeadline: mocks.confirmDeadline, dismissDeadlineDraft: vi.fn(), completeDeadlineWithSubmission: vi.fn() }));
vi.mock("@/server/events/actions", () => ({ listServiceEvents: vi.fn(async () => []) }));
vi.mock("@/server/procedures/actions", () => ({ toggleDeadlineCompleted: vi.fn() }));
vi.mock("@/server/preservations/actions-v2", () => ({ liftProperty: vi.fn() }));
vi.mock("@/app/(app)/preservation/_components/preservation-dialog", () => ({ RenewPropertyDialog: () => null }));
vi.mock("@/app/(app)/matters/[id]/_components/procedure-content", () => ({ AdjustDeadlineDialog: () => null }));

import { MatterNodesCard } from "@/app/(app)/matters/[id]/_components/matter-nodes";
import type { MatterNode } from "@/lib/matters/nodes";

const appeal: MatterNode = {
  key: "deadline-d1", id: "d1", kind: "deadline", title: "上诉期届满", at: new Date("2099-12-31T00:00:00+08:00"), days: 5,
  procedureId: "p1", procedureLabel: "一审", meta: "判决书送达", pendingConfirm: false,
  companions: [
    { code: "APPEAL_SEAL", gate: "SEAL_BACKFILL", label: "申请上诉文书用章", gateLabel: "用章人盖章回填后关闭", state: "OPEN", taskId: "c1" },
    { code: "APPEAL_FEE", gate: "FINANCE_PAYMENT", label: "准备并核对上诉诉讼费缴纳", gateLabel: "财务核实后关闭", state: "NONE", taskId: null },
    { code: "APPEAL_RECEIPT", gate: "HANDLER_RECEIPT", label: "核对上诉提交回执或交邮凭证", gateLabel: "经办核对后关闭", state: "DONE", taskId: null }
  ]
};
const evidence = { stampedSeals: [], costs: [], documents: [] };

beforeEach(() => vi.clearAllMocks());

describe("节点清单", () => {
  it("节点下写明用章、缴费、回执的状态，多程序时标明所属程序", () => {
    render(<MatterNodesCard nodes={[appeal]} settledCount={0} multiProcedure canManage canCloseCompanion evidence={evidence} />);
    expect(screen.getByText("用章 办理中")).toBeInTheDocument();
    expect(screen.getByText("缴费 未安排")).toBeInTheDocument();
    expect(screen.getByText("回执 已完成")).toBeInTheDocument();
    expect(screen.getByText("一审 · 判决书送达")).toBeInTheDocument();
    expect(screen.getByText("剩 5 天")).toBeInTheDocument();
  });

  it("只读页不出现任何办理入口", () => {
    render(<MatterNodesCard nodes={[appeal, { ...appeal, key: "t", id: "t", kind: "task", title: "任务", companions: [], urgent: false, companion: null } as MatterNode]} settledCount={3} multiProcedure={false} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("用章未回填时不能关闭；有已盖章的用章单时提交该单据", async () => {
    const { unmount } = render(<MatterNodesCard nodes={[appeal]} settledCount={0} multiProcedure={false} canCloseCompanion evidence={evidence} />);
    fireEvent.click(screen.getByRole("button", { name: "用章 办理中" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/还没有已盖章回填的用章单/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "核验关闭" })).toBeDisabled();
    unmount();
    expect(mocks.closeCompanionTask).not.toHaveBeenCalled();
  });

  it("回执以单号核验关闭，只提交回执类凭证", async () => {
    const node = { ...appeal, companions: [{ ...appeal.companions[2], state: "OPEN" as const, taskId: "c3" }] } as MatterNode;
    render(<MatterNodesCard nodes={[node]} settledCount={0} multiProcedure={false} canCloseCompanion evidence={evidence} />);
    fireEvent.click(screen.getByRole("button", { name: "回执 办理中" }));
    fireEvent.change(screen.getByLabelText("回执或交邮单号 *"), { target: { value: " EMS123 " } });
    fireEvent.click(screen.getByRole("button", { name: "核验关闭" }));
    await waitFor(() => expect(mocks.closeCompanionTask).toHaveBeenCalledWith({ taskId: "c3", note: null, documentId: null, receiptRef: "EMS123" }));
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("缴费配套待办支持填写缴费凭证号核验关闭", async () => {
    const node = { ...appeal, companions: [{ ...appeal.companions[1], state: "OPEN" as const, taskId: "c2" }] } as MatterNode;
    render(
      <MatterNodesCard
        nodes={[node]}
        settledCount={0}
        multiProcedure={false}
        canCloseCompanion
        evidence={{ ...evidence, paidReimbursements: [{ id: "rb1", label: "2026-12-20 · 报销实付 ¥1,000 · 诉讼费" }] }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "缴费 办理中" }));
    fireEvent.change(screen.getByLabelText("或填写缴费凭证号"), { target: { value: " PAY-2026-09 " } });
    fireEvent.click(screen.getByRole("button", { name: "核验关闭" }));
    await waitFor(() =>
      expect(mocks.closeCompanionTask).toHaveBeenCalledWith({
        taskId: "c2",
        note: null,
        feeEntryId: null,
        paymentRef: "PAY-2026-09"
      })
    );
  });

  it("待核期限先确认；来源节点已办结的配套待办走核验关闭，不走普通办结", async () => {
    const orphan = { ...appeal, key: "task-c9", id: "c9", kind: "task", title: "申请上诉文书用章", companions: [], urgent: false, companion: { code: "APPEAL_SEAL", gate: "SEAL_BACKFILL", label: "申请上诉文书用章" } } as MatterNode;
    render(<MatterNodesCard nodes={[{ ...appeal, pendingConfirm: true } as MatterNode, orphan]} settledCount={0} multiProcedure={false} canManage canCloseCompanion evidence={evidence} />);
    expect(screen.queryByRole("button", { name: "办结" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "核验关闭" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(mocks.confirmDeadline).toHaveBeenCalledWith({ id: "d1" }));
    expect(mocks.toggleTaskCompleted).not.toHaveBeenCalled();
  });
});

it("按当前责任人筛选，查看节点不核验配套，新增事项沿用已有操作", async () => {
  const add = vi.fn();
  const filter = vi.fn();
  const change = vi.fn();
  const props = {
    nodes: [appeal, { ...appeal, id: "d2", key: "deadline-d2", title: "另一程序时限", companions: [] }],
    owners: { [appeal.key]: { name: "陈宁", mine: true } },
    multiProcedure: true, settledCount: 0, canManage: true,
    onMineChange: filter, add: { onAddTask: add }
  };
  const { rerender } = render(<MatterNodesCard {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "我负责" }));
  expect(filter).toHaveBeenCalledWith(true);
  rerender(<MatterNodesCard {...props} mine />);
  expect(screen.queryByText("另一程序时限")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: appeal.title }));
  const panel = within(await screen.findByRole("dialog"));
  expect(panel.getByText("申请上诉文书用章")).toBeVisible();
  expect(panel.getByText("办理中")).toBeVisible();
  expect(mocks.closeCompanionTask).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole("button", { name: "关闭" }));
  rerender(<MatterNodesCard {...props} addDialog={{ open: true, onChange: change }} />);
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /任务.*可指派/ }));
  expect(change).toHaveBeenCalledWith(false);
  expect(add).toHaveBeenCalledOnce();
});
