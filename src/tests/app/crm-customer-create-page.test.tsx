import {
  Children,
  cloneElement,
  isValidElement,
} from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createCustomer: vi.fn(),
  forbidden: vi.fn(),
  previewEnterprise: vi.fn(),
  refresh: vi.fn(),
  requireSession: vi.fn(),
  push: vi.fn(),
  searchEnterprise: vi.fn(),
  searchIndividual: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  forbidden: mocks.forbidden,
  useRouter: () => ({
    push: mocks.push,
    refresh: mocks.refresh,
  }),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: mocks.requireSession,
}));

vi.mock("@/server/crm/customer-entry/actions", () => ({
  createSalesCustomerWithLeadAction: mocks.createCustomer,
  previewSalesEnterpriseCandidateAction: mocks.previewEnterprise,
  searchSalesEnterpriseCandidatesAction: mocks.searchEnterprise,
  searchSalesIndividualDuplicatesAction: mocks.searchIndividual,
}));

vi.mock("@/components/layout/customer-workspace-nav", () => ({
  CustomerWorkspaceNav: () => (
    <nav data-testid="customer-workspace-nav">客户工作区</nav>
  ),
}));

import CrmLayout from "@/app/(app)/crm/layout";
import SalesCustomerNewPage from "@/app/(app)/crm/customers/new/page";

class ForbiddenSignal extends Error {
  constructor() {
    super("FORBIDDEN");
  }
}

type TestUser = {
  id: string;
  role: string;
  rolePermissions?: { permissionKey: string; scope: string }[];
  managerAuthorized?: boolean;
};

function setSession(user: TestUser) {
  mocks.requireSession.mockResolvedValue({
    user: {
      rolePermissions: [],
      managerAuthorized: false,
      ...user,
    },
  });
}

async function composeCustomerRoute() {
  const layout = await CrmLayout({
    children: <span data-testid="customer-route-slot" />,
  });
  const page = await SalesCustomerNewPage();
  const children = Children.map(layout.props.children, (child) =>
    isValidElement(child) &&
    child.props["data-testid"] === "customer-route-slot"
      ? page
      : child,
  );
  return cloneElement(layout, undefined, children);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.forbidden.mockImplementation(() => {
    throw new ForbiddenSignal();
  });
});

afterEach(cleanup);

