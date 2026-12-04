// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  requireSystemAdmin: vi.fn(),
  previewEnterpriseImport: vi.fn(),
  applyEnterpriseImport: vi.fn(),
  getEnterpriseImportBatchStatus: vi.fn(),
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
  requireSystemAdmin: mocks.requireSystemAdmin,
}));

vi.mock("@/server/enterprise/importer", () => ({
  previewEnterpriseImport: mocks.previewEnterpriseImport,
  applyEnterpriseImport: mocks.applyEnterpriseImport,
}));

vi.mock("@/server/enterprise/actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/actions")>();
  return {
    ...actual,
    getEnterpriseImportBatchStatus: mocks.getEnterpriseImportBatchStatus,
  };
});

import {
  applyEnterpriseImportAction,
  pollEnterpriseImportBatchAction,
  previewEnterpriseImportAction,
} from "@/server/enterprise/import-actions";

describe("企业导入 Action 权限", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSystemAdmin.mockRejectedValue(
      new ActionError("仅系统超级管理员可执行"),
    );
    mocks.previewEnterpriseImport.mockResolvedValue(completedSummary);
    mocks.applyEnterpriseImport.mockResolvedValue(completedSummary);
    mocks.getEnterpriseImportBatchStatus.mockResolvedValue(completedSummary);
  });

  it.each([
    { id: "user-1", role: "LAWYER" },
    { id: "user-2", role: "LAWYER", managerAuthorized: true },
    { id: "user-3", role: "PRINCIPAL_LAWYER" },
    {
      id: "user-4",
      role: "CUSTOM",
      rolePermissions: [
        { permissionKey: "enterprise.import", scope: "ALL" },
      ],
    },
  ])("非超级管理员 %# 不得调用任何企业导入服务", async (user) => {
    mocks.requireSystemAdmin.mockResolvedValue({ user });
    const formData = new FormData();
    formData.append(
      "file",
      new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "企业.xlsx"),
    );

    await expect(
      previewEnterpriseImportAction(formData),
    ).rejects.toThrow("仅系统超级管理员可导入企业档案");
    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).rejects.toThrow("仅系统超级管理员可导入企业档案");
    await expect(
      pollEnterpriseImportBatchAction({ batchId: "batch-1" }),
    ).rejects.toThrow("仅系统超级管理员可导入企业档案");

    expect(mocks.previewEnterpriseImport).not.toHaveBeenCalled();
    expect(mocks.applyEnterpriseImport).not.toHaveBeenCalled();
    expect(mocks.getEnterpriseImportBatchStatus).not.toHaveBeenCalled();
  });

  it("系统超级管理员可执行预检、确认和轮询", async () => {
    const user = {
      id: "admin-1",
      role: "CUSTOM",
      systemRole: "SUPER_ADMIN",
    };
    mocks.requireSystemAdmin.mockResolvedValue({ user });
    const formData = new FormData();
    formData.append(
      "file",
      new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "企业.xlsx"),
    );

    await expect(
      previewEnterpriseImportAction(formData),
    ).resolves.toMatchObject({
      batchId: "batch-1",
      status: "COMPLETED",
    });
    await expect(
      applyEnterpriseImportAction({ batchId: "batch-1" }),
    ).resolves.toMatchObject({
      batchId: "batch-1",
      status: "COMPLETED",
    });
    await expect(
      pollEnterpriseImportBatchAction({ batchId: "batch-1" }),
    ).resolves.toMatchObject({
      batchId: "batch-1",
      status: "COMPLETED",
    });

    expect(mocks.requireSystemAdmin).toHaveBeenCalledTimes(3);
    expect(mocks.previewEnterpriseImport).toHaveBeenCalledOnce();
    expect(mocks.applyEnterpriseImport).toHaveBeenCalledWith({
      batchId: "batch-1",
    });
    expect(mocks.getEnterpriseImportBatchStatus).toHaveBeenCalledOnce();
  });
});
