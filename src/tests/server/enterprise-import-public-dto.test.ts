// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnterpriseImportSummary } from "@/server/enterprise/importer";

const mocks = vi.hoisted(() => ({
  apply: vi.fn(),
  getStatus: vi.fn(),
  preview: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: mocks.requireSession,
}));
vi.mock("@/server/enterprise/importer", () => ({
  applyEnterpriseImport: mocks.apply,
  previewEnterpriseImport: mocks.preview,
}));
vi.mock("@/server/enterprise/actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/enterprise/actions")>();
  return {
    ...actual,
    getEnterpriseImportBatchStatus: mocks.getStatus,
  };
});

import {
  applyEnterpriseImportAction,
  pollEnterpriseImportBatchAction,
  previewEnterpriseImportAction,
} from "@/server/enterprise/import-actions";
import { toPublicEnterpriseImportSummary } from "@/server/enterprise/import-public";

const PUBLIC_KEYS = [
  "batchId",
  "completedAt",
  "conflictCount",
  "failedRows",
  "fileName",
  "infrastructureFailure",
  "insertedRows",
  "issueCount",
  "issues",
  "reused",
  "skippedRows",
  "startedAt",
  "status",
  "totalRows",
  "updatedRows",
].sort();

function internalSummary(): EnterpriseImportSummary {
  return {
    batchId: "batch-1",
    status: "PREVIEW",
    fileName: "企业.xlsx",
    fileSha256: "SECRET_FILE_SHA",
    totalRows: 10,
    insertedRows: 5,
    updatedRows: 2,
    skippedRows: 2,
    failedRows: 1,
    startedAt: null,
    completedAt: null,
    issues: [
      {
        row: 3,
        column: 4,
        header: "企业名称",
        reason: "PHONE_INVALID",
      },
    ],
    issueCount: 1,
    conflicts: [
      {
        entity: "PHONE",
        reason: "MANUAL_PRIMARY_WINS",
        blindIndex: "SECRET_BLIND_INDEX",
        last4: "0000",
        storedAs: "OTHER",
      },
    ],
    conflictCount: 1,
    infrastructureFailure: false,
    reused: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({
    user: { id: "user-1", role: "PRINCIPAL_LAWYER" },
  });
  mocks.preview.mockResolvedValue(internalSummary());
  mocks.apply.mockResolvedValue({
    ...internalSummary(),
    status: "COMPLETED",
  });
  mocks.getStatus.mockResolvedValue({
    ...internalSummary(),
    status: "RUNNING",
  });
});

describe("企业导入公开 DTO", () => {
  it("preview/apply/poll 返回完全一致的公开字段", async () => {
    const formData = new FormData();
    formData.append(
      "file",
      new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "企业.xlsx"),
    );
    const outputs = await Promise.all([
      previewEnterpriseImportAction(formData),
      applyEnterpriseImportAction({ batchId: "batch-1" }),
      pollEnterpriseImportBatchAction({ batchId: "batch-1" }),
    ]);

    for (const output of outputs) {
      expect(output).not.toBeNull();
      expect(Object.keys(output!).sort()).toEqual(PUBLIC_KEYS);
      const json = JSON.stringify(output);
      expect(json).not.toContain("SECRET_FILE_SHA");
      expect(json).not.toContain("SECRET_BLIND_INDEX");
      expect(json).not.toContain("blindIndex");
      expect(json).not.toContain("last4");
      expect(json).not.toContain("storagePath");
      expect(json).not.toContain("conflicts");
    }
  });

  it("保留批次级 row=0 安全 issue，并剔除原始单元格", () => {
    const source = {
      ...internalSummary(),
      status: "FAILED",
      issues: [
        {
          row: 0,
          column: null,
          header: null,
          reason: "BATCH_ROLLBACK",
          rawCell: "SECRET_RAW_CELL",
        },
      ],
      issueCount: 1,
      infrastructureFailure: true,
    } as unknown as EnterpriseImportSummary;

    const output = toPublicEnterpriseImportSummary(source);

    expect(output.issues).toEqual([
      {
        row: 0,
        column: null,
        header: null,
        reason: "BATCH_ROLLBACK",
      },
    ]);
    expect(JSON.stringify(output)).not.toContain("SECRET_RAW_CELL");
  });
});
