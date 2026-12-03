// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  previewEnterpriseImport: vi.fn(),
  applyEnterpriseImport: vi.fn(),
}));

const completedSummary = {
  batchId: "batch-1",
  status: "COMPLETED",
  fileName: "企业.xlsx",
  totalRows: 10,
  insertedRows: 8,
  updatedRows: 1,
  skippedRows: 1,
  failedRows: 0,
  startedAt: null,
  completedAt: new Date("2026-12-03T08:00:00.000Z"),
  issues: [],
  issueCount: 0,
  conflictCount: 0,
  infrastructureFailure: false,
  reused: false,
};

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

  it("普通律师没有企业导入权限时不调用导入服务", async () => {
    mocks.requireSession.mockResolvedValue({
      user: {
        id: "user-1",
        role: "LAWYER",
        managerAuthorized: false,
      },
    });

    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).rejects.toThrow("无权访问企业档案");
    expect(mocks.requireSession).toHaveBeenCalledWith("personal");
    expect(mocks.applyEnterpriseImport).not.toHaveBeenCalled();
  });

  it("业务管理权不会让普通律师绕过企业导入矩阵", async () => {
    mocks.requireSession.mockResolvedValue({
      user: {
        id: "user-1",
        role: "LAWYER",
        managerAuthorized: true,
      },
    });

    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).rejects.toThrow("无权访问企业档案");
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
    mocks.applyEnterpriseImport.mockResolvedValue(completedSummary);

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

  it("合伙人按企业授权表进入导入服务", async () => {
    mocks.requireSession.mockResolvedValue({
      user: {
        id: "user-1",
        role: "PRINCIPAL_LAWYER",
      },
    });
    mocks.applyEnterpriseImport.mockResolvedValue(completedSummary);

    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).resolves.toMatchObject({
      batchId: "batch-1",
      status: "COMPLETED",
    });
  });
});
