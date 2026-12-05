import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pathname: "/clients",
  principal: {
    user: {
      id: "user-1",
      role: "PRINCIPAL_LAWYER",
      rolePermissions: [],
      managerAuthorized: false,
    },
  },
  advisor: {
    user: {
      id: "user-2",
      role: "CLIENT_ADVISOR",
      rolePermissions: [],
      managerAuthorized: false,
    },
  },
  currentSession: null as { user: Record<string, unknown> } | null,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: mocks.currentSession }),
}));

import { CustomerWorkspaceNav } from "@/components/layout/customer-workspace-nav";

describe("客户工作区导航", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = "/clients";
    mocks.currentSession = mocks.principal;
  });

  afterEach(cleanup);

  it("完整权限用户看到客户档案、今日行动、销售机会、公海和经营分析", () => {
    render(<CustomerWorkspaceNav />);

    for (const label of [
      "客户档案",
      "今日行动",
      "销售机会",
      "公海",
      "经营分析",
    ]) {
      expect(screen.getByRole("link", { name: label })).toBeVisible();
    }
    expect(
      screen.getByRole("link", { name: "客户档案" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("客户顾问只看到 CRM 入口，不显示客户档案和经营分析", () => {
    mocks.currentSession = mocks.advisor;
    mocks.pathname = "/crm/pool";
    render(<CustomerWorkspaceNav />);

    expect(
      screen.queryByRole("link", { name: "客户档案" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "经营分析" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "今日行动" })).toBeVisible();
    expect(screen.getByRole("link", { name: "销售机会" })).toBeVisible();
    expect(screen.getByRole("link", { name: "公海" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("新增客户页面把销售机会入口标记为当前页", () => {
    mocks.currentSession = mocks.advisor;
    mocks.pathname = "/crm/customers/new";
    render(<CustomerWorkspaceNav />);

    expect(
      screen.getByRole("link", { name: "销售机会" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("导航入口保持至少 44px 触控高度", () => {
    render(<CustomerWorkspaceNav />);

    for (const link of screen.getAllByRole("link")) {
      expect(link.className).toContain("min-h-11");
    }
  });
});
