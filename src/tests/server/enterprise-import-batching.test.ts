// @vitest-environment node
import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  createEnterpriseImportRowResults,
  findEnterpriseArchivesByBlindIndexes,
} from "@/server/enterprise/importer";

describe("企业导入批量写入", () => {
  it("每批企业档案只执行一次批量预查", async () => {
    const findMany = vi.fn(async () => [
      {
        id: "enterprise-1",
        name: "测试企业",
        unifiedSocialCreditCodeBlind: "blind-1",
      },
    ]);
    const tx = {
      enterpriseArchive: { findMany },
    } as unknown as Prisma.TransactionClient;

    const result = await findEnterpriseArchivesByBlindIndexes(tx, [
      "blind-1",
      "blind-2",
      "blind-1",
    ]);

    expect(findMany).toHaveBeenCalledOnce();
    expect(findMany).toHaveBeenCalledWith({
      where: {
        unifiedSocialCreditCodeBlind: {
          in: ["blind-1", "blind-2"],
        },
      },
      select: {
        id: true,
        name: true,
        unifiedSocialCreditCodeBlind: true,
      },
    });
    expect(result.get("blind-1")?.id).toBe("enterprise-1");
  });

  it("每批导入行结果只执行一次 createMany", async () => {
    const createMany = vi.fn(async () => ({ count: 2 }));
    const tx = {
      enterpriseImportRowResult: { createMany },
    } as unknown as Prisma.TransactionClient;

    await createEnterpriseImportRowResults(tx, [
      {
        batchId: "batch-1",
        rowNumber: 4,
        rowHash: "hash-1",
        status: "INSERTED",
        enterpriseId: "enterprise-1",
      },
      {
        batchId: "batch-1",
        rowNumber: 5,
        rowHash: "hash-2",
        status: "FAILED",
        errorCode: "INVALID_DATE",
      },
    ]);

    expect(createMany).toHaveBeenCalledOnce();
    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          batchId: "batch-1",
          rowNumber: 4,
          rowHash: "hash-1",
          status: "INSERTED",
          enterpriseId: "enterprise-1",
        },
        {
          batchId: "batch-1",
          rowNumber: 5,
          rowHash: "hash-2",
          status: "FAILED",
          errorCode: "INVALID_DATE",
        },
      ],
    });
  });
});
