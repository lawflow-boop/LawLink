import { describe, expect, it } from "vitest";
import {
  canSeeCustomerWorkspace,
  customerWorkspaceHome,
  isCustomerWorkspacePath,
  primaryNav,
  resolvePrimaryNav,
} from "@/components/layout/nav-config";
import type { RoleUser } from "@/lib/roles/catalog";

describe("统一客户工作区主导航", () => {
  it("主导航只保留一个客户入口，不再单列客户经营", () => {
    const customerItems = primaryNav.filter(
      (item) => item.href === "/clients" || item.href === "/crm",
    );

    expect(customerItems).toHaveLength(1);
    expect(customerItems[0]).toMatchObject({
      label: "客户",
      href: "/clients",
    });
    expect(primaryNav.some((item) => item.label === "客户经营")).toBe(false);
  });

  it("同时有客户和 CRM 权限时进入客户档案", () => {
    const user = {
      role: "PRINCIPAL_LAWYER",
    } as RoleUser;

    expect(canSeeCustomerWorkspace(user)).toBe(true);
    expect(customerWorkspaceHome(user)).toBe("/clients");
    expect(
      resolvePrimaryNav(user).find((item) => item.label === "客户")?.href,
    ).toBe("/clients");
  });

  it("只有 CRM 权限的客户顾问仍看到客户入口并进入 CRM", () => {
    const user = {
      role: "CLIENT_ADVISOR",
    } as RoleUser;

    expect(canSeeCustomerWorkspace(user)).toBe(true);
    expect(customerWorkspaceHome(user)).toBe("/crm");
    expect(
      resolvePrimaryNav(user).find((item) => item.label === "客户")?.href,
    ).toBe("/crm");
  });

  it("无客户或 CRM 权限时不显示统一客户入口", () => {
    const user = {
      role: "CUSTOM",
      rolePermissions: [],
    } as RoleUser;

    expect(canSeeCustomerWorkspace(user)).toBe(false);
    expect(customerWorkspaceHome(user)).toBeNull();
    expect(
      resolvePrimaryNav(user).some((item) => item.label === "客户"),
    ).toBe(false);
  });

  it("客户档案和 CRM 子路由都归属客户工作区", () => {
    expect(isCustomerWorkspacePath("/clients")).toBe(true);
    expect(isCustomerWorkspacePath("/clients/client-1")).toBe(true);
    expect(isCustomerWorkspacePath("/crm")).toBe(true);
    expect(isCustomerWorkspacePath("/crm/leads/lead-1")).toBe(true);
    expect(isCustomerWorkspacePath("/matters")).toBe(false);
  });
});
