// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = vi.hoisted(() => {
  const database = {
    user: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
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
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(async () => session),
  requireSystemAdmin: vi.fn(async () => session),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/approvals/service", () => ({
  approvalTransaction: async (work: (tx: typeof db) => Promise<unknown>) =>
    work(db),
  approvalAudit: vi.fn(async () => undefined),
}));
vi.mock("@/server/reminders/offboarding", () => ({
  responsibilityCounts: vi.fn(async () => new Map()),
  recordOffboardingRisk: vi.fn(async () => undefined),
}));

import {
  setUserManagerAuthorized,
  updateUserRole,
} from "@/server/users/actions";

const targetId = "c222222222222222222222222";

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (work) => work(db));
  db.user.update.mockResolvedValue({ id: targetId });
});

describe("用户岗位与管理授权", () => {
  it("允许将已有账号改派为客户顾问", async () => {
    db.user.findUnique.mockResolvedValue({
      active: true,
      systemRole: "SUPER_ADMIN",
    });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "LAWYER",
      active: true,
      roleDefinitionId: null,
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
        sessionVersion: { increment: 1 },
      },
    });
  });

  it("服务端拒绝为客户顾问授予或撤销业务管理权", async () => {
    db.user.findUnique
      .mockResolvedValueOnce({ active: true, systemRole: "SUPER_ADMIN" });
    db.user.findUniqueOrThrow.mockResolvedValue({
      role: "CLIENT_ADVISOR",
      managerAuthorized: false,
    });

    await expect(
      setUserManagerAuthorized({
        id: targetId,
        managerAuthorized: true,
        expectedManagerAuthorized: false,
      }),
    ).rejects.toThrow("客户顾问不可授予业务管理权");
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});
