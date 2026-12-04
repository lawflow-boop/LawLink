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

  it("CLIENT_ADVISOR 有 crm.write 时显示新增客户入口", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "advisor-1",
          role: "CLIENT_ADVISOR",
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

    const link = screen.getByRole("link", { name: "新增客户" });
    expect(link).toBeVisible();
    expect(link).toHaveAttribute("href", "/crm/customers/new");
  });

  it("没有 crm.write 时不显示新增客户入口", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "custom-reader-1",
          role: "CUSTOM",
          rolePermissions: [
            { permissionKey: "crm.read", scope: "ALL" },
          ],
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
    expect(
      screen.queryByRole("link", { name: "新增客户" }),
    ).not.toBeInTheDocument();
  });

  it("managerAuthorized=true 且仅 crm.read=ALL 时不显示新增客户入口", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "manager-reader-1",
          role: "LAWYER",
          rolePermissions: [
            { permissionKey: "crm.read", scope: "ALL" },
          ],
          managerAuthorized: true,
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
    expect(
      screen.queryByRole("link", { name: "新增客户" }),
    ).not.toBeInTheDocument();
  });
});
