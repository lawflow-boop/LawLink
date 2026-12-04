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
    render(
      <LeadCard
        lead={lead({
          phone: "+86 139 0000 0000 ext 123",
        })}
        canWrite
      />,
    );

    expect(screen.getByText("王经理")).toBeVisible();
    expect(
      screen.getByText("+86 139 0000 0000 ext 123"),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute(
      "href",
      "tel:+8613900000000;ext=123",
    );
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
    expect(screen.getByText("未留电话")).toBeVisible();
  });

  it("非法或待确认电话保留文本但不生成 tel 链接", () => {
    render(
      <LeadCard
        lead={lead({
          contactName: "待确认联系人",
          phone: "待确认",
        })}
        canWrite
      />,
    );

    expect(
      screen.getByText("待确认联系人"),
    ).toBeVisible();
    expect(screen.getByText("待确认")).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("电话格式不可拨"),
    ).toBeVisible();
  });
});