describe("新增客户真实访问权限", () => {
  it.each(["CLIENT_ADVISOR", "CASE_CONSULTANT"])(
    "内置销售角色 %s 同时具备 crm.read 与 crm.write，可渲染真实父布局和页面",
    async (role) => {
      setSession({ id: `${role}-1`, role });

      const route = await composeCustomerRoute();
      render(route);

      expect(mocks.requireSession).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("customer-workspace-nav")).toBeVisible();
      expect(
        screen.getByRole("heading", { name: "新增客户" }),
      ).toBeVisible();
      expect(mocks.forbidden).not.toHaveBeenCalled();
    },
  );

  it("自定义角色同时具备 crm.read 与 crm.write 时可通过父布局并渲染页面", async () => {
    setSession({
      id: "sales-read-write",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.read", scope: "OWN" },
        { permissionKey: "crm.write", scope: "OWN" },
      ],
    });

    const route = await composeCustomerRoute();
    render(route);

    expect(
      screen.getByRole("heading", { name: "新增客户" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "返回销售机会" }),
    ).toHaveAttribute("href", "/crm/leads");
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });

  it("write-only 自定义角色由页面自身门禁拒绝，不返回可渲染的页面壳", async () => {
    setSession({
      id: "sales-write-only",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.write", scope: "OWN" },
      ],
    });

    await expect(SalesCustomerNewPage()).rejects.toBeInstanceOf(
      ForbiddenSignal,
    );

    expect(mocks.forbidden).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("sales-customer-layout"),
    ).not.toBeInTheDocument();
  });

  it("write-only 自定义角色通过父布局与页面组合时被父布局拦截", async () => {
    setSession({
      id: "sales-write-only-combined",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.write", scope: "OWN" },
      ],
    });

    await expect(composeCustomerRoute()).rejects.toBeInstanceOf(
      ForbiddenSignal,
    );

    expect(mocks.requireSession).toHaveBeenCalledTimes(1);
    expect(mocks.forbidden).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("customer-workspace-nav"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("sales-customer-layout"),
    ).not.toBeInTheDocument();
  });

  it("read-only 自定义角色通过父布局与页面组合时由页面门禁触发 forbidden", async () => {
    setSession({
      id: "sales-read-only",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.read", scope: "OWN" },
      ],
    });

    await expect(composeCustomerRoute()).rejects.toBeInstanceOf(
      ForbiddenSignal,
    );

    expect(mocks.requireSession).toHaveBeenCalledTimes(2);
    expect(mocks.forbidden).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("sales-customer-layout"),
    ).not.toBeInTheDocument();
  });

  it("未登录 redirect 从完整路由原样传播且不进入 forbidden", async () => {
    const redirectError = new Error(
      "NEXT_REDIRECT;replace;/login;307;",
    );
    mocks.requireSession.mockRejectedValue(redirectError);

    await expect(composeCustomerRoute()).rejects.toBe(redirectError);

    expect(mocks.forbidden).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("sales-customer-layout"),
    ).not.toBeInTheDocument();
  });

  it("有 read+write 但无 enterprise.read 时个人客户仍可用，企业类型明确受限", async () => {
    setSession({
      id: "sales-no-enterprise",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.read", scope: "OWN" },
        { permissionKey: "crm.write", scope: "OWN" },
      ],
    });

    const route = await composeCustomerRoute();
    render(route);

    expect(
      screen.getByRole("radio", { name: "企业客户" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "个人客户" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("radio", { name: "个人客户" }),
    ).toBeChecked();
    expect(screen.getByText("无企业档案权限")).toBeVisible();
    expect(
      screen.queryByRole("searchbox", { name: "搜索企业" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "当前客户类型" }),
    ).toHaveTextContent("当前选择：个人客户");
  });

  it("用一套可访问的 radio 切换类型，并由同一响应式网格适配双端", async () => {
    setSession({
      id: "sales-enterprise",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.read", scope: "OWN" },
        { permissionKey: "crm.write", scope: "OWN" },
        { permissionKey: "enterprise.read", scope: "ALL" },
      ],
    });

    const route = await composeCustomerRoute();
    render(route);

    expect(
      screen.getByRole("group", { name: "客户类型" }),
    ).toBeVisible();
    expect(
      screen.getAllByRole("radio", { name: "企业客户" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("radio", { name: "个人客户" }),
    ).toHaveLength(1);
    expect(
      screen.getByRole("radio", { name: "企业客户" }),
    ).toBeChecked();
    expect(screen.getByRole("heading", { name: "查找企业客户" })).toBeVisible();
    expect(
      screen.getByRole("searchbox", { name: "搜索企业" }),
    ).toHaveAttribute(
      "placeholder",
      "输入企业名称、统一社会信用代码或完整电话",
    );

    fireEvent.click(screen.getByRole("radio", { name: "个人客户" }));

    expect(
      screen.getByRole("radio", { name: "个人客户" }),
    ).toBeChecked();
    expect(
      screen.getByRole("status", { name: "当前客户类型" }),
    ).toHaveTextContent("当前选择：个人客户");
    expect(
      screen.getByRole("heading", { name: "填写个人客户信息" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("searchbox", { name: "搜索企业" }),
    ).not.toBeInTheDocument();

    const layout = screen.getByTestId("sales-customer-layout");
    expect(layout.className).toContain("max-w-6xl");
    expect(layout.className).toContain(
      "pb-[calc(6rem+env(safe-area-inset-bottom))]",
    );
    expect(layout.className).toContain("md:pb-8");

    const grid = screen.getByTestId("sales-customer-layout-grid");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain(
      "md:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]",
    );
    expect(grid.className).not.toContain("md:hidden");
  });
});
