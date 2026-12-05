import { describe, expect, it } from "vitest";
import {
  CLIENT_ADVISOR_GRANTS,
  MANAGER_AUTHORIZABLE_EXCLUDED_ROLES,
  MANAGER_GRANTS,
  PERMISSIONS,
  crmScopeFor,
  hasCrmPermission,
  roleChangeClearsManagerAuthorization,
  supportsManagerAuthorization,
} from "@/lib/roles/catalog";

const crmKeys = [
  "crm.read",
  "crm.write",
  "crm.pool.assign",
  "crm.rules.manage",
  "crm.analytics",
] as const;

describe("CRM 权限", () => {
  it("客户顾问只拥有本人 CRM 权限", () => {
    const user = {
      role: "CLIENT_ADVISOR",
      rolePermissions: CLIENT_ADVISOR_GRANTS,
    };
    expect(hasCrmPermission(user, "crm.read")).toBe(true);
    expect(hasCrmPermission(user, "crm.write")).toBe(true);
    expect(hasCrmPermission(user, "crm.pool.assign")).toBe(false);
    expect(hasCrmPermission(user, "crm.rules.manage")).toBe(false);
    expect(hasCrmPermission(user, "crm.analytics")).toBe(false);
    expect(crmScopeFor(user, "crm.read")).toBe("OWN");
    expect(crmScopeFor(user, "crm.write")).toBe("OWN");
  });

  it("合伙人可分配公海但不会获得案件写入之外的新权限", () => {
    const user = { role: "PRINCIPAL_LAWYER" };
    expect(crmScopeFor(user, "crm.read")).toBe("ALL");
    expect(crmScopeFor(user, "crm.write")).toBe("OWN");
    expect(crmScopeFor(user, "crm.pool.assign")).toBe("ALL");
    expect(crmScopeFor(user, "crm.rules.manage")).toBe("ALL");
    expect(crmScopeFor(user, "crm.analytics")).toBe("ALL");
    const outsideCrm = crmScopeFor as (
      roleUser: { role: string },
      key: string,
    ) => string | undefined;
    expect(outsideCrm(user, "matters.write")).toBeUndefined();
  });

  it("自定义角色按显式 CRM 授权工作", () => {
    const user = {
      role: "CUSTOM",
      rolePermissions: [{ permissionKey: "crm.read", scope: "ALL" } as const],
    };
    expect(crmScopeFor(user, "crm.read")).toBe("ALL");
    expect(crmScopeFor(user, "crm.write")).toBeUndefined();
  });

  it("自定义角色的业务管理权不提供隐式 CRM 权限", () => {
    const user = { role: "CUSTOM", managerAuthorized: true };
    expect(crmScopeFor(user, "crm.read")).toBeUndefined();
    expect(crmScopeFor(user, "crm.pool.assign")).toBeUndefined();
    expect(crmScopeFor(user, "crm.analytics")).toBeUndefined();
    expect(hasCrmPermission(user, "crm.read")).toBe(false);
  });

  it("自定义角色的显式 CRM 范围不被业务管理权升级", () => {
    const user = {
      role: "CUSTOM",
      managerAuthorized: true,
      rolePermissions: [{ permissionKey: "crm.read", scope: "OWN" } as const],
    };
    expect(crmScopeFor(user, "crm.read")).toBe("OWN");
  });

  it("业务管理权不能扩大客户顾问的 CRM 权限", () => {
    const user = {
      role: "CLIENT_ADVISOR",
      managerAuthorized: true,
      rolePermissions: MANAGER_GRANTS,
    };
    expect(crmScopeFor(user, "crm.read")).toBe("OWN");
    expect(crmScopeFor(user, "crm.write")).toBe("OWN");
    expect(crmScopeFor(user, "crm.pool.assign")).toBeUndefined();
    expect(crmScopeFor(user, "crm.rules.manage")).toBeUndefined();
    expect(crmScopeFor(user, "crm.analytics")).toBeUndefined();
  });

  it("业务管理权只为其他岗位扩大约定的 CRM 范围", () => {
    const user = { role: "LAWYER", managerAuthorized: true };
    expect(crmScopeFor(user, "crm.read")).toBe("ALL");
    expect(crmScopeFor(user, "crm.pool.assign")).toBe("ALL");
    expect(crmScopeFor(user, "crm.analytics")).toBe("ALL");
    expect(crmScopeFor(user, "crm.write")).toBeUndefined();
    expect(crmScopeFor(user, "crm.rules.manage")).toBeUndefined();
  });

  it("业务管理权资格与角色切换清理使用同一矩阵", () => {
    expect(MANAGER_AUTHORIZABLE_EXCLUDED_ROLES).toEqual([
      "CUSTOM",
      "CLIENT_ADVISOR",
      "CASE_CONSULTANT",
    ]);
    expect(supportsManagerAuthorization("CUSTOM")).toBe(false);
    expect(supportsManagerAuthorization("CLIENT_ADVISOR")).toBe(false);
    expect(supportsManagerAuthorization("CASE_CONSULTANT")).toBe(false);
    expect(supportsManagerAuthorization("LAWYER")).toBe(true);
    expect(
      roleChangeClearsManagerAuthorization(
        "CLIENT_ADVISOR",
        "LAWYER",
        true,
      ),
    ).toBe(true);
    expect(
      roleChangeClearsManagerAuthorization(
        "CASE_CONSULTANT",
        "LAWYER",
        true,
      ),
    ).toBe(true);
    expect(
      roleChangeClearsManagerAuthorization("CUSTOM", "FINANCE", true),
    ).toBe(true);
    expect(
      roleChangeClearsManagerAuthorization("LAWYER", "ASSISTANT", true),
    ).toBe(false);
    expect(
      roleChangeClearsManagerAuthorization("LAWYER", "CUSTOM", false),
    ).toBe(true);
    expect(
      roleChangeClearsManagerAuthorization("CUSTOM", "LAWYER", false),
    ).toBe(false);
  });

  it("五个 CRM 权限登记在客户经营分组且范围受约束", () => {
    for (const key of crmKeys) {
      const definitions = PERMISSIONS.filter((permission) => permission.key === key);
      expect(definitions).toHaveLength(1);
      expect(definitions[0]?.group).toBe("客户经营");
    }
    expect(PERMISSIONS.find((permission) => permission.key === "crm.read")?.scopes)
      .toEqual(["OWN", "ALL"]);
    expect(PERMISSIONS.find((permission) => permission.key === "crm.write")?.scopes)
      .toEqual(["OWN", "ALL"]);
    expect(PERMISSIONS.find((permission) => permission.key === "crm.pool.assign")?.scopes)
      .toEqual(["ALL"]);
    expect(PERMISSIONS.find((permission) => permission.key === "crm.rules.manage")?.scopes)
      .toEqual(["ALL"]);
    expect(PERMISSIONS.find((permission) => permission.key === "crm.analytics")?.scopes)
      .toEqual(["OWN", "ALL"]);
  });
});
