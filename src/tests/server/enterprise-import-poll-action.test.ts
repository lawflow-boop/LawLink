// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

vi.mock("@/server/enterprise/actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/actions")>();
  return {
    ...actual,
    listEnterpriseImportBatches: mocks.list,
  };
});

import * as actions from "@/server/enterprise/import-actions";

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
    mocks.list.mockResolvedValueOnce([
      {
        id: "batch-1",
        fileName: "企业.xlsx",
        status: "RUNNING",
        counts: {
          total: 10,
          inserted: 2,
          updated: 1,
          skipped: 0,
          failed: 0,
        },
        times: {
          startedAt: new Date("2026-12-03T08:00:00.000Z"),
          completedAt: null,
          createdAt: new Date("2026-12-03T08:00:00.000Z"),
          updatedAt: new Date("2026-12-03T08:00:01.000Z"),
        },
        errorSummary: { present: false, conflictCount: 0 },
      },
    ]);

    await expect(
      actions.pollEnterpriseImportBatchAction({
        batchId: " batch-1 ",
        take: 20,
      }),
    ).resolves.toMatchObject({ id: "batch-1", status: "RUNNING" });
    expect(mocks.list).toHaveBeenCalledWith({ take: 20 });

    for (const input of [
      { batchId: "   " },
      { batchId: "x".repeat(101) },
      { batchId: "batch-1", take: 0 },
      { batchId: "batch-1", take: 21 },
      { batchId: "batch-1", take: 1.5 },
    ]) {
      await expect(
        actions.pollEnterpriseImportBatchAction(input),
      ).rejects.toBeInstanceOf(ActionError);
    }
    expect(mocks.list).toHaveBeenCalledOnce();
  });
});
