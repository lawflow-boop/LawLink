// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  BUILTIN_ROLES,
  CASE_CONSULTANT_GRANTS,
  CLIENT_ADVISOR_ENTERPRISE_GRANTS,
  CLIENT_ADVISOR_GRANTS,
  MANAGER_GRANTS,
  copyBuiltinGrants,
  crmScopeFor,
  enterpriseScopeFor,
  hasCustomPermission,
  roleDisplayName,
  supportsManagerAuthorization,
} from "@/lib/roles/catalog";
import { roleMutation } from "@/lib/roles/service";
import { userRoleLabel } from "@/lib/enums";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
  },
}));

const expectedGrants = [
  ...CLIENT_ADVISOR_GRANTS,
  ...CLIENT_ADVISOR_ENTERPRISE_GRANTS,
  { permissionKey: "clients.read", scope: "OWN" },
  { permissionKey: "matters.read", scope: "OWN" },
  { permissionKey: "intakes.create", scope: "OWN" },
  { permissionKey: "documents.read", scope: "OWN" },
  { permissionKey: "documents.write", scope: "OWN" },
  { permissionKey: "finance.read", scope: "OWN" },
];

describe("谈案助理固定权限矩阵", () => {
  it("包含客户顾问全部 CRM、企业权限以及收案工作权限", () => {
    expect(CASE_CONSULTANT_GRANTS).toEqual(expectedGrants);
    expect(copyBuiltinGrants("CASE_CONSULTANT")).toEqual(expectedGrants);
  });

  it("明确不包含案件办理、材料下载、财务写入和审批级权限", () => {
    const keys = new Set(CASE_CONSULTANT_GRANTS.map((grant) => grant.permissionKey));

    for (const key of [
      "matters.write",
      "clients.write",
      "documents.download",
      "finance.write",
      "reports.read",
      "archive.read",
      "contacts.manage",
    ] as const) {
      expect(keys.has(key)).toBe(false);
    }
  });

  it("业务管理权不会扩大 CRM 或企业档案权限", () => {
    const forged = {
      role: "CASE_CONSULTANT",
      managerAuthorized: true,
      rolePermissions: MANAGER_GRANTS,
    };

    expect(supportsManagerAuthorization("CASE_CONSULTANT")).toBe(false);
    expect(crmScopeFor(forged, "crm.read")).toBe("OWN");
    expect(crmScopeFor(forged, "crm.write")).toBe("OWN");
    expect(crmScopeFor(forged, "crm.pool.assign")).toBeUndefined();
    expect(enterpriseScopeFor(forged, "enterprise.read")).toBe("ALL");
    expect(
      enterpriseScopeFor(forged, "enterprise.sensitive.reveal"),
    ).toBe("OWN");
    expect(enterpriseScopeFor(forged, "enterprise.write")).toBeUndefined();
    expect(enterpriseScopeFor(forged, "enterprise.export")).toBeUndefined();
  });

  it("通用权限判断只读取固定矩阵，不信任伪造的 grants", () => {
    const forged = {
      role: "CASE_CONSULTANT",
      managerAuthorized: true,
      rolePermissions: MANAGER_GRANTS,
    };

    expect(hasCustomPermission(forged, "clients.read")).toBe(true);
    expect(hasCustomPermission(forged, "matters.read")).toBe(true);
    expect(hasCustomPermission(forged, "intakes.create")).toBe(true);
    expect(hasCustomPermission(forged, "documents.write")).toBe(true);
    expect(hasCustomPermission(forged, "finance.read")).toBe(true);
    expect(hasCustomPermission(forged, "matters.write")).toBe(false);
    expect(hasCustomPermission(forged, "documents.download")).toBe(false);
    expect(hasCustomPermission(forged, "finance.write")).toBe(false);
  });

  it("岗位可显示且保留谈案助理名称", () => {
    expect(
      BUILTIN_ROLES.some(
        (role) => role.id === "CASE_CONSULTANT" && role.name === "谈案助理",
      ),
    ).toBe(true);
    expect(roleDisplayName({ role: "CASE_CONSULTANT" })).toBe("谈案助理");
    expect(userRoleLabel.CASE_CONSULTANT).toBe("谈案助理");
  });

  it("固定矩阵外的写入在任何岗位写入包装层 fail-closed", async () => {
    const write = vi.fn(async () => "saved");

    await expect(
      roleMutation(
        {
          id: "case-consultant-1",
          role: "CASE_CONSULTANT",
          managerAuthorized: true,
          rolePermissions: MANAGER_GRANTS,
        },
        "matters.write",
        write,
      ),
    ).rejects.toThrow("当前角色无权执行此操作");
    expect(write).not.toHaveBeenCalled();
  });

  it("固定矩阵内的收案创建仍可执行", async () => {
    const write = vi.fn(async () => "saved");

    await expect(
      roleMutation(
        { id: "case-consultant-1", role: "CASE_CONSULTANT" },
        "intakes.create",
        write,
      ),
    ).resolves.toBe("saved");
    expect(write).toHaveBeenCalledOnce();
  });
});
