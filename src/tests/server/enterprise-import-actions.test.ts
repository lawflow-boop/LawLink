// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  previewEnterpriseImport: vi.fn(),
  applyEnterpriseImport: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: mocks.requireSession,
}));

vi.mock("@/server/enterprise/importer", () => ({
  previewEnterpriseImport: mocks.previewEnterpriseImport,
  applyEnterpriseImport: mocks.applyEnterpriseImport,
}));

import { applyEnterpriseImportAction } from "@/server/enterprise/import-actions";

describe("企业导入 Action 权限", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("会话层拒绝 enterprise.import 时不调用导入服务", async () => {
    mocks.requireSession.mockRejectedValue(
      new ActionError("无权导入企业档案"),
    );

    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).rejects.toThrow("无权导入企业档案");
    expect(mocks.requireSession).toHaveBeenCalledWith("enterprise.import");
    expect(mocks.applyEnterpriseImport).not.toHaveBeenCalled();
  });

  it("普通律师即使登录也不能绕过 Action 管理权门槛", async () => {
    mocks.requireSession.mockResolvedValue({
      user: {
        id: "user-1",
        role: "LAWYER",
        managerAuthorized: false,
      },
    });

    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).rejects.toThrow("仅合伙人");
    expect(mocks.applyEnterpriseImport).not.toHaveBeenCalled();
  });

  it("具权限的自定义角色可以进入导入服务", async () => {
    mocks.requireSession.mockResolvedValue({
      user: {
        id: "user-1",
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "enterprise.import", scope: "ALL" },
        ],
      },
    });
    mocks.applyEnterpriseImport.mockResolvedValue({
      batchId: "batch-1",
      status: "COMPLETED",
      infrastructureFailure: false,
    });

    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).resolves.toMatchObject({
      batchId: "batch-1",
      status: "COMPLETED",
    });
    expect(mocks.applyEnterpriseImport).toHaveBeenCalledWith({
      batchId: "batch-1",
    });
  });
});
