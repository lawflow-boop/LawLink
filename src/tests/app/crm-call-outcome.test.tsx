import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordSalesLeadActivity: vi.fn(),
  queueCrmActivity: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/server/crm/activities", () => ({
  recordSalesLeadActivity: mocks.recordSalesLeadActivity,
}));
vi.mock("@/lib/crm/outbox", () => ({
  queueCrmActivity: mocks.queueCrmActivity,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

import { CallOutcomeSheet } from "@/app/(app)/crm/_components/call-outcome-sheet";

const LEAD_ID = "cmcrmlead0000000000000001";
const OPERATION_ID = "11111111-1111-4111-8111-111111111111";

describe("移动端通话结果", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(crypto, "randomUUID").mockReturnValue(OPERATION_ID);
    mocks.recordSalesLeadActivity.mockRejectedValue(
      new Error("销售机会已被其他人更新，请刷新后重试"),
    );
  });

  it("接通电话必须有摘要并复用同一操作编号重试", async () => {
    render(<CallOutcomeSheet salesLeadId={LEAD_ID} clientName="测试客户" />);

    fireEvent.click(screen.getByRole("button", { name: "记录通话" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("radio", { name: "接通" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "明天" }));
    fireEvent.click(screen.getByRole("button", { name: "保存通话结果" }));

    expect(await screen.findByText("接通电话必须填写沟通摘要")).toBeVisible();
    expect(screen.getByLabelText("沟通摘要")).toHaveFocus();
    expect(mocks.recordSalesLeadActivity).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("沟通摘要"), {
      target: { value: "客户询问代理费" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存通话结果" }));

    await waitFor(() =>
      expect(mocks.recordSalesLeadActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          salesLeadId: LEAD_ID,
          outcome: "CONNECTED",
          summary: "客户询问代理费",
          operationId: OPERATION_ID,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "保存通话结果" }));
    await waitFor(() =>
      expect(mocks.recordSalesLeadActivity).toHaveBeenCalledTimes(2),
    );
    for (const [payload] of mocks.recordSalesLeadActivity.mock.calls) {
      expect(payload.operationId).toBe(OPERATION_ID);
    }
  });

  it("预约到所必须填写到所时间", async () => {
    render(<CallOutcomeSheet salesLeadId={LEAD_ID} clientName="测试客户" />);
    fireEvent.click(screen.getByRole("button", { name: "记录通话" }));
    fireEvent.click(screen.getByRole("radio", { name: "预约到所" }));
    fireEvent.change(screen.getByLabelText("沟通摘要"), {
      target: { value: "客户明天下午到所" },
    });
    fireEvent.click(screen.getByRole("button", { name: "明天" }));
    fireEvent.click(screen.getByRole("button", { name: "保存通话结果" }));

    expect(await screen.findByText("预约到所必须填写到所时间")).toBeVisible();
    expect(screen.getByLabelText("到所时间")).toHaveFocus();
    expect(mocks.recordSalesLeadActivity).not.toHaveBeenCalled();
  });

  it("请求因网络失败时写入本机队列并提示等待", async () => {
    mocks.recordSalesLeadActivity.mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    render(<CallOutcomeSheet salesLeadId={LEAD_ID} clientName="测试客户" />);
    fireEvent.click(screen.getByRole("button", { name: "记录通话" }));
    fireEvent.change(screen.getByLabelText("沟通摘要"), {
      target: { value: "客户要求晚点再联系" },
    });
    fireEvent.click(screen.getByRole("button", { name: "3 天后" }));
    fireEvent.click(screen.getByRole("button", { name: "保存通话结果" }));

    await waitFor(() =>
      expect(mocks.queueCrmActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          operationId: OPERATION_ID,
          salesLeadId: LEAD_ID,
          payload: expect.objectContaining({
            outcome: "CONNECTED",
            summary: "客户要求晚点再联系",
          }),
        }),
      ),
    );
    expect(await screen.findByText("等待网络")).toBeVisible();
  });

  it("服务端不可达的通用网络错误也进入本机队列", async () => {
    mocks.recordSalesLeadActivity.mockRejectedValueOnce(
      new Error("An unexpected response was received from the server."),
    );
    render(<CallOutcomeSheet salesLeadId={LEAD_ID} clientName="测试客户" />);
    fireEvent.click(screen.getByRole("button", { name: "记录通话" }));
    fireEvent.change(screen.getByLabelText("沟通摘要"), {
      target: { value: "客户要求晚点再联系" },
    });
    fireEvent.click(screen.getByRole("button", { name: "3 天后" }));
    fireEvent.click(screen.getByRole("button", { name: "保存通话结果" }));

    await waitFor(() => expect(mocks.queueCrmActivity).toHaveBeenCalled());
    expect(await screen.findByText("等待网络")).toBeVisible();
  });
});
