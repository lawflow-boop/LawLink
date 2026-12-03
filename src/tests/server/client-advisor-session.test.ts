// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  getServerSession: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  resolveRoleUser: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: mocks.getServerSession,
}));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));
vi.mock("@/lib/auth/options", () => ({
  authOptions: {},
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: mocks.findUser,
    },
  },
}));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: mocks.resolveRoleUser,
}));

import { requireSession } from "@/lib/auth/session";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: {
      id: "advisor-1",
      role: "CLIENT_ADVISOR",
    },
  });
  mocks.findUser.mockResolvedValue({
    active: true,
    role: "CLIENT_ADVISOR",
    systemRole: "NONE",
  });
  mocks.resolveRoleUser.mockResolvedValue({
    role: "CLIENT_ADVISOR",
    roleName: "客户顾问",
    enabled: true,
    managerAuthorized: true,
    rolePermissions: [
      { permissionKey: "clients.read", scope: "ALL" },
      { permissionKey: "matters.read", scope: "ALL" },
      { permissionKey: "documents.read", scope: "OWN" },
      { permissionKey: "documents.download", scope: "OWN" },
      { permissionKey: "finance.read", scope: "ALL" },
    ],
  });
});

describe("CLIENT_ADVISOR 会话权限", () => {
  it.each([
    "clients.read",
    "clients.write",
    "matters.read",
    "matters.write",
    "documents.read",
    "documents.write",
    "documents.download",
    "finance.read",
    "finance.write",
    "approval",
  ] as const)("不因 legacy、管理权或显式 grants 访问 %s", async (permission) => {
    await expect(requireSession(permission)).rejects.toThrow(
      "当前角色无权访问此功能",
    );
  });

  it("无权限键调用同样 fail-closed", async () => {
    await expect(requireSession()).rejects.toThrow(
      "当前角色无权访问此功能",
    );
  });

  it("personal 仍允许访问", async () => {
    await expect(requireSession("personal")).resolves.toMatchObject({
      user: {
        id: "advisor-1",
        role: "CLIENT_ADVISOR",
        managerAuthorized: true,
      },
    });
  });

  it("CUSTOM 继续按显式 grants 检查", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "custom-1", role: "CUSTOM" },
    });
    mocks.findUser.mockResolvedValue({
      active: true,
      role: "CUSTOM",
      systemRole: "NONE",
    });
    mocks.resolveRoleUser.mockResolvedValue({
      role: "CUSTOM",
      roleName: "行政",
      enabled: true,
      rolePermissions: [
        { permissionKey: "announcements.manage", scope: "ALL" },
      ],
    });

    await expect(requireSession("clients.read")).rejects.toThrow(
      "当前角色无权访问此功能",
    );
    await expect(
      requireSession("announcements.manage"),
    ).resolves.toMatchObject({ user: { id: "custom-1" } });
  });
});
