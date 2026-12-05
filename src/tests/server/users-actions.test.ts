// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session, approvalAudit, hash } = vi.hoisted(() => {
  const database = {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    roleDefinition: { findUnique: vi.fn() },
    rolePermission: { count: vi.fn() },
    auditLog: { create: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  return {
    db: database,
    session: {
      user: {
        id: "c111111111111111111111111",
        role: "LAWYER",
        systemRole: "SUPER_ADMIN",
      },
    },
    approvalAudit: vi.fn(),
    hash: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(async () => session),
  requireSystemAdmin: vi.fn(async () => session),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("bcryptjs", () => ({ default: { hash } }));
vi.mock("@/lib/approvals/service", () => ({
  approvalTransaction: async (work: (tx: typeof db) => Promise<unknown>) =>
    work(db),
  approvalAudit,
}));
vi.mock("@/server/reminders/offboarding", () => ({
  responsibilityCounts: vi.fn(async () => new Map()),
  recordOffboardingRisk: vi.fn(async () => undefined),
}));

import {
  createUser,
  setUserManagerAuthorized,
  updateUserRole,
} from "@/server/users/actions";

const targetId = "c222222222222222222222222";

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (work) => work(db));
  db.user.update.mockResolvedValue({ id: targetId });
  db.user.create.mockResolvedValue({ id: targetId });
  hash.mockResolvedValue("test-password-hash");
  db.roleDefinition.findUnique.mockResolvedValue({ active: true });
  db.rolePermission.count.mockResolvedValue(1);
});

