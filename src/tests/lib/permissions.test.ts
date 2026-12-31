import { describe, it, expect } from "vitest";
import {
  isManager,
  matterVisibilityFilter,
  intakeVisibilityFilter,
  matterExportFilter,
  matterAssociationFilter,
  activeReadGrant,
  matterReadVisibilityFilter,
  matterSummaryFilter
} from "@/lib/permissions";
import { MANAGER_GRANTS } from "@/lib/roles/catalog";

describe("isManager（方案 A：仅认按人授予的行政职务）", () => {
  it("普通合伙人（无行政职务）不是 manager", () => {
    expect(isManager({ managerAuthorized: false })).toBe(false);
    expect(isManager({})).toBe(false);
    expect(isManager(null)).toBe(false);
  });
  it("具备行政职务（managerAuthorized: true）的人是 manager", () => {
    expect(isManager({ managerAuthorized: true })).toBe(true);
  });
});

describe("matterVisibilityFilter", () => {
  const userId = "user-1";

  it("普通合伙人仅看本人经办案件，不再默认返回空 where", () => {
    const filter = matterVisibilityFilter(userId, "PRINCIPAL_LAWYER");
    expect(filter).toEqual({ OR: [{ ownerId: userId }, { members: { some: { userId } } }] });
  });

  it("具备行政职务者（managerAuthorized）返回空 where", () => {
    expect(matterVisibilityFilter(userId, "LAWYER", undefined, true)).toEqual({});
  });

  it("FINANCE 看全部", () => {
    expect(matterVisibilityFilter(userId, "FINANCE")).toEqual({});
  });

  it("LAWYER 看自己拥有或参与的案件", () => {
    const filter = matterVisibilityFilter(userId, "LAWYER");
    expect(filter).toHaveProperty("OR");
    const or = (filter as { OR: unknown[] }).OR;
    expect(or).toHaveLength(2);
    expect(or[0]).toEqual({ ownerId: userId });
    expect(or[1]).toEqual({ members: { some: { userId } } });
  });

  it("ASSISTANT 只看自己参与的案件", () => {
    const filter = matterVisibilityFilter(userId, "ASSISTANT");
    expect(filter).toEqual({ members: { some: { userId } } });
  });
});

describe("intakeVisibilityFilter", () => {
  const userId = "user-1";

  it("普通合伙人只看本人相关收案；具备行政职务看全部", () => {
    const filter = intakeVisibilityFilter(userId, "PRINCIPAL_LAWYER");
    expect(filter).toHaveProperty("OR");
    expect(intakeVisibilityFilter(userId, "LAWYER", undefined, true)).toEqual({});
  });

  it("LAWYER 看自己创建或参与的", () => {
    const filter = intakeVisibilityFilter(userId, "LAWYER");
    expect(filter).toHaveProperty("OR");
    const or = (filter as { OR: unknown[] }).OR;
    expect(or).toHaveLength(3);
  });
});

describe("matterExportFilter（详情可见 ∩ 财务可见，非合伙人限本人经办）", () => {
  it("非合伙人（即使有行政职务）仍限本人经办，不按团队负责人放宽", () => {
    const filter = matterExportFilter({ id: "u1", role: "INDEPENDENT_LAWYER", managerAuthorized: true });
    // 详情可读并不意味着可导出，经办限制必须是独立且必要的 AND 条件。
    expect(filter.AND).toContainEqual(matterAssociationFilter("u1"));
  });

  it("合伙人导出仍受详情可见与财务可见双重约束", () => {
    const plainPartner = JSON.stringify(matterExportFilter({ id: "u1", role: "PRINCIPAL_LAWYER", managerAuthorized: false }));
    const adminPartner = JSON.stringify(matterExportFilter({ id: "u1", role: "PRINCIPAL_LAWYER", managerAuthorized: true }));
    expect(plainPartner).toContain("registeredBy");
    expect(plainPartner).not.toContain("leaderId");
    expect(adminPartner).toContain("registeredBy");
  });
});

describe("财务与案件正文分离", () => {
  it("财务角色的案件正文查询只允许个人或团队授权", async () => {
    const filter = matterReadVisibilityFilter("finance-1", "FINANCE");
    expect(filter).not.toEqual({});
    expect(JSON.stringify(filter)).toContain("finance-1");
    // 财务列表仍可使用原有财务范围，正文必须使用独立读权限。
    expect(matterVisibilityFilter("finance-1", "FINANCE")).toEqual({});
  });
});

describe("两层可见性", () => {
  it.each(["LAWYER", "INDEPENDENT_LAWYER"])("%s 团队详情限本人负责的有效团队", role => {
    const filter = JSON.stringify(matterReadVisibilityFilter("u", role, MANAGER_GRANTS));
    expect(filter).toContain("ownerId");
    expect(filter).toContain("readGrants");
    expect(filter).toContain("registeredBy");
    expect(filter).toContain('"leaderId":"u"');
    expect(filter).not.toContain("canViewAllMatters");
  });
  it.each(["ASSISTANT", "FINANCE"])("%s 仅本人或有效单案授权", role => {
    const filter = JSON.stringify(matterReadVisibilityFilter("u", role, MANAGER_GRANTS));
    expect(filter).toContain("ownerId");
    expect(filter).toContain("readGrants");
    expect(filter).not.toContain("registeredBy");
    expect(JSON.stringify(matterSummaryFilter("u"))).toContain('"teamAccessRestricted":false');
  });
  it("合伙人按双方当前团队主办或登记实时匹配", () => {
    const filter = JSON.stringify(matterReadVisibilityFilter("u", "PRINCIPAL_LAWYER"));
    expect(filter).toContain("registeredBy");
    expect(filter).toContain('"teamMemberships":{"some":{"active":true,"team":{"active":true,"members":{"some":{"userId":"u","active":true');
    expect(filter).not.toContain("leaderId");
    expect(filter).not.toContain("canViewAllMatters");
  });
  it("授权过期边界和撤销", () => {
    const now = new Date();
    expect(activeReadGrant("u", now)).toMatchObject({ userId: "u", revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });
  });
});
