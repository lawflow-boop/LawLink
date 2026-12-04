// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  getEnterpriseImportBatchStatus,
  type EnterpriseImportBatchStatusDatabase,
} from "@/server/enterprise/actions";

const NOW = new Date("2026-12-03T08:00:00.000Z");

describe("企业导入批次状态服务", () => {
  it("按 batchId 直接读取并只投影安全状态字段", async () => {
    const findUnique = vi.fn(async () => ({
      id: "batch-1",
      fileName: "企业.xlsx",
      status: "FAILED",
      totalRows: 10,
      insertedRows: 4,
      updatedRows: 2,
      skippedRows: 1,
      failedRows: 3,
      startedAt: NOW,
      completedAt: new Date("2026-12-03T08:01:00.000Z"),
      errorSummary: {
        version: 1,
        issueCount: 2,
        issues: [
          {
            row: 2,
            column: 3,
            header: "张三 13800000000",
            reason: "联系人 张三 13800000000",
            rawCell: "SECRET_RAW",
          },
        ],
        omittedIssueCount: 1,
        conflictCount: 4,
        conflicts: [
          {
            blindIndex: "SECRET_BLIND",
            last4: "0000",
            reason: "CONTACT_CONFLICT",
          },
        ],
        infrastructureFailure: true,
      },
      storagePath: "SECRET_STORAGE_PATH",
      fileSha256: "SECRET_SHA",
    }));
    const db = {
      enterpriseImportBatch: { findUnique },
    } as unknown as EnterpriseImportBatchStatusDatabase;
    const requireEnterpriseImportAdmin = vi.fn(async () => ({
      user: {
        id: "admin-1",
        role: "CUSTOM",
        systemRole: "SUPER_ADMIN",
      },
    }));

    const result = await getEnterpriseImportBatchStatus(
      { batchId: " batch-1 " },
      { db, requireEnterpriseImportAdmin },
    );

    expect(requireEnterpriseImportAdmin).toHaveBeenCalledOnce();
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "batch-1" } }),
    );
    expect(result).toEqual({
      batchId: "batch-1",
      status: "FAILED",
      fileName: "企业.xlsx",
      totalRows: 10,
      insertedRows: 4,
      updatedRows: 2,
      skippedRows: 1,
      failedRows: 3,
      startedAt: NOW,
      completedAt: new Date("2026-12-03T08:01:00.000Z"),
      issues: [
        {
          row: 2,
          column: 3,
          header: null,
          reason: "IMPORT_ERROR",
        },
      ],
      issueCount: 2,
      conflictCount: 4,
      infrastructureFailure: true,
      reused: false,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("SECRET_RAW");
    expect(serialized).not.toContain("13800000000");
    expect(serialized).not.toContain("张三");
    expect(serialized).not.toContain("SECRET_BLIND");
    expect(serialized).not.toContain("SECRET_STORAGE_PATH");
    expect(serialized).not.toContain("SECRET_SHA");
  });

  it("无效 batchId 不查数据库，不存在返回 null", async () => {
    const findUnique = vi.fn(async () => null);
    const db = {
      enterpriseImportBatch: { findUnique },
    } as unknown as EnterpriseImportBatchStatusDatabase;
    const requireEnterpriseImportAdmin = vi.fn(async () => ({
      user: {
        id: "admin-1",
        role: "CUSTOM",
        systemRole: "SUPER_ADMIN",
      },
    }));

    await expect(
      getEnterpriseImportBatchStatus(
        { batchId: "   " },
        { db, requireEnterpriseImportAdmin },
      ),
    ).rejects.toThrow("企业导入批次参数无效");
    expect(findUnique).not.toHaveBeenCalled();
    await expect(
      getEnterpriseImportBatchStatus(
        { batchId: "missing" },
        { db, requireEnterpriseImportAdmin },
      ),
    ).resolves.toBeNull();
  });

  it("批次守卫拒绝时不读取数据库", async () => {
    const findUnique = vi.fn(async () => null);
    const db = {
      enterpriseImportBatch: { findUnique },
    } as unknown as EnterpriseImportBatchStatusDatabase;
    const requireEnterpriseImportAdmin = vi.fn(async () => {
      throw new Error("仅系统超级管理员可导入企业档案");
    });

    await expect(
      getEnterpriseImportBatchStatus(
        { batchId: "batch-1" },
        { db, requireEnterpriseImportAdmin },
      ),
    ).rejects.toThrow("仅系统超级管理员可导入企业档案");
    expect(findUnique).not.toHaveBeenCalled();
  });
});