describe("用户岗位与管理授权", () => {
  it("createUser 接受谈案助理岗位", async () => {
    db.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ active: true, systemRole: "SUPER_ADMIN" });
    db.user.findFirst.mockResolvedValue(null);
    const form = new FormData();
    form.set("name", "新谈案助理");
    form.set("email", "new-consultant@example.invalid");
    form.set("password", "test-only-password");
    form.set("role", "CASE_CONSULTANT");
    form.set("phone", "");
    form.set("identityDocumentType", "PASSPORT");
    form.set("identityDocumentName", "");
    form.set("identityDocumentNumber", "E87654321");

    await expect(createUser(form)).resolves.toEqual({
      ok: true,
      id: targetId,
    });
    expect(db.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        role: "CASE_CONSULTANT",
        roleDefinitionId: null,
      }),
      select: { id: true },
    });
  });

  it("createUser 接受客户顾问岗位", async () => {
    db.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ active: true, systemRole: "SUPER_ADMIN" });
    db.user.findFirst.mockResolvedValue(null);
    const form = new FormData();
    form.set("name", "新客户顾问");
    form.set("email", "new-advisor@example.invalid");
    form.set("password", "test-only-password");
    form.set("role", "CLIENT_ADVISOR");
    form.set("phone", "");
    form.set("identityDocumentType", "PASSPORT");
    form.set("identityDocumentName", "");
    form.set("identityDocumentNumber", "E12345678");

    await expect(createUser(form)).resolves.toEqual({
      ok: true,
      id: targetId,
    });
    expect(db.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        role: "CLIENT_ADVISOR",
        roleDefinitionId: null,
      }),
      select: { id: true },
    });
    expect(approvalAudit).toHaveBeenCalledWith(
      db,
      session.user.id,
      "USER_CREATE",
      targetId,
      expect.objectContaining({ role: "CLIENT_ADVISOR" }),
    );
  });

  it("切换为客户顾问时原子清理业务管理权并记录审计前后值", async () => {
    db.user.findUnique.mockResolvedValue({
      active: true,
      systemRole: "SUPER_ADMIN",
    });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "LAWYER",
      active: true,
      roleDefinitionId: null,
      managerAuthorized: true,
    });

    await updateUserRole({
      id: targetId,
      role: "CLIENT_ADVISOR",
      expectedRole: "LAWYER",
      expectedRoleDefinitionId: null,
    });

    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: targetId },
      data: {
        role: "CLIENT_ADVISOR",
        roleDefinitionId: null,
        managerAuthorized: false,
        sessionVersion: { increment: 1 },
      },
    });
    expect(approvalAudit).toHaveBeenCalledWith(
      db,
      session.user.id,
      "USER_ROLE_UPDATE",
      targetId,
      {
        before: "LAWYER",
        beforeRoleDefinitionId: null,
        after: "CLIENT_ADVISOR",
        afterRoleDefinitionId: null,
        beforeManagerAuthorized: true,
        afterManagerAuthorized: false,
      },
    );
  });

  it("切换为自定义角色时原子清理业务管理权并记录审计前后值", async () => {
    const roleDefinitionId = "cmrolescustom00000000000001";
    db.user.findUnique.mockResolvedValue({
      active: true,
      systemRole: "SUPER_ADMIN",
    });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "LAWYER",
      active: true,
      roleDefinitionId: null,
      managerAuthorized: true,
    });

    await updateUserRole({
      id: targetId,
      role: "CUSTOM",
      roleDefinitionId,
      expectedRole: "LAWYER",
      expectedRoleDefinitionId: null,
    });

    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: targetId },
      data: {
        role: "CUSTOM",
        roleDefinitionId,
        managerAuthorized: false,
        sessionVersion: { increment: 1 },
      },
    });
    expect(approvalAudit).toHaveBeenCalledWith(
      db,
      session.user.id,
      "USER_ROLE_UPDATE",
      targetId,
      {
        before: "LAWYER",
        beforeRoleDefinitionId: null,
        after: "CUSTOM",
        afterRoleDefinitionId: roleDefinitionId,
        beforeManagerAuthorized: true,
        afterManagerAuthorized: false,
      },
    );
  });

  it("客户顾问退出到普通岗位时清理历史遗留业务管理权", async () => {
    db.user.findUnique.mockResolvedValue({
      active: true,
      systemRole: "SUPER_ADMIN",
    });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "CLIENT_ADVISOR",
      active: true,
      roleDefinitionId: null,
      managerAuthorized: true,
    });

    await updateUserRole({
      id: targetId,
      role: "LAWYER",
      expectedRole: "CLIENT_ADVISOR",
      expectedRoleDefinitionId: null,
    });

    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: targetId },
      data: {
        role: "LAWYER",
        roleDefinitionId: null,
        managerAuthorized: false,
        sessionVersion: { increment: 1 },
      },
    });
    expect(approvalAudit).toHaveBeenCalledWith(
      db,
      session.user.id,
      "USER_ROLE_UPDATE",
      targetId,
      {
        before: "CLIENT_ADVISOR",
        beforeRoleDefinitionId: null,
        after: "LAWYER",
        afterRoleDefinitionId: null,
        beforeManagerAuthorized: true,
        afterManagerAuthorized: false,
      },
    );
  });

  it("自定义角色退出到普通岗位时清理历史遗留业务管理权", async () => {
    const roleDefinitionId = "cmrolescustom00000000000002";
    db.user.findUnique.mockResolvedValue({
      active: true,
      systemRole: "SUPER_ADMIN",
    });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "CUSTOM",
      active: true,
      roleDefinitionId,
      managerAuthorized: true,
    });

    await updateUserRole({
      id: targetId,
      role: "FINANCE",
      expectedRole: "CUSTOM",
      expectedRoleDefinitionId: roleDefinitionId,
    });

    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: targetId },
      data: {
        role: "FINANCE",
        roleDefinitionId: null,
        managerAuthorized: false,
        sessionVersion: { increment: 1 },
      },
    });
    expect(approvalAudit).toHaveBeenCalledWith(
      db,
      session.user.id,
      "USER_ROLE_UPDATE",
      targetId,
      {
        before: "CUSTOM",
        beforeRoleDefinitionId: roleDefinitionId,
        after: "FINANCE",
        afterRoleDefinitionId: null,
        beforeManagerAuthorized: true,
        afterManagerAuthorized: false,
      },
    );
  });

  it("普通内置岗位之间切换时不改变业务管理权字段", async () => {
    db.user.findUnique.mockResolvedValue({
      active: true,
      systemRole: "SUPER_ADMIN",
    });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "LAWYER",
      active: true,
      roleDefinitionId: null,
      managerAuthorized: true,
    });

    await updateUserRole({
      id: targetId,
      role: "ASSISTANT",
      expectedRole: "LAWYER",
      expectedRoleDefinitionId: null,
    });

    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: targetId },
      data: {
        role: "ASSISTANT",
        roleDefinitionId: null,
        sessionVersion: { increment: 1 },
      },
    });
  });

  it.each(["CLIENT_ADVISOR", "CASE_CONSULTANT", "CUSTOM"] as const)(
    "%s 岗位拒绝授予业务管理权",
    async (role) => {
      db.user.findUnique.mockResolvedValue({
        active: true,
        systemRole: "SUPER_ADMIN",
      });
      db.user.findUniqueOrThrow.mockResolvedValue({
        role,
        managerAuthorized: false,
      });

      await expect(
        setUserManagerAuthorized({
          id: targetId,
          managerAuthorized: true,
          expectedManagerAuthorized: false,
        }),
      ).rejects.toThrow("该岗位不支持业务管理权");
      expect(db.user.update).not.toHaveBeenCalled();
      expect(approvalAudit).not.toHaveBeenCalled();
    },
  );

  it.each(["CLIENT_ADVISOR", "CASE_CONSULTANT", "CUSTOM"] as const)(
    "%s 岗位允许撤销历史遗留业务管理权",
    async (role) => {
      db.user.findUnique.mockResolvedValue({
        active: true,
        systemRole: "SUPER_ADMIN",
      });
      db.user.findUniqueOrThrow.mockResolvedValue({
        role,
        managerAuthorized: true,
      });

      await setUserManagerAuthorized({
        id: targetId,
        managerAuthorized: false,
        expectedManagerAuthorized: true,
      });

      expect(db.user.update).toHaveBeenCalledWith({
        where: { id: targetId },
        data: { managerAuthorized: false },
      });
      expect(approvalAudit).toHaveBeenCalledWith(
        db,
        session.user.id,
        "USER_MANAGER_AUTHORIZATION_UPDATE",
        targetId,
        { before: true, after: false },
      );
    },
  );
});
