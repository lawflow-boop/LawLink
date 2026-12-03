// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import {
  crmScopeFor,
  hasCustomPermission,
} from "@/lib/roles/catalog";
import { assertCanCreateIntakeFromSalesLead } from "@/server/crm/conversion";

describe("CRM 权限矩阵", () => {
  it("客户顾问只维护本人销售机会且必须领取公海", () => {
    const advisor = { role: "CLIENT_ADVISOR" };
    expect(crmScopeFor(advisor, "crm.read")).toBe("OWN");
    expect(crmScopeFor(advisor, "crm.write")).toBe("OWN");
    expect(crmScopeFor(advisor, "crm.pool.assign")).toBeUndefined();
    expect(
      canWriteSalesLead(
        { id: "advisor-a", ...advisor },
        { ownerId: "advisor-a" },
      ),
    ).toBe(true);
    expect(
      canWriteSalesLead(
        { id: "advisor-a", ...advisor },
        { ownerId: "advisor-b" },
      ),
    ).toBe(false);
    expect(
      salesLeadVisibilityFilter("advisor-a", "CLIENT_ADVISOR"),
    ).toEqual({
      OR: [
        { ownerId: "advisor-a" },
        { poolStatus: "POOL", closedAt: null },
      ],
    });
  });

  it("客户顾问不能借 CRM 读取权限进入案件、财务或审批", () => {
    const advisor = { role: "CLIENT_ADVISOR" };
    expect(hasCustomPermission(advisor, "matters.read")).toBe(false);
    expect(hasCustomPermission(advisor, "documents.download")).toBe(false);
    expect(hasCustomPermission(advisor, "finance.read")).toBe(false);
  });

  it("律师可承接已移交销售机会，但不能操作其他顾问线索", () => {
    expect(() =>
      assertCanCreateIntakeFromSalesLead({ role: "LAWYER" }),
    ).not.toThrow();
    expect(
      canWriteSalesLead(
        { id: "lawyer-a", role: "LAWYER" },
        { ownerId: "advisor-a" },
      ),
    ).toBe(false);
  });

  it("合伙人拥有公海分配和规则权限，但不因此绕过收案审批", () => {
    const principal = { role: "PRINCIPAL_LAWYER" };
    expect(crmScopeFor(principal, "crm.read")).toBe("ALL");
    expect(crmScopeFor(principal, "crm.pool.assign")).toBe("ALL");
    expect(crmScopeFor(principal, "crm.rules.manage")).toBe("ALL");
    expect(
      hasCustomPermission(
        { role: "CUSTOM", rolePermissions: [] },
        "matters.write",
      ),
    ).toBe(false);
  });

  it("自定义角色只读 CRM 权限不会扩展到案件", () => {
    const reader = {
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.read" as const, scope: "ALL" as const },
      ],
    };
    expect(crmScopeFor(reader, "crm.read")).toBe("ALL");
    expect(crmScopeFor(reader, "crm.write")).toBeUndefined();
    expect(hasCustomPermission(reader, "matters.write")).toBe(false);
  });

  it("财务岗位默认没有 CRM 数据权限", () => {
    expect(crmScopeFor({ role: "FINANCE" }, "crm.read")).toBeUndefined();
    expect(
      salesLeadVisibilityFilter("finance-a", "FINANCE"),
    ).toEqual({ id: { in: [] } });
  });
});
