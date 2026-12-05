import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bulkAssignSalesLeads: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@/server/crm/ownership", () => ({
  bulkAssignSalesLeads: mocks.bulkAssignSalesLeads,
}));

import { PoolManagerControls } from "@/app/(app)/crm/_components/pool-manager-controls";

describe("公海管理者批量分配", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bulkAssignSalesLeads.mockResolvedValue({ ok: true, count: 2 });
  });

  it("把选中的客户批量分配给指定销售", async () => {
    render(
      <PoolManagerControls
        leads={[
          { id: "cmcrmlead0000000000000001", clientName: "客户甲" },
          { id: "cmcrmlead0000000000000002", clientName: "客户乙" },
        ]}
        owners={[
          { id: "cmcrmuser0000000000000001", name: "销售甲" },
          { id: "cmcrmuser0000000000000002", name: "销售乙" },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "选择 客户甲" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 客户乙" }));
    fireEvent.change(screen.getByLabelText("分配给"), {
      target: { value: "cmcrmuser0000000000000002" },
    });
    fireEvent.change(screen.getByLabelText("分配原因"), {
      target: { value: "按区域分配" },
    });
    fireEvent.click(screen.getByRole("button", { name: "批量分配" }));

    await waitFor(() =>
      expect(mocks.bulkAssignSalesLeads).toHaveBeenCalledWith({
        salesLeadIds: [
          "cmcrmlead0000000000000001",
          "cmcrmlead0000000000000002",
        ],
        ownerId: "cmcrmuser0000000000000002",
        reason: "按区域分配",
      }),
    );
    expect(mocks.refresh).toHaveBeenCalled();
  });
});
