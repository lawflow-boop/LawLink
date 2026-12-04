import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/server/crm/activities", () => ({
  recordSalesLeadActivity: vi.fn(),
}));

vi.mock("@/lib/crm/outbox", () => ({
  queueCrmActivity: vi.fn(),
}));

import { LeadCard } from "@/app/(app)/crm/_components/lead-card";

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: "cmcrmlead0000000000000001",
    title: "劳动争议咨询",
    clientName: "某企业有限公司",
    contactName: "王经理",
    phone: "13900000000",
    stage: "NEW",
    intentLevel: "A" as const,
    nextFollowUpAt: null,
    lastEffectiveFollowUpAt: null,
    poolStatus: "OWNED",
    sourceName: "老客户介绍",
    ...overrides,
  };
}

afterEach(cleanup);

describe("销售机会卡片联系人快照", () => {
  it("已授权联系人显示姓名并以本次联系人快照拨号", () => {
    render(<LeadCard lead={lead()} canWrite />);

    expect(screen.getByText("王经理")).toBeVisible();
    expect(screen.getByText("13900000000")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute("href", "tel:13900000000");
  });

  it("无联系人或电话时不渲染联系方式与 tel 链接", () => {
    render(
      <LeadCard
        lead={lead({
          contactName: undefined,
          phone: undefined,
        })}
        canWrite
      />,
    );

    expect(screen.queryByText("王经理")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
  });
});
