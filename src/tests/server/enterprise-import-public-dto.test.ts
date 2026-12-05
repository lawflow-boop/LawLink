// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnterpriseImportSummary } from "@/server/enterprise/importer";

const mocks = vi.hoisted(() => ({
  apply: vi.fn(),
  getStatus: vi.fn(),
  preview: vi.fn(),
  requireSystemAdmin: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireSystemAdmin: mocks.requireSystemAdmin,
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
import {
  ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE,
  MAX_ENTERPRISE_IMPORT_BYTES,
} from "@/lib/enterprise/import-policy";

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
  mocks.requireSystemAdmin.mockResolvedValue({
    user: {
      id: "admin-1",
      role: "CUSTOM",
      systemRole: "SUPER_ADMIN",
    },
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

  it("legacy issue 的 header/reason 只保留固定值域", () => {
    const source = {
      ...internalSummary(),
      status: "FAILED",
      issues: [
        {
          row: 2,
          column: 4,
          header: "张三 13800000000",
          reason: "联系人 张三 13800000000",
        },
        {
          row: 3,
          column: 5,
          header: "企业名称",
          reason: "A".repeat(65),
        },
        {
          row: 4,
          column: null,
          header: "",
          reason: "PHONE_INVALID",
        },
        {
          row: 5,
          column: 0,
          header: "企业名称",
          reason: "PHONE_INVALID",
        },
      ],
      issueCount: 4,
      infrastructureFailure: false,
    } as unknown as EnterpriseImportSummary;

    const output = toPublicEnterpriseImportSummary(source);

    expect(output.issues).toEqual([
      {
        row: 2,
        column: 4,
        header: null,
        reason: "IMPORT_ERROR",
      },
      {
        row: 3,
        column: 5,
        header: "企业名称",
        reason: "IMPORT_ERROR",
      },
      {
        row: 4,
        column: null,
        header: "",
        reason: "PHONE_INVALID",
      },
    ]);
    expect(output.issueCount).toBe(4);
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain("13800000000");
    expect(serialized).not.toContain("张三");
    expect(serialized).not.toContain("A".repeat(65));
  });

  it("preview action 在 arrayBuffer 前拒绝超过 20 MB 的文件", async () => {
    const file = new File(
      [new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
      "超大企业.xlsx",
      {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    );
    Object.defineProperty(file, "size", {
      configurable: true,
      value: MAX_ENTERPRISE_IMPORT_BYTES + 1,
    });
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: arrayBuffer,
    });
    const formData = {
      get: () => file,
    } as unknown as FormData;

    await expect(
      previewEnterpriseImportAction(formData),
    ).rejects.toThrow(ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(mocks.preview).not.toHaveBeenCalled();
  });
});
