import { describe, expect, it } from "vitest";
import {
  ADMINISTRATIVE_ROLE_ID,
  CLIENT_ADVISOR_GRANTS,
  CLIENT_ADVISOR_ENTERPRISE_GRANTS,
  PERMISSIONS,
  PRINCIPAL_ENTERPRISE_GRANTS,
  copyBuiltinGrants,
  enterpriseScopeFor,
  type RoleGrant,
} from "@/lib/roles/catalog";

const enterpriseKeys = [
  "enterprise.read",
  "enterprise.write",
  "enterprise.import",
  "enterprise.export",
  "enterprise.sensitive.reveal",
] as const;

function user(role: string, rolePermissions?: RoleGrant[], managerAuthorized = false) {
  return { role, rolePermissions, managerAuthorized };
}

describe("企业档案权限", () => {
  it("五个企业权限各注册一次，且保留既有 import", () => {
    for (const key of enterpriseKeys) {
      expect(PERMISSIONS.filter((permission) => permission.key === key)).toHaveLength(1);
    }
  });

  it("客户顾问可读并仅对本人企业揭开敏感联系方式", () => {
    const advisor = user(
      "CLIENT_ADVISOR",
      CLIENT_ADVISOR_ENTERPRISE_GRANTS,
    );

    expect(enterpriseScopeFor(advisor, "enterprise.read")).toBe("ALL");
    expect(
      enterpriseScopeFor(advisor, "enterprise.sensitive.reveal"),
    ).toBe("OWN");
    expect(enterpriseScopeFor(advisor, "enterprise.import")).toBeUndefined();
    expect(enterpriseScopeFor(advisor, "enterprise.write")).toBeUndefined();
    expect(enterpriseScopeFor(advisor, "enterprise.export")).toBeUndefined();
  });

  it("合伙人获得完整企业权限", () => {
    const principal = user("PRINCIPAL_LAWYER");

    for (const key of enterpriseKeys) {
      expect(enterpriseScopeFor(principal, key)).toBe("ALL");
    }
    expect(
      PRINCIPAL_ENTERPRISE_GRANTS.map((grant) => grant.permissionKey),
    ).toEqual(enterpriseKeys);
  });

  it.each([
    "INDEPENDENT_LAWYER",
    "LAWYER",
    "ASSISTANT",
    "FINANCE",
    ADMINISTRATIVE_ROLE_ID,
  ])("普通内置角色 %s 没有企业权限", (role) => {
    const roleUser = user(role);
    for (const key of enterpriseKeys) {
      expect(enterpriseScopeFor(roleUser, key)).toBeUndefined();
    }
  });

  it("自定义角色严格按配置获得范围", () => {
    const custom = user("CUSTOM", [
      { permissionKey: "enterprise.read", scope: "ALL" },
      { permissionKey: "enterprise.import", scope: "ALL" },
      { permissionKey: "enterprise.sensitive.reveal", scope: "OWN" },
    ]);

    expect(enterpriseScopeFor(custom, "enterprise.read")).toBe("ALL");
    expect(enterpriseScopeFor(custom, "enterprise.import")).toBe("ALL");
    expect(
      enterpriseScopeFor(custom, "enterprise.sensitive.reveal"),
    ).toBe("OWN");
    expect(enterpriseScopeFor(custom, "enterprise.write")).toBeUndefined();
    expect(enterpriseScopeFor(custom, "enterprise.export")).toBeUndefined();
  });

  it("业务管理权不自动扩大企业权限", () => {
    const manager = user(
      "LAWYER",
      [
        { permissionKey: "enterprise.write", scope: "ALL" },
        { permissionKey: "enterprise.import", scope: "ALL" },
        { permissionKey: "enterprise.export", scope: "ALL" },
        { permissionKey: "enterprise.sensitive.reveal", scope: "ALL" },
      ],
      true,
    );

    for (const key of enterpriseKeys) {
      expect(enterpriseScopeFor(manager, key)).toBeUndefined();
    }
  });

  it("复制合伙人模板会合入企业权限且不重复 key", () => {
    const grants = copyBuiltinGrants("PRINCIPAL_LAWYER");
    const keys = grants.map((grant) => grant.permissionKey);

    expect(new Set(keys).size).toBe(keys.length);
    for (const key of enterpriseKeys) {
      expect(grants.filter((grant) => grant.permissionKey === key)).toHaveLength(
        1,
      );
    }
  });

  it("客户顾问复制模板合并 CRM 与企业固定权限", () => {
    expect(copyBuiltinGrants("CLIENT_ADVISOR")).toEqual([
      ...CLIENT_ADVISOR_GRANTS,
      ...CLIENT_ADVISOR_ENTERPRISE_GRANTS,
    ]);
  });
});
