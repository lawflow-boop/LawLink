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
      id: "case-consultant-1",
      role: "CASE_CONSULTANT",
    },
  });
  mocks.findUser.mockResolvedValue({
    active: true,
    role: "CASE_CONSULTANT",
    systemRole: "NONE",
  });
  mocks.resolveRoleUser.mockResolvedValue({
    role: "CASE_CONSULTANT",
    roleName: "谈案助理",
    enabled: true,
    managerAuthorized: true,
    rolePermissions: [
      { permissionKey: "matters.read", scope: "ALL" },
      { permissionKey: "matters.write", scope: "OWN" },
      { permissionKey: "documents.download", scope: "OWN" },
      { permissionKey: "finance.write", scope: "OWN" },
      { permissionKey: "crm.pool.assign", scope: "ALL" },
    ],
  });
});

describe("CASE_CONSULTANT 会话权限", () => {
  it.each([
    "crm.read",
    "crm.write",
    "clients.read",
    "matters.read",
    "intakes.create",
    "documents.read",
    "documents.write",
    "finance.read",
    "enterprise.read",
    "enterprise.sensitive.reveal",
  ] as const)("按固定矩阵允许 %s", async (permission) => {
    await expect(requireSession(permission)).resolves.toMatchObject({
      user: { role: "CASE_CONSULTANT" },
    });
  });

  it.each([
    "approval",
    "matters.write",
    "clients.write",
    "documents.download",
    "finance.write",
    "reports.read",
    "archive.read",
    "crm.pool.assign",
    "enterprise.write",
  ] as const)("固定矩阵外拒绝 %s，即便会话携带伪造 grants", async (permission) => {
    await expect(requireSession(permission)).rejects.toThrow(
      "当前角色无权访问此功能",
    );
  });

  it("无权限键调用 fail-closed", async () => {
    await expect(requireSession()).rejects.toThrow(
      "当前角色无权访问此功能",
    );
  });

  it("personal 仍允许访问", async () => {
    await expect(requireSession("personal")).resolves.toMatchObject({
      user: {
        id: "case-consultant-1",
        role: "CASE_CONSULTANT",
      },
    });
  });
});
