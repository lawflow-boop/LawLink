// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ActionError } from "@/lib/action-error";
import {
  assertAssignableOwner,
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import type { RoleGrant } from "@/lib/roles/catalog";

const OWN_READ: RoleGrant = {
  permissionKey: "crm.read",
  scope: "OWN",
};
const ALL_READ: RoleGrant = {
  permissionKey: "crm.read",
  scope: "ALL",
};
const ALL_WRITE: RoleGrant = {
  permissionKey: "crm.write",
  scope: "ALL",
};

describe("SalesLead 可见性", () => {
  it("客户顾问看到本人或公海客户", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CLIENT_ADVISOR"),
    ).toEqual({
      OR: [
        { ownerId: "u1" },
        { poolStatus: "POOL", closedAt: null },
      ],
    });
  });

  it("合伙人看到全部", () => {
    expect(
      salesLeadVisibilityFilter("u1", "PRINCIPAL_LAWYER"),
    ).toEqual({});
  });

  it("无关自定义角色看不到任何销售机会", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CUSTOM"),
    ).toEqual({ id: { in: [] } });
  });

  it("客户顾问不因业务管理权扩大可见范围", () => {
    expect(
      salesLeadVisibilityFilter(
        "u1",
        "CLIENT_ADVISOR",
        [ALL_READ],
        true,
      ),
    ).toEqual({
      OR: [
        { ownerId: "u1" },
        { poolStatus: "POOL", closedAt: null },
      ],
    });
  });

  it("自定义角色不因业务管理权获得隐式可见范围", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CUSTOM", undefined, true),
    ).toEqual({ id: { in: [] } });
  });

  it("自定义角色按显式 OWN 授权查看本人或公海客户", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CUSTOM", [OWN_READ]),
    ).toEqual({
      OR: [
        { ownerId: "u1" },
        { poolStatus: "POOL", closedAt: null },
      ],
    });
  });

  it("自定义角色按显式 ALL 授权查看全部", () => {
    expect(
      salesLeadVisibilityFilter("u1", "CUSTOM", [ALL_READ]),
    ).toEqual({});
  });

  it("普通律师获得业务管理权后可查看全部", () => {
    expect(
      salesLeadVisibilityFilter("u1", "LAWYER", undefined, true),
    ).toEqual({});
  });
});

describe("SalesLead 写入判定", () => {
  it("客户顾问可写本人负责或本人创建的销售机会", () => {
    const advisor = {
      id: "u1",
      role: "CLIENT_ADVISOR",
    };

    expect(
      canWriteSalesLead(advisor, {
        ownerId: "u1",
        createdById: "u2",
      }),
    ).toBe(true);
    expect(
      canWriteSalesLead(advisor, {
        ownerId: "u2",
        createdById: "u1",
      }),
    ).toBe(true);
  });

  it("客户顾问不可写无关销售机会", () => {
    expect(
      canWriteSalesLead(
        {
          id: "u1",
          role: "CLIENT_ADVISOR",
        },
        {
          ownerId: "u2",
          createdById: "u3",
        },
      ),
    ).toBe(false);
  });

  it("客户顾问不接受伪造的 ALL 写入授权", () => {
    expect(
      canWriteSalesLead(
        {
          id: "u1",
          role: "CLIENT_ADVISOR",
          rolePermissions: [ALL_WRITE],
        },
        {
          ownerId: "u2",
          createdById: "u3",
        },
      ),
    ).toBe(false);
  });

  it("显式 ALL 写入范围可写任意销售机会", () => {
    expect(
      canWriteSalesLead(
        {
          id: "u1",
          role: "CUSTOM",
          rolePermissions: [ALL_WRITE],
        },
        {
          ownerId: "u2",
          createdById: "u3",
        },
      ),
    ).toBe(true);
  });

  it("无 CRM 写入范围时不可写", () => {
    expect(
      canWriteSalesLead(
        {
          id: "u1",
          role: "LAWYER",
        },
        {
          ownerId: "u1",
          createdById: "u1",
        },
      ),
    ).toBe(false);
  });
});

describe("可指派销售负责人", () => {
  it("接受启用且具有固定 CRM 写入权限的角色", () => {
    expect(() => assertAssignableOwner({
      active: true,
      role: "CLIENT_ADVISOR",
    })).not.toThrow();
  });

  it("拒绝停用账号", () => {
    expect(() => assertAssignableOwner({
      active: false,
      role: "CLIENT_ADVISOR",
    })).toThrow(ActionError);
    expect(() => assertAssignableOwner({
      active: false,
      role: "CLIENT_ADVISOR",
    })).toThrow("销售账号已停用");
  });

  it("拒绝无固定 CRM 写入权限的角色", () => {
    expect(() => assertAssignableOwner({
      active: true,
      role: "LAWYER",
    })).toThrow(ActionError);
    expect(() => assertAssignableOwner({
      active: true,
      role: "LAWYER",
    })).toThrow("目标账号无客户经营权限");
  });
});
