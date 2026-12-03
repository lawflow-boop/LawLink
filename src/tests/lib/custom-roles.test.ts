import { describe, expect, it } from "vitest";
import {
  ADMINISTRATIVE_GRANTS,
  ADMINISTRATIVE_ROLE_ID,
  BUILTIN_ROLES,
  CLIENT_ADVISOR_ENTERPRISE_GRANTS,
  CLIENT_ADVISOR_GRANTS,
  MANAGER_GRANTS,
  PRINCIPAL_CRM_GRANTS,
  PRINCIPAL_ENTERPRISE_GRANTS,
  copyBuiltinGrants,
  customOrLegacy,
  hasCustomPermission,
  roleDisplayName,
  scopeFor,
  validGrants,
  type RoleGrant,
} from "@/lib/roles/catalog";
import { clientVisibilityFilter, customMatterFilter, intakeReadVisibilityFilter, isManager, matterFinanceVisibilityFilter, matterReadVisibilityFilter, matterVisibilityFilter } from "@/lib/permissions";
import { roleDefinitionSchema, normalizeRoleName } from "@/server/roles/schema";
import { reportAccess } from "@/lib/roles/report-scope";
import { canEnterAdminWorkspace } from "@/lib/auth/system-role";
const admin = { role: "CUSTOM", roleName: "行政", rolePermissions: ADMINISTRATIVE_GRANTS };
const input = { name: "档案专员", description: "", active: true, permissions: ADMINISTRATIVE_GRANTS };
const lawyerBusinessGrants: RoleGrant[] = [
  { permissionKey: "matters.read", scope: "OWN" },
  { permissionKey: "intakes.create", scope: "OWN" },
  { permissionKey: "matters.write", scope: "OWN" },
  { permissionKey: "clients.read", scope: "OWN" },
  { permissionKey: "clients.write", scope: "OWN" },
  { permissionKey: "documents.read", scope: "OWN" },
  { permissionKey: "documents.write", scope: "OWN" },
  { permissionKey: "documents.download", scope: "OWN" },
  { permissionKey: "schedule.read", scope: "OWN" },
  { permissionKey: "schedule.write", scope: "OWN" },
  { permissionKey: "archive.read", scope: "OWN" },
  { permissionKey: "archive.submit", scope: "OWN" },
  { permissionKey: "seals.request", scope: "OWN" },
];
const principalBusinessGrants: RoleGrant[] = lawyerBusinessGrants.map((grant) =>
  grant.permissionKey === "matters.read"
    ? { ...grant, scope: "ALL" }
    : { ...grant },
);
const financeGrants: RoleGrant[] = [
  { permissionKey: "finance.read", scope: "ALL" },
  { permissionKey: "finance.write", scope: "ALL" },
  { permissionKey: "finance.confirm", scope: "ALL" },
  { permissionKey: "finance.correct", scope: "ALL" },
  { permissionKey: "finance.settle", scope: "ALL" },
  { permissionKey: "invoices.process", scope: "ALL" },
];
describe("自定义角色的默认拒绝与权限范围", () => {
  it("行政不能读取案件、客户或财务，即使已加入案件也不落入助理分支", () => {
    expect(matterReadVisibilityFilter("u", "CUSTOM", ADMINISTRATIVE_GRANTS)).toEqual({ id: { in: [] } });
    expect(matterVisibilityFilter("u", "CUSTOM")).toEqual({ id: { in: [] } });
    expect(clientVisibilityFilter("u", "CUSTOM", ADMINISTRATIVE_GRANTS)).toEqual({ id: { in: [] } });
    expect(matterFinanceVisibilityFilter("u", "CUSTOM", ADMINISTRATIVE_GRANTS)).toEqual({ id: { in: [] } });
  });
  it("行政开放日常事务，不隐式开放财务、下载、审批或系统权限", () => {
    expect(hasCustomPermission(admin, "announcements.manage")).toBe(true);
    expect(hasCustomPermission(admin, "firm-files.manage")).toBe(true);
    expect(hasCustomPermission(admin, "finance.write")).toBe(false);
    expect(hasCustomPermission(admin, "documents.download")).toBe(false);
    expect(hasCustomPermission(admin, "invoices.process")).toBe(false);
  });
  it("自定义角色没有有效权限快照时拒绝功能访问", () => expect(hasCustomPermission({ role: "CUSTOM" }, "matters.read")).toBe(false));
  it("客户顾问不继承 legacy 或业务管理权限", () => {
    const advisor = {
      role: "CLIENT_ADVISOR",
      managerAuthorized: true,
      rolePermissions: MANAGER_GRANTS,
    };

    for (const key of [
      "clients.read",
      "matters.read",
      "documents.read",
      "documents.download",
      "finance.read",
    ] as const) {
      expect(hasCustomPermission(advisor, key)).toBe(false);
    }
    expect(customOrLegacy(advisor, "reports.read", true)).toBe(false);
    expect(isManager(advisor)).toBe(false);
    expect(canEnterAdminWorkspace(advisor)).toBe(false);
    expect(
      canEnterAdminWorkspace({ role: "CUSTOM", managerAuthorized: true }),
    ).toBe(false);
    expect(matterVisibilityFilter("advisor", advisor.role, advisor.rolePermissions))
      .toEqual({ id: { in: [] } });
    expect(matterReadVisibilityFilter("advisor", advisor.role, advisor.rolePermissions))
      .toEqual({ id: { in: [] } });
    expect(intakeReadVisibilityFilter("advisor", advisor.role, advisor.rolePermissions))
      .toEqual({ id: { in: [] } });
    expect(clientVisibilityFilter("advisor", advisor.role, advisor.rolePermissions))
      .toEqual({ id: { in: [] } });
    expect(matterFinanceVisibilityFilter("advisor", advisor.role, advisor.rolePermissions))
      .toEqual({ id: { in: [] } });
    expect(reportAccess({ id: "advisor", ...advisor })).toEqual({
      matters: { id: { in: [] } },
      finance: { id: { in: [] } },
    });
  });
  it("全所财务授权不会变为全所案件正文授权", () => {
    const grants = [{ permissionKey: "finance.read" as const, scope: "ALL" as const }];
    expect(matterFinanceVisibilityFilter("u", "CUSTOM", grants)).toEqual({});
    expect(matterReadVisibilityFilter("u", "CUSTOM", grants)).toEqual({ id: { in: [] } });
  });
  it("全所案件查看不会变为下载或写入权限", () => {
    const user = { role: "CUSTOM", rolePermissions: [{ permissionKey: "matters.read" as const, scope: "ALL" as const }] };
    expect(matterReadVisibilityFilter("u", user.role, user.rolePermissions)).toEqual({});
    expect(hasCustomPermission(user, "matters.write")).toBe(false);
    expect(hasCustomPermission(user, "documents.download")).toBe(false);
  });
  it("团队只读与个人业务范围分开", () => {
    const grants = [{ permissionKey: "matters.read" as const, scope: "TEAM" as const }];
    expect(JSON.stringify(matterReadVisibilityFilter("u", "CUSTOM", grants))).toContain("teamMemberships");
    expect(JSON.stringify(customMatterFilter("u", grants, "matters.read", false))).not.toContain("teamMemberships");
  });
  it("搜索附加 OR 不会覆盖自定义角色的本人范围", () => {
    const grants = [{ permissionKey: "matters.read" as const, scope: "OWN" as const }];
    for (const scope of [matterReadVisibilityFilter("u", "CUSTOM", grants), intakeReadVisibilityFilter("u", "CUSTOM", grants)]) {
      const where = { ...scope, OR: [{ title: { contains: "任何" } }] };
      expect(where).toHaveProperty("AND");
      expect(JSON.stringify(where.AND)).toContain("u");
    }
  });
  it("报表独立授权不越过案件和财务范围", () => {
    const filter = reportAccess({ id: "u", role: "CUSTOM", rolePermissions: [{ permissionKey: "reports.read", scope: "ALL" }] });
    expect(JSON.stringify(filter.matters)).toContain('"in":[]');
    expect(JSON.stringify(filter.finance)).toContain('"in":[]');
  });
  it("报表查看不能代替报表导出", () => {
    const filter = reportAccess({ id: "u", role: "CUSTOM", rolePermissions: [{ permissionKey: "reports.read", scope: "ALL" }, { permissionKey: "matters.read", scope: "ALL" }] }, true);
    expect(JSON.stringify(filter.matters)).toContain('"in":[]');
  });
});
describe("角色配置输入与显示", () => {
  it("客户顾问进入可分配内置岗位并保留显示标签", () => {
    expect(roleDisplayName({ role: "CLIENT_ADVISOR" })).toBe("客户顾问");
    expect(
      (BUILTIN_ROLES as ReadonlyArray<{ id: string }>)
        .some((role) => role.id === "CLIENT_ADVISOR"),
    )
      .toBe(true);
  });
  it("行政保留为内置角色名，其他岗位可自定义", () => { expect(roleDefinitionSchema.safeParse({ ...input, name: "行政" }).success).toBe(false); expect(roleDefinitionSchema.safeParse(input).success).toBe(true); });
  it.each(BUILTIN_ROLES.map(r => r.name))("拒绝冒用内置角色 %s", name => expect(roleDefinitionSchema.safeParse({ ...input, name }).success).toBe(false));
  it("统一全角及首尾空白，供名称唯一性校验", () => expect(normalizeRoleName("  ＡＢＣ  ")).toBe("abc"));
  it("拒绝空名称和超长说明", () => {
    expect(roleDefinitionSchema.safeParse({ ...input, name: "  " }).success).toBe(false);
    expect(roleDefinitionSchema.safeParse({ ...input, description: "长".repeat(301) }).success).toBe(false);
  });
  it("拒绝手工注入管理员权限键", () => expect(roleDefinitionSchema.safeParse({ ...input, permissions: [{ permissionKey: "users.manage", scope: "ALL" }] }).success).toBe(false));
  it("拒绝以全所范围扩大仅限本人办理的权限", () => expect(roleDefinitionSchema.safeParse({ ...input, permissions: [{ permissionKey: "matters.write", scope: "ALL" }] }).success).toBe(false));
  it("拒绝重复权限条目", () => expect(roleDefinitionSchema.safeParse({ ...input, permissions: [ADMINISTRATIVE_GRANTS[0], ADMINISTRATIVE_GRANTS[0]] }).success).toBe(false));
  it("已有角色修改必须携带版本", () => expect(roleDefinitionSchema.safeParse({ ...input, id: "cmrolesadministrative00001" }).success).toBe(false));
  it("未知或不适用的存储值不形成有效授权", () => {
    expect(validGrants([{ permissionKey: "users.manage", scope: "ALL" }, { permissionKey: "matters.write", scope: "ALL" }])).toEqual([]);
    expect(scopeFor({ role: "CUSTOM", rolePermissions: [{ permissionKey: "matters.write", scope: "ALL" }] }, "matters.write")).toBeUndefined();
  });
  it("内置业务角色副本只含白名单权限", () => {
    for (const builtin of BUILTIN_ROLES) expect(roleDefinitionSchema.safeParse({ ...input, permissions: copyBuiltinGrants(builtin.id) }).success).toBe(true);
  });
  it("复制合伙人模板覆盖业务、企业与 CRM 固定授权且保持顺序", () => {
    const grants = copyBuiltinGrants("PRINCIPAL_LAWYER");
    expect(grants).toEqual([
      ...principalBusinessGrants,
      ...PRINCIPAL_ENTERPRISE_GRANTS,
      ...PRINCIPAL_CRM_GRANTS,
    ]);
    expect(new Set(grants.map((grant) => grant.permissionKey)).size).toBe(
      grants.length,
    );
  });
  it("复制客户顾问模板合并 CRM 与企业固定授权", () => {
    const grants = copyBuiltinGrants("CLIENT_ADVISOR");
    expect(grants).toEqual([
      ...CLIENT_ADVISOR_GRANTS,
      ...CLIENT_ADVISOR_ENTERPRISE_GRANTS,
    ]);
    expect(new Set(grants.map((grant) => grant.permissionKey)).size).toBe(
      grants.length,
    );
  });
  it("其他内置岗位复制模板保持既有固定授权", () => {
    for (const role of ["INDEPENDENT_LAWYER", "LAWYER", "ASSISTANT"]) {
      expect(copyBuiltinGrants(role)).toEqual(lawyerBusinessGrants);
    }
    expect(copyBuiltinGrants("FINANCE")).toEqual(financeGrants);
    expect(copyBuiltinGrants(ADMINISTRATIVE_ROLE_ID)).toEqual(
      ADMINISTRATIVE_GRANTS,
    );
  });
  it("显示真实自定义名称", () => expect(roleDisplayName(admin)).toBe("行政"));
});

it("内置角色使用当前显示名称，但不改变内部角色", () => { const user = { role: "LAWYER", roleName: "执业律师" }; expect(roleDisplayName(user)).toBe("执业律师"); expect(user.role).toBe("LAWYER"); });
