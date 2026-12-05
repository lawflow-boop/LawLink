import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ClientCrmSummaryPanel,
  ClientDetailTabs,
} from "@/app/(app)/clients/[id]/_components/client-detail-tabs";

afterEach(cleanup);

describe("客户详情销售机会标签", () => {
  it("有 CRM 权限时显示销售机会与跟进标签并标记当前标签", () => {
    render(
      <ClientDetailTabs
        clientId="client-1"
        showCrm
        activeTab="sales"
      />,
    );

    expect(
      screen.getByRole("link", { name: "客户档案" }),
    ).toHaveAttribute("href", "/clients/client-1");
    expect(
      screen.getByRole("link", { name: "销售机会与跟进" }),
    ).toHaveAttribute("href", "/clients/client-1?tab=sales");
    expect(
      screen.getByRole("link", { name: "销售机会与跟进" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("无 CRM 权限时不显示销售机会标签", () => {
    render(
      <ClientDetailTabs
        clientId="client-1"
        showCrm={false}
        activeTab="archive"
      />,
    );

    expect(
      screen.queryByRole("link", { name: "销售机会与跟进" }),
    ).not.toBeInTheDocument();
  });

  it("销售机会摘要展示负责人、阶段和待办跟进", () => {
    render(
      <ClientCrmSummaryPanel
        clientName="测试客户有限公司"
        summary={{
          id: "lead-1",
          title: "劳动争议咨询",
          stage: "NEED_CONFIRMED",
          intentLevel: "A",
          poolStatus: "OWNED",
          ownerName: "销售甲",
          nextFollowUpAt: new Date("2026-12-05T02:00:00.000Z"),
          lastEffectiveFollowUpAt: new Date(
            "2026-12-04T02:00:00.000Z",
          ),
          followUps: [
            {
              id: "follow-1",
              title: "发送材料清单",
              type: "MATERIAL",
              dueAt: new Date("2026-12-05T02:00:00.000Z"),
              status: "PENDING",
            },
          ],
          latestActivity: {
            summary: "客户确认本周到所",
            outcome: "VISIT_BOOKED",
            occurredAt: new Date("2026-12-04T02:00:00.000Z"),
          },
        }}
      />,
    );

    expect(screen.getByText("劳动争议咨询")).toBeVisible();
    expect(screen.getByText("需求确认")).toBeVisible();
    expect(screen.getByText("销售甲")).toBeVisible();
    expect(screen.getByText("发送材料清单")).toBeVisible();
    expect(screen.getByText("客户确认本周到所")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "打开销售机会" }),
    ).toHaveAttribute("href", "/crm/leads/lead-1");
  });

  it("没有可见销售机会时不泄漏其他机会并给出安全空状态", () => {
    render(
      <ClientCrmSummaryPanel
        clientName="测试客户有限公司"
        summary={null}
      />,
    );

    expect(screen.getByText("暂无可见的进行中销售机会")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "查看销售机会" }),
    ).toHaveAttribute(
      "href",
      "/crm/leads?search=%E6%B5%8B%E8%AF%95%E5%AE%A2%E6%88%B7%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8",
    );
  });
});
