// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: mocks.requireSession,
}));

import { ActionError } from "@/lib/action-error";
import { requireCrmSession } from "@/lib/crm/session";
import type { RoleGrant } from "@/lib/roles/catalog";

function sessionUser(input: {
  role: string;
  rolePermissions?: RoleGrant[];
  managerAuthorized?: boolean;
}) {
  mocks.requireSession.mockResolvedValue({
    user: {
      id: "u1",
      ...input,
    },
  });
}

describe("CRM 会话权限门禁", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("客户顾问可按 OWN 范围读取客户经营数据", async () => {
    const session = {
      user: {
        id: "u1",
        role: "CLIENT_ADVISOR",
      },
    };
    mocks.requireSession.mockResolvedValue(session);

    await expect(requireCrmSession("crm.read")).resolves.toEqual({
      session,
      scope: "OWN",
    });
    expect(mocks.requireSession).toHaveBeenCalledWith("personal");
  });

  it("客户顾问可按 OWN 范围写入客户经营数据", async () => {
    sessionUser({ role: "CLIENT_ADVISOR" });

    await expect(requireCrmSession("crm.write")).resolves.toMatchObject({
      scope: "OWN",
    });
  });

  it("客户顾问不能分配公海", async () => {
    sessionUser({ role: "CLIENT_ADVISOR" });

    await expect(
      requireCrmSession("crm.pool.assign"),
    ).rejects.toBeInstanceOf(ActionError);
    await expect(
      requireCrmSession("crm.pool.assign"),
    ).rejects.toThrow("当前岗位无权执行客户经营操作");
  });

  it("客户顾问不能管理公海规则", async () => {
    sessionUser({ role: "CLIENT_ADVISOR" });

    await expect(
      requireCrmSession("crm.rules.manage"),
    ).rejects.toBeInstanceOf(ActionError);
  });

  it("合伙人可按 ALL 范围管理公海规则", async () => {
    sessionUser({ role: "PRINCIPAL_LAWYER" });

    await expect(
      requireCrmSession("crm.rules.manage"),
    ).resolves.toMatchObject({
      scope: "ALL",
    });
  });

  it("无 CRM 权限的普通律师被拒绝", async () => {
    sessionUser({ role: "LAWYER" });

    await expect(
      requireCrmSession("crm.read"),
    ).rejects.toBeInstanceOf(ActionError);
  });
});
