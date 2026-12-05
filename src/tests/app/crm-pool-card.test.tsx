import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { PoolLeadCard } from "@/app/(app)/crm/_components/pool-lead-card";

describe("公海客户卡片", () => {
  it("领取前不向客户端传递或展示完整手机号", () => {
    render(
      <PoolLeadCard
        canClaim
        firstFollowUpHours={24}
        lead={{
          id: "cmcrmlead0000000000000001",
          clientName: "测试客户",
          title: "合同纠纷咨询",
          intentLevel: "A",
          sourceName: "官网",
          sourceCategory: "WEBSITE",
          lastEffectiveFollowUpAt: null,
          poolEnteredAt: null,
          returnReason: "连续 10 天无有效跟进",
        }}
      />,
    );

    expect(screen.getByText("领取后查看")).toBeVisible();
  });
});
