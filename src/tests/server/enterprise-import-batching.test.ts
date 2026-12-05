// @vitest-environment node
process.env.STORAGE_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString(
  "base64",
);

import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  createEnterpriseImportRowResults,
  findEnterpriseArchivesByBlindIndexes,
  processParsedPlans,
  writeNewEnterpriseRowsBulk,
} from "@/server/enterprise/importer";
import type { AiqichaParsedRow } from "@/server/enterprise/parser";

function newRow(sourceRow: number, uscc: string): AiqichaParsedRow {
  return {
    sourceRow,
    name: `批量企业${sourceRow}有限公司`,
    normalizedName: `批量企业${sourceRow}有限公司`,
    registrationStatus: "存续",
    legalRepresentative: "测试法人",
    normalizedLegalRepresentative: "测试法人",
    registeredCapitalRaw: null,
    registeredCapitalAmount: null,
    registeredCapitalUnit: null,
    registeredCapitalCurrency: null,
    paidCapitalRaw: null,
    paidCapitalAmount: null,
    paidCapitalUnit: null,
    paidCapitalCurrency: null,
    establishedAt: null,
    approvedAt: null,
    businessTermRaw: null,
    province: "广东省",
    city: "深圳市",
    district: "南山区",
    phones: ["13800000000", "13900000000"],
    primaryPhone: "13800000000",
    morePhones: ["13900000000"],
    emails: ["contact@example.test"],
    primaryEmail: "contact@example.test",
    moreEmails: [],
    unifiedSocialCreditCode: uscc,
    taxpayerId: `TAX${uscc.slice(-10)}`,
    registrationNumber: `REG${uscc.slice(-10)}`,
    organizationCode: `ORG${uscc.slice(-9)}`,
    insuredCount: 10,
    enterpriseType: "有限责任公司",
    industry: "软件和信息技术服务业",
    formerNames: ["批量旧名有限公司"],
    registeredAddress: "测试地址",
    annualReportAddress: null,
    website: null,
    businessScope: "软件服务",
  };
}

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

  it("全新企业按档案、电话、邮箱、曾用名、编号分别批量写入", async () => {
    const createArchive = vi.fn(async () => ({ count: 2 }));
    const createPhones = vi.fn(async () => ({ count: 4 }));
    const createEmails = vi.fn(async () => ({ count: 2 }));
    const createFormerNames = vi.fn(async () => ({ count: 2 }));
    const createIdentifiers = vi.fn(async () => ({ count: 2 }));
    const tx = {
      enterpriseArchive: { createMany: createArchive },
      enterprisePhone: { createMany: createPhones },
      enterpriseEmail: { createMany: createEmails },
      enterpriseFormerName: { createMany: createFormerNames },
      enterpriseIdentifier: { createMany: createIdentifiers },
    } as unknown as Prisma.TransactionClient;

    const result = await writeNewEnterpriseRowsBulk(tx, {
      batchId: "batch-1",
      fileSha256: "a".repeat(64),
      now: new Date("2026-12-04T08:00:00.000Z"),
      rows: [
        {
          row: newRow(4, "91310101MA1BULK001"),
          rowHash: "row-hash-1",
        },
        {
          row: newRow(5, "91310101MA1BULK002"),
          rowHash: "row-hash-2",
        },
      ],
    });

    expect(createArchive).toHaveBeenCalledOnce();
    expect(createPhones).toHaveBeenCalledOnce();
    expect(createEmails).toHaveBeenCalledOnce();
    expect(createFormerNames).toHaveBeenCalledOnce();
    expect(createIdentifiers).toHaveBeenCalled();
    expect(createArchive.mock.calls[0]?.[0]).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({
          name: "批量企业4有限公司",
          sourceRowNumber: 4,
        }),
        expect.objectContaining({
          name: "批量企业5有限公司",
          sourceRowNumber: 5,
        }),
      ]),
    });
    expect(result.get(4)).toBeTruthy();
    expect(result.get(5)).toBeTruthy();
    expect(result.get(4)).not.toBe(result.get(5));
  });

  it("主流程将全新企业整批写入并一次生成逐行结果", async () => {
    const createArchive = vi.fn(async ({ data }) => ({
      count: data.length,
    }));
    const createPhones = vi.fn(async () => ({ count: 4 }));
    const createEmails = vi.fn(async () => ({ count: 2 }));
    const createFormerNames = vi.fn(async () => ({ count: 2 }));
    const createIdentifiers = vi.fn(async () => ({ count: 2 }));
    const findArchives = vi.fn(async () => []);
    const findRowResults = vi.fn(async () => []);
    const createRowResults = vi.fn(async ({ data }) => ({
      count: data.length,
    }));
    const groupBy = vi.fn(async () => [
      {
        status: "INSERTED",
        _count: { _all: 2 },
      },
    ]);
    const tx = {
      enterpriseArchive: {
        findMany: findArchives,
        createMany: createArchive,
        upsert: vi.fn(),
      },
      enterprisePhone: { createMany: createPhones },
      enterpriseEmail: { createMany: createEmails },
      enterpriseFormerName: { createMany: createFormerNames },
      enterpriseIdentifier: { createMany: createIdentifiers },
      enterpriseImportRowResult: {
        findMany: findRowResults,
        createMany: createRowResults,
        groupBy,
      },
    } as unknown as Prisma.TransactionClient;

    const result = await processParsedPlans(tx, {
      batchId: "batch-1",
      fileSha256: "a".repeat(64),
      now: new Date("2026-12-04T08:00:00.000Z"),
      plans: [
        {
          kind: "CANDIDATE",
          row: newRow(4, "91310101MA1BULK001"),
          rowHash: "row-hash-1",
          issues: [],
        },
        {
          kind: "CANDIDATE",
          row: newRow(5, "91310101MA1BULK002"),
          rowHash: "row-hash-2",
          issues: [],
        },
      ],
    });

    expect(findArchives).toHaveBeenCalledOnce();
    expect(createArchive).toHaveBeenCalledOnce();
    expect(createArchive.mock.calls[0]?.[0].data).toHaveLength(2);
    expect(createRowResults).toHaveBeenCalledOnce();
    expect(createRowResults.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({
        rowNumber: 4,
        status: "INSERTED",
        enterpriseId: expect.any(String),
      }),
      expect.objectContaining({
        rowNumber: 5,
        status: "INSERTED",
        enterpriseId: expect.any(String),
      }),
    ]);
    expect(result.progress.insertedRows).toBe(2);
  });
});
