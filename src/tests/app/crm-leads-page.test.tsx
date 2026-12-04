import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listSalesLeads: vi.fn(),
  requireCrmSession: vi.fn(),
}));

vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));

vi.mock("@/server/crm/leads", () => ({
  listSalesLeads: mocks.listSalesLeads,
}));

import CrmLeadsPage from "@/app/(app)/crm/leads/page";

afterEach(cleanup);

describe("CRM 销售机会页面", () => {
  it("标题和空状态统一使用销售机会，不再把机会称作客户", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "user-1",
          role: "PRINCIPAL_LAWYER",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(
      screen.getByRole("heading", { name: "销售机会" }),
    ).toBeVisible();
    expect(screen.getByText("共 0 个销售机会")).toBeVisible();
    expect(screen.getByText("没有符合条件的销售机会")).toBeVisible();
  });
});
