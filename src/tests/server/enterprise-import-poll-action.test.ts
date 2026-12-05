// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  requireSystemAdmin: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSystemAdmin: mocks.requireSystemAdmin,
}));

vi.mock("@/server/enterprise/actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/actions")>();
  return {
    ...actual,
    getEnterpriseImportBatchStatus: mocks.getStatus,
  };
});

import * as actions from "@/server/enterprise/import-actions";

beforeEach(() => {
  mocks.requireSystemAdmin.mockResolvedValue({
    user: {
      id: "admin-1",
      role: "CUSTOM",
      systemRole: "SUPER_ADMIN",
    },
  });
});

describe("企业导入轮询 Server Action", () => {
  it("模块只导出 async 函数", () => {
    expect(Object.keys(actions).sort()).toEqual([
      "applyEnterpriseImportAction",
      "pollEnterpriseImportBatchAction",
      "previewEnterpriseImportAction",
    ]);
    for (const action of Object.values(actions)) {
      expect(action.constructor.name).toBe("AsyncFunction");
    }
  });

  it("严格校验 batchId/take，并返回安全批次摘要", async () => {
    mocks.getStatus.mockResolvedValueOnce({
      batchId: "batch-1",
      fileName: "企业.xlsx",
      status: "RUNNING",
      totalRows: 10,
      insertedRows: 2,
      updatedRows: 1,
      skippedRows: 0,
      failedRows: 0,
      startedAt: new Date("2026-12-03T08:00:00.000Z"),
      completedAt: null,
      issues: [],
      issueCount: 0,
      conflictCount: 0,
      infrastructureFailure: false,
      reused: false,
    });

    await expect(
      actions.pollEnterpriseImportBatchAction({
        batchId: " batch-1 ",
      }),
    ).resolves.toMatchObject({ batchId: "batch-1", status: "RUNNING" });
    expect(mocks.getStatus).toHaveBeenCalledWith(
      { batchId: "batch-1" },
      expect.objectContaining({
        requireEnterpriseImportAdmin: expect.any(Function),
      }),
    );

    for (const input of [
      { batchId: "   " },
      { batchId: "x".repeat(101) },
    ]) {
      await expect(
        actions.pollEnterpriseImportBatchAction(input),
      ).rejects.toBeInstanceOf(ActionError);
    }
    expect(mocks.getStatus).toHaveBeenCalledOnce();
  });
});
