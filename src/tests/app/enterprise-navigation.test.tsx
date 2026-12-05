import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
}));
vi.mock("@/components/layout/topbar-action", () => ({
  useTopbarAction: vi.fn(),
}));

import { ClientsView } from "@/app/(app)/clients/_components/clients-view";
import {
  canSeeEnterpriseNavigation,
  primaryNav,
} from "@/components/layout/nav-config";
import type { RoleGrant, RoleUser } from "@/lib/roles/catalog";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("企业档案导航", () => {
  it("primaryNav 包含企业档案入口，不修改移动底部导航", () => {
    expect(primaryNav).toContainEqual(
      expect.objectContaining({
        label: "企业档案",
        href: "/enterprise",
      }),
    );
  });

  it.each([
    [{ role: "PRINCIPAL_LAWYER" }, true],
    [{ role: "CLIENT_ADVISOR" }, true],
    [
      {
        role: "CUSTOM",
        rolePermissions: [{ permissionKey: "enterprise.read", scope: "ALL" }],
      },
      true,
    ],
    [
      {
        role: "CUSTOM",
        rolePermissions: [
          {
            permissionKey: "enterprise.import",
            scope: "ALL",
          } as unknown as RoleGrant,
        ],
      },
      false,
    ],
    [{ role: "LAWYER", managerAuthorized: true }, false],
    [{ role: "LAWYER" }, false],
  ] satisfies Array<[RoleUser, boolean]>)("企业导航权限矩阵 %#", (user, visible) => {
    expect(canSeeEnterpriseNavigation(user)).toBe(visible);
  });

  it("客户页顶部仅对有权用户显示企业档案搜索入口", () => {
    const data = {
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    };
    const { rerender } = render(
      <ClientsView
        initialData={data}
        initialFilters={{ search: "", type: "ALL" }}
        canViewEnterprise
        canViewCrmAnalytics={false}
      />,
    );
    expect(screen.getByRole("link", { name: "企业档案" })).toHaveAttribute(
      "href",
      "/enterprise",
    );

    rerender(
      <ClientsView
        initialData={data}
        initialFilters={{ search: "", type: "ALL" }}
        canViewEnterprise={false}
        canViewCrmAnalytics={false}
      />,
    );
    expect(
      screen.queryByRole("link", { name: "企业档案" }),
    ).not.toBeInTheDocument();
  });

  it("客户页顶部只向全所 CRM 分析用户显示经营分析入口", () => {
    const data = { items: [], total: 0, page: 1, pageSize: 20 };
    const { rerender } = render(
      <ClientsView
        initialData={data}
        initialFilters={{ search: "", type: "ALL" }}
        canViewEnterprise={false}
        canViewCrmAnalytics
      />,
    );
    expect(
      screen.getByRole("link", { name: "客户经营分析" }),
    ).toHaveAttribute("href", "/crm/analytics");

    rerender(
      <ClientsView
        initialData={data}
        initialFilters={{ search: "", type: "ALL" }}
        canViewEnterprise={false}
        canViewCrmAnalytics={false}
      />,
    );
    expect(
      screen.queryByRole("link", { name: "客户经营分析" }),
    ).not.toBeInTheDocument();
  });
});
