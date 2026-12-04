import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  requireCrmSession: vi.fn(),
}));

vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));

import SalesCustomerNewPage from "@/app/(app)/crm/customers/new/page";

function crmSession(input: {
  id: string;
  role: string;
  rolePermissions?: { permissionKey: string; scope: string }[];
  managerAuthorized?: boolean;
}) {
  return {
    session: {
      user: {
        rolePermissions: [],
        managerAuthorized: false,
        ...input,
      },
    },
    scope: "OWN",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("新增客户页面壳", () => {
  it("有 crm.write 时通过真实 route 渲染标题和返回销售机会链接", async () => {
    mocks.requireCrmSession.mockResolvedValue(
      crmSession({
        id: "advisor-1",
        role: "CLIENT_ADVISOR",
      }),
    );

    const page = await SalesCustomerNewPage();
    render(page);

    expect(mocks.requireCrmSession).toHaveBeenCalledWith("crm.write");
    expect(
      screen.getByRole("heading", { name: "新增客户" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "返回销售机会" }),
    ).toHaveAttribute("href", "/crm/leads");
  });

  it("没有 crm.write 时由服务端门禁拒绝且不渲染新增客户页面", async () => {
    const denied = new ActionError("当前岗位无权执行客户经营操作");
    mocks.requireCrmSession.mockRejectedValue(denied);

    await expect(SalesCustomerNewPage()).rejects.toBe(denied);

    expect(
      screen.queryByRole("heading", { name: "新增客户" }),
    ).not.toBeInTheDocument();
  });

  it("没有 enterprise.read 时只禁用企业类型，个人类型仍可使用", async () => {
    mocks.requireCrmSession.mockResolvedValue(
      crmSession({
        id: "sales-1",
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "crm.write", scope: "OWN" },
        ],
      }),
    );

    const page = await SalesCustomerNewPage();
    render(page);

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
    expect(screen.getByRole("status")).toHaveTextContent(
      "当前选择：个人客户",
    );
  });

  it("用一套可访问的 radio 切换类型，并由同一响应式网格适配双端", async () => {
    mocks.requireCrmSession.mockResolvedValue(
      crmSession({
        id: "sales-2",
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "crm.write", scope: "OWN" },
          { permissionKey: "enterprise.read", scope: "ALL" },
        ],
      }),
    );

    const page = await SalesCustomerNewPage();
    render(page);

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

    fireEvent.click(screen.getByRole("radio", { name: "个人客户" }));

    expect(
      screen.getByRole("radio", { name: "个人客户" }),
    ).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent(
      "当前选择：个人客户",
    );
    expect(
      screen.getByRole("heading", { name: "填写个人客户信息" }),
    ).toBeVisible();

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
