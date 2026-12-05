import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  preview: vi.fn(),
}));

vi.mock("@/server/crm/rules", () => ({
  saveLeadPoolRule: mocks.save,
  previewLeadPoolRule: mocks.preview,
}));

import { PoolRuleForm } from "@/app/(admin)/admin/crm-rules/_components/pool-rule-form";

const INITIAL = {
  version: 1,
  enabled: true,
  warningDays: 7,
  graceDays: 3,
  firstFollowUpHours: 24,
  maxActiveLeads: null,
};

describe("公海规则表单", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.save.mockResolvedValue({ ok: true, version: 2 });
    mocks.preview.mockResolvedValue({
      OWNED: 5,
      WARNING: 2,
      POOL: 1,
      PROTECTED: 1,
      SCHEDULED: 3,
      EXCLUDED: 4,
    });
  });

  it("保存 7 天预警、3 天宽限和 24 小时首跟", async () => {
    render(<PoolRuleForm initial={INITIAL} />);

    fireEvent.click(screen.getByRole("button", { name: "保存规则" }));

    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith({
        ...INITIAL,
      }),
    );
    expect(await screen.findByText("规则已保存，当前版本 2")).toBeVisible();
  });

  it("保存前可以预览各阶段客户数量", async () => {
    render(<PoolRuleForm initial={INITIAL} />);

    fireEvent.click(screen.getByRole("button", { name: "预览影响" }));

    await waitFor(() => expect(mocks.preview).toHaveBeenCalledWith(INITIAL));
    expect(await screen.findByText("预警 2 户")).toBeVisible();
    expect(screen.getByText("将入公海 1 户")).toBeVisible();
  });
});
