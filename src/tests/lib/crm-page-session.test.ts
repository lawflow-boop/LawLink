// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  forbidden: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  forbidden: mocks.forbidden,
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: mocks.requireSession,
}));

import { requireCrmPageSession } from "@/lib/crm/page-session";

class ForbiddenSignal extends Error {
  constructor() {
    super("FORBIDDEN");
  }
}

function setSession(user: {
  id: string;
  role: string;
  rolePermissions?: { permissionKey: string; scope: string }[];
}) {
  mocks.requireSession.mockResolvedValue({
    user: {
      managerAuthorized: false,
      rolePermissions: [],
      ...user,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.forbidden.mockImplementation(() => {
    throw new ForbiddenSignal();
  });
});

describe("CRM 页面权限门禁", () => {
  it("同时满足主权限和附加权限时返回真实会话", async () => {
    setSession({
      id: "sales-1",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.read", scope: "OWN" },
        { permissionKey: "crm.write", scope: "OWN" },
      ],
    });

    await expect(
      requireCrmPageSession("crm.write", ["crm.read"]),
    ).resolves.toMatchObject({
      scope: "OWN",
      session: { user: { id: "sales-1" } },
    });
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });

  it("CRM 权限拒绝转换为 forbidden 边界", async () => {
    setSession({
      id: "write-only",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "crm.write", scope: "OWN" },
      ],
    });

    await expect(
      requireCrmPageSession("crm.write", ["crm.read"]),
    ).rejects.toBeInstanceOf(ForbiddenSignal);
    expect(mocks.forbidden).toHaveBeenCalledTimes(1);
  });

  it("未登录 redirect 原样传播且不转换为 forbidden", async () => {
    const redirectError = new Error("NEXT_REDIRECT;replace;/login;307;");
    mocks.requireSession.mockRejectedValue(redirectError);

    await expect(
      requireCrmPageSession("crm.read"),
    ).rejects.toBe(redirectError);
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });

  it("session 查询抛出的其他 ActionError 原样传播", async () => {
    const sessionError = new ActionError("会话读取失败");
    mocks.requireSession.mockRejectedValue(sessionError);

    await expect(
      requireCrmPageSession("crm.read"),
    ).rejects.toBe(sessionError);
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });
});
