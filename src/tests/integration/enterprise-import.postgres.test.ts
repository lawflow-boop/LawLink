// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import {
  blindEnterpriseContact,
  sealEnterpriseContact,
  sealEnterpriseUscc,
} from "@/lib/enterprise/contact-crypto";
import {
  applyEnterpriseImport,
  cleanupStaleEnterpriseImports,
  claimEnterpriseImportBatch,
  enterpriseImportRowHash,
  previewEnterpriseImport,
  renewEnterpriseImportBatchLease,
} from "@/server/enterprise/importer";
import { parseAiqichaWorkbook } from "@/server/enterprise/parser";
import { resolveEnterpriseSchemaPostgresConfig } from "@/tests/integration/enterprise-schema-postgres-config";

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const postgresConfig = resolveEnterpriseSchemaPostgresConfig(process.env);
const testDatabaseUrl =
  postgresConfig.mode === "run" ? postgresConfig.url : undefined;

const HEADERS = [
  "企业名称",
  "经营状态",
  "法定代表人",
  "注册资本",
  "实缴资本",
  "成立日期",
  "核准日期",
  "营业期限",
  "所属省份",
  "所属城市",
  "所属区县",
  "电话",
  "更多电话",
  "邮箱",
  "更多邮箱",
  "统一社会信用代码",
  "纳税人识别号",
  "工商注册号",
  "组织机构代码",
  "参保人数",
  "企业类型",
  "所属行业",
  "曾用名",
  "注册地址",
  "最新年报地址",
  "网址",
  "经营范围",
] as const;

const COLUMN = {
  name: 0,
  status: 1,
  legalRepresentative: 2,
  establishedAt: 5,
  phone: 11,
  morePhones: 12,
  email: 13,
  moreEmails: 14,
  uscc: 15,
  taxpayerId: 16,
  registrationNumber: 17,
  organizationCode: 18,
  formerNames: 22,
  address: 23,
} as const;

type SyntheticRow = {
  name: string;
  uscc: string;
  phone?: string | null;
  email?: string | null;
  taxpayerId?: string | null;
  registrationNumber?: string | null;
  organizationCode?: string | null;
  formerNames?: string;
  establishedAt?: string;
};

let prisma: PrismaClient;
const createdUserIds: string[] = [];
const createdBatchIds: string[] = [];
const createdEnterpriseIds: string[] = [];
const tempDirectories: string[] = [];

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitFor(signal: Promise<void>, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      signal,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`等待接管屏障超时：${label}`)),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function workbookRow(input: SyntheticRow): unknown[] {
  const row: unknown[] = Array.from({ length: HEADERS.length }, () => null);
  row[COLUMN.name] = input.name;
  row[COLUMN.status] = "在业";
  row[COLUMN.establishedAt] = input.establishedAt ?? "2020-01-02";
  row[COLUMN.phone] =
    input.phone === undefined ? "13800000000" : input.phone;
  row[COLUMN.email] =
    input.email === undefined ? "contact@example.test" : input.email;
  row[COLUMN.uscc] = input.uscc;
  row[COLUMN.taxpayerId] =
    input.taxpayerId === undefined ? input.uscc : input.taxpayerId;
  row[COLUMN.registrationNumber] =
    input.registrationNumber === undefined
      ? `REG${input.uscc.slice(-8)}`
      : input.registrationNumber;
  row[COLUMN.organizationCode] =
    input.organizationCode === undefined
      ? input.uscc.slice(-9)
      : input.organizationCode;
  row[COLUMN.formerNames] = input.formerNames ?? null;
  row[COLUMN.address] = "合成测试地址";
  return row;
}

async function workbookBuffer(rows: readonly SyntheticRow[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("公司查询导出数据");
  sheet.addRow(["企业查询导出数据"]);
  sheet.addRow(["导出说明"]);
  sheet.addRow([...HEADERS]);
  for (const row of rows) sheet.addRow(workbookRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function boundaryRows(count: number): SyntheticRow[] {
  return Array.from({ length: count }, (_, index) => {
    const serial = String(index + 1).padStart(7, "0");
    return {
      name: `边界分页企业${serial}有限公司`,
      uscc: `91310101MA1${serial}`,
      phone: null,
      email: null,
      registrationNumber: null,
      organizationCode: null,
    };
  });
}

async function createImportRoot(): Promise<string> {
  const root = await mkdtemp(
    path.join(tmpdir(), "lawlink-enterprise-import-integration-"),
  );
  tempDirectories.push(root);
  return root;
}

async function createImporter(): Promise<string> {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: {
      name: "企业导入集成测试",
      email: `enterprise-import-${suffix}@example.test`,
      passwordHash: "integration-test",
      role: "PRINCIPAL_LAWYER",
    },
    select: { id: true },
  });
  createdUserIds.push(user.id);
  return user.id;
}

async function seedManualEnterprise(input: {
  name: string;
  uscc: string;
  notes: string;
  primaryPhone: string;
}) {
  const uscc = sealEnterpriseUscc(input.uscc);
  const phone = sealEnterpriseContact("PHONE", input.primaryPhone);
  const enterprise = await prisma.enterpriseArchive.create({
    data: {
      name: input.name,
      normalizedName: input.name,
      unifiedSocialCreditCodeEncrypted: uscc.encryptedValue,
      unifiedSocialCreditCodeBlind: uscc.blindIndex,
      unifiedSocialCreditCodeLast4: uscc.last4,
      notes: input.notes,
      sourceType: "MANUAL",
    },
    select: { id: true },
  });
  createdEnterpriseIds.push(enterprise.id);
  await prisma.enterprisePhone.create({
    data: {
      enterpriseId: enterprise.id,
      encryptedValue: phone.encryptedValue,
      blindIndex: phone.blindIndex,
      last4: phone.last4,
      kind: "PRIMARY",
      isSourceManaged: false,
    },
  });
  return enterprise.id;
}

async function destroyFixtures() {
  if (!prisma) return;
  const batchIds = [...new Set(createdBatchIds)];
  const userIds = [...new Set(createdUserIds)];
  const enterpriseIds = new Set(createdEnterpriseIds);
  if (batchIds.length > 0) {
    const linked = await prisma.enterpriseArchive.findMany({
      where: { sourceBatchId: { in: batchIds } },
      select: { id: true },
    });
    for (const row of linked) enterpriseIds.add(row.id);
  }

  await prisma.$transaction(async (tx) => {
    if (enterpriseIds.size > 0) {
      const ids = [...enterpriseIds];
      await tx.enterprisePhone.deleteMany({
        where: { enterpriseId: { in: ids } },
      });
      await tx.enterpriseEmail.deleteMany({
        where: { enterpriseId: { in: ids } },
      });
      await tx.enterpriseFormerName.deleteMany({
        where: { enterpriseId: { in: ids } },
      });
      await tx.enterpriseIdentifier.deleteMany({
        where: { enterpriseId: { in: ids } },
      });
    }
    if (enterpriseIds.size > 0) {
      await tx.$executeRawUnsafe(
        "SET LOCAL session_replication_role = replica",
      );
      await tx.enterpriseArchive.deleteMany({
        where: { id: { in: [...enterpriseIds] } },
      });
    }
    if (batchIds.length > 0) {
      await tx.enterpriseImportBatch.deleteMany({
        where: { id: { in: batchIds } },
      });
    }
    if (userIds.length > 0) {
      await tx.user.deleteMany({ where: { id: { in: userIds } } });
    }
  });
}

beforeAll(() => {
  if (!testDatabaseUrl) return;
  process.env.STORAGE_ENCRYPTION_KEY ??=
    Buffer.alloc(32, 11).toString("base64");
  prisma = new PrismaClient({
    datasources: { db: { url: testDatabaseUrl } },
  });
});

afterEach(async () => {
  await destroyFixtures();
  createdUserIds.length = 0;
  createdBatchIds.length = 0;
  createdEnterpriseIds.length = 0;
  await Promise.all(
    tempDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
}, 60_000);

afterAll(async () => {
  await prisma?.$disconnect();
});

if (postgresConfig.mode === "fail") {
  describe("企业导入 PostgreSQL 测试环境守卫", () => {
    it("CI 专用测试数据库配置有效", () => {
      throw new Error(postgresConfig.reason);
    });
  });
}

describe.skipIf(postgresConfig.mode !== "run")(
  "企业档案两阶段 PostgreSQL 导入",
  () => {
    it("预览、确认、重复文件和同 USCC 更新保持幂等并保护人工数据", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const manualUscc = "91310101MA1MPT0001";
      const manualEnterpriseId = await seedManualEnterprise({
        name: "人工企业旧名称有限公司",
        uscc: manualUscc,
        notes: "人工备注必须保留",
        primaryPhone: "13900000000",
      });

      const firstRows: SyntheticRow[] = [
        {
          name: "人工企业新名称有限公司",
          uscc: manualUscc,
          phone: "13800000001",
          taxpayerId: "91310101MA1MPT0001",
          formerNames: "人工历史名称有限公司",
        },
        {
          name: "合成甲有限公司",
          uscc: "91310101MA1MPT0002",
          phone: "13800000002",
        },
        {
          name: "合成乙有限公司",
          uscc: "91310101MA1MPT0003",
          phone: "13800000003",
        },
      ];
      const firstBytes = await workbookBuffer(firstRows);

      const preview = await previewEnterpriseImport({
        bytes: firstBytes,
        fileName: "企业查询数据导出-合成.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);

      expect(preview).toMatchObject({
        status: "PREVIEW",
        totalRows: 3,
        insertedRows: 2,
        updatedRows: 1,
        skippedRows: 0,
        failedRows: 0,
      });
      expect(JSON.stringify(preview)).not.toContain("13800000001");

      const firstApply = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(firstApply).toMatchObject({
        status: "COMPLETED",
        infrastructureFailure: false,
        totalRows: 3,
        insertedRows: 2,
        updatedRows: 1,
        skippedRows: 0,
        failedRows: 0,
      });

      const manualArchive =
        await prisma.enterpriseArchive.findUniqueOrThrow({
          where: { id: manualEnterpriseId },
          include: {
            phones: true,
            formerNames: true,
            identifiers: true,
          },
        });
      const manualPrimary = manualArchive.phones.find(
        (phone) => phone.kind === "PRIMARY",
      );
      const sourcePhone = manualArchive.phones.find(
        (phone) =>
          phone.blindIndex ===
          blindEnterpriseContact("PHONE", "13800000001"),
      );
      expect(manualArchive).toMatchObject({
        name: "人工企业新名称有限公司",
        notes: "人工备注必须保留",
        sourceType: "AIQICHA_ENTERPRISE_EXPORT",
        sourceBatchId: preview.batchId,
      });
      expect(manualArchive.unifiedSocialCreditCodeEncrypted).not.toContain(
        manualUscc,
      );
      expect(manualArchive.unifiedSocialCreditCodeLast4).toBe("0001");
      expect(manualPrimary).toMatchObject({
        isSourceManaged: false,
        kind: "PRIMARY",
      });
      expect(sourcePhone).toMatchObject({
        isSourceManaged: true,
        kind: "OTHER",
      });
      expect(
        manualArchive.formerNames.map((row) => row.name),
      ).toEqual(
        expect.arrayContaining([
          "人工历史名称有限公司",
          "人工企业旧名称有限公司",
        ]),
      );
      expect(manualArchive.identifiers).toHaveLength(2);
      expect(
        manualArchive.identifiers.map((identifier) => identifier.type),
      ).toEqual(
        expect.arrayContaining([
          "REGISTRATION_NUMBER",
          "ORGANIZATION_CODE",
        ]),
      );
      expect(
        manualArchive.identifiers.some(
          (identifier) => identifier.type === "TAXPAYER_ID",
        ),
      ).toBe(false);
      expect(
        JSON.stringify(manualArchive.identifiers),
      ).not.toContain("91310101MA1MPT0001");
      const rowResults =
        await prisma.enterpriseImportRowResult.findMany({
          where: { batchId: preview.batchId },
          orderBy: { rowNumber: "asc" },
        });
      expect(rowResults).toHaveLength(3);
      expect(rowResults.map((row) => row.status)).toEqual([
        "UPDATED",
        "INSERTED",
        "INSERTED",
      ]);
      expect(rowResults.every((row) => /^[0-9a-f]{64}$/.test(row.rowHash))).toBe(
        true,
      );

      const duplicatePreview = await previewEnterpriseImport({
        bytes: firstBytes,
        fileName: "任意重复文件名.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(duplicatePreview).toMatchObject({
        batchId: preview.batchId,
        reused: true,
      });
      expect(
        await prisma.enterpriseImportBatch.count({
          where: { fileSha256: sha256(firstBytes) },
        }),
      ).toBe(1);

      const duplicateApply = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(duplicateApply).toMatchObject({
        status: "COMPLETED",
        totalRows: 3,
        insertedRows: 2,
        updatedRows: 1,
      });
      expect(
        await prisma.enterpriseArchive.count({
          where: {
            unifiedSocialCreditCodeBlind: {
              in: firstRows.map(
                (row) => sealEnterpriseUscc(row.uscc).blindIndex,
              ),
            },
          },
        }),
      ).toBe(3);

      const secondRows: SyntheticRow[] = [
        {
          name: "人工企业最新名称有限公司",
          uscc: manualUscc,
          phone: "13800000009",
          taxpayerId: "91310101MA1MPT0001",
        },
        ...firstRows.slice(1).map((row) => ({
          ...row,
          name: `${row.name}（更新）`,
          phone:
            row.uscc === "91310101MA1MPT0002"
              ? "13800000012"
              : row.phone,
        })),
      ];
      const secondPreview = await previewEnterpriseImport({
        bytes: await workbookBuffer(secondRows),
        fileName: "企业查询数据导出-第二批.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(secondPreview.batchId);
      expect(secondPreview).toMatchObject({
        status: "PREVIEW",
        totalRows: 3,
        insertedRows: 0,
        updatedRows: 3,
      });
      await applyEnterpriseImport({
        batchId: secondPreview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });

      const updatedManual =
        await prisma.enterpriseArchive.findUniqueOrThrow({
          where: { id: manualEnterpriseId },
          include: { phones: true },
        });
      expect(updatedManual.name).toBe("人工企业最新名称有限公司");
      expect(updatedManual.notes).toBe("人工备注必须保留");
      expect(
        updatedManual.phones.find((phone) => phone.kind === "PRIMARY"),
      ).toMatchObject({
        blindIndex: blindEnterpriseContact("PHONE", "13900000000"),
        isSourceManaged: false,
      });

      const sourcePrimaryEnterprise =
        await prisma.enterpriseArchive.findUniqueOrThrow({
          where: {
            unifiedSocialCreditCodeBlind:
              sealEnterpriseUscc("91310101MA1MPT0002").blindIndex,
          },
          include: { phones: true },
        });
      createdEnterpriseIds.push(sourcePrimaryEnterprise.id);
      expect(
        sourcePrimaryEnterprise.phones
          .filter((phone) => phone.kind === "PRIMARY")
          .map((phone) => phone.blindIndex),
      ).toEqual([
        blindEnterpriseContact("PHONE", "13800000012"),
      ]);
      expect(
        sourcePrimaryEnterprise.phones.find(
          (phone) =>
            phone.blindIndex ===
            blindEnterpriseContact("PHONE", "13800000002"),
        ),
      ).toBeUndefined();
    }, 30_000);

    it("相同文件哈希命中后自愈缺失或损坏的私有源文件", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const bytes = await workbookBuffer([
        {
          name: "自愈测试有限公司",
            uscc: "91310101MA1HELP001",
        },
      ]);
      const preview = await previewEnterpriseImport({
        bytes,
        fileName: "企业查询数据导出-自愈.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      const batch = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
        select: { storagePath: true },
      });
      const storedPath = path.join(importRoot, batch.storagePath);

      await rm(storedPath);
      const missingRepair = await previewEnterpriseImport({
        bytes,
        fileName: "重复上传-缺失修复.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(missingRepair).toMatchObject({
        batchId: preview.batchId,
        reused: true,
      });
      expect(sha256(await readFile(storedPath))).toBe(sha256(bytes));

      await appendFile(storedPath, Buffer.from([0]));
      const corruptRepair = await previewEnterpriseImport({
        bytes,
        fileName: "重复上传-损坏修复.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(corruptRepair).toMatchObject({
        batchId: preview.batchId,
        reused: true,
      });
      expect(sha256(await readFile(storedPath))).toBe(sha256(bytes));
      expect(
        await prisma.enterpriseImportBatch.count({
          where: { fileSha256: sha256(bytes) },
        }),
      ).toBe(1);
      if (process.platform !== "win32") {
        expect((await stat(storedPath)).mode & 0o777).toBe(0o600);
        expect((await stat(path.dirname(storedPath))).mode & 0o777).toBe(
          0o700,
        );
        expect(
          (await stat(path.dirname(path.dirname(storedPath)))).mode & 0o777,
        ).toBe(0o700);
        expect(
          (
            await stat(
              path.join(importRoot, "enterprise-aiqicha", ".work"),
            )
          ).mode & 0o777,
        ).toBe(0o700);
      }
    }, 30_000);

    it("RUNNING 租约过期后可接管，并跳过已完成行结果", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const bytes = await workbookBuffer([
        {
          name: "恢复甲有限公司",
          uscc: "91310101MA1LEC0001",
          establishedAt: "2026-99-99",
        },
        {
          name: "恢复乙有限公司",
          uscc: "91310101MA1LEC0002",
        },
      ]);
      const parsed = await parseAiqichaWorkbook(bytes, {
        tempDirectory: importRoot,
      });
      const preview = await previewEnterpriseImport({
        bytes,
        fileName: "企业查询数据导出-租约恢复.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      await prisma.enterpriseImportRowResult.create({
        data: {
          batchId: preview.batchId,
          rowNumber: parsed.rows[0].sourceRow,
          rowHash: enterpriseImportRowHash(parsed.rows[0]),
          status: "FAILED",
          errorCode: "INVALID_DATE",
        },
      });
      await prisma.enterpriseImportBatch.update({
        where: { id: preview.batchId },
        data: {
          status: "RUNNING",
          processingToken: "crashed-worker-token",
          leaseUntil: new Date("2026-12-03T00:00:00.000Z"),
          attempt: 1,
          startedAt: new Date("2026-12-03T00:00:00.000Z"),
          failedRows: 1,
          errorSummary: {
            version: 1,
            issueCount: 1,
            issues: [
              {
                row: parsed.rows[0].sourceRow,
                column: 6,
                header: "成立日期",
                reason: "INVALID_DATE",
              },
            ],
            omittedIssueCount: 0,
            conflictCount: 0,
            conflicts: [],
            infrastructureFailure: false,
          },
        },
      });

      const recovered = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
        now: new Date("2026-12-03T12:00:00.000Z"),
        leaseDurationMs: 60_000,
      });
      expect(recovered).toMatchObject({
        status: "COMPLETED",
        infrastructureFailure: false,
        totalRows: 2,
        insertedRows: 1,
        failedRows: 1,
      });
      const batch = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
      });
      expect(batch).toMatchObject({
        attempt: 2,
        processingToken: null,
        leaseUntil: null,
      });
      expect(
        await prisma.enterpriseImportRowResult.count({
          where: { batchId: preview.batchId },
        }),
      ).toBe(2);
    }, 30_000);

    it("批次内数据库失败只回滚该批并留下脱敏统计", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const sharedIdentifier = "SHARED-IDENTIFIER-0001";
      const preview = await previewEnterpriseImport({
        bytes: await workbookBuffer([
          {
            name: "回滚甲有限公司",
            uscc: "91310101MA1RBK0001",
            taxpayerId: sharedIdentifier,
          },
          {
            name: "回滚乙有限公司",
            uscc: "91310101MA1RBK0002",
            taxpayerId: sharedIdentifier,
          },
        ]),
        fileName: "企业查询数据导出-回滚.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      expect(preview).toMatchObject({
        totalRows: 2,
        insertedRows: 2,
        failedRows: 0,
      });

      const result = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(result.status).toBe("FAILED");
      expect(result.infrastructureFailure).toBe(true);
      expect(result.failedRows).toBe(0);
      expect(result.issues[0]).toMatchObject({
        reason: "BATCH_ROLLBACK",
      });
      expect(JSON.stringify(result)).not.toContain("回滚甲有限公司");
      expect(JSON.stringify(result)).not.toContain(sharedIdentifier);

      expect(
        await prisma.enterpriseArchive.count({
          where: {
            unifiedSocialCreditCodeBlind: {
              in: [
                sealEnterpriseUscc("91310101MA1RBK0001").blindIndex,
                sealEnterpriseUscc("91310101MA1RBK0002").blindIndex,
              ],
            },
          },
        }),
      ).toBe(0);
      const batch = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
      });
      expect(batch).toMatchObject({
        status: "FAILED",
        failedRows: 0,
        attempt: 1,
        processingToken: null,
        leaseUntil: null,
      });
      expect(
        await prisma.enterpriseImportRowResult.count({
          where: { batchId: preview.batchId },
        }),
      ).toBe(0);
      expect(JSON.stringify(batch.errorSummary)).not.toContain(
        "回滚甲有限公司",
      );
    }, 30_000);

    it("单行校验错误只计入失败行，不阻断同批有效企业", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const preview = await previewEnterpriseImport({
        bytes: await workbookBuffer([
          {
            name: "隔离甲有限公司",
            uscc: "91310101MA1RWX1001",
          },
          {
            name: "隔离乙有限公司",
            uscc: "91310101MA1RWX1002",
            establishedAt: "2026-99-99",
          },
          {
            name: "隔离丙有限公司",
            uscc: "91310101MA1RWX1003",
          },
        ]),
        fileName: "企业查询数据导出-错误隔离.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      expect(preview).toMatchObject({
        totalRows: 3,
        insertedRows: 2,
        failedRows: 1,
      });

      const result = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(result).toMatchObject({
        status: "COMPLETED",
        infrastructureFailure: false,
        totalRows: 3,
        insertedRows: 2,
        failedRows: 1,
      });
      expect(result.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            row: 5,
            reason: "INVALID_DATE",
          }),
        ]),
      );
      expect(JSON.stringify(result)).not.toContain("隔离乙有限公司");
      expect(
        await prisma.enterpriseArchive.count({
          where: {
            unifiedSocialCreditCodeBlind: {
              in: [
                sealEnterpriseUscc("91310101MA1RWX1001").blindIndex,
                sealEnterpriseUscc("91310101MA1RWX1003").blindIndex,
              ],
            },
          },
        }),
      ).toBe(2);
      expect(
        await prisma.enterpriseArchive.count({
          where: {
            unifiedSocialCreditCodeBlind:
              sealEnterpriseUscc("91310101MA1RWX1002").blindIndex,
          },
        }),
      ).toBe(0);
      const rowResults =
        await prisma.enterpriseImportRowResult.findMany({
          where: { batchId: preview.batchId },
          orderBy: { rowNumber: "asc" },
        });
      expect(rowResults.map((row) => row.status)).toEqual([
        "INSERTED",
        "FAILED",
        "INSERTED",
      ]);
      expect(rowResults[1].errorCode).toBe("INVALID_DATE");
    }, 30_000);

    it("确认前复核原文件哈希，源文件变化时拒绝写入", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const bytes = await workbookBuffer([
        {
          name: "哈希保护有限公司",
          uscc: "91310101MA1HPA0001",
        },
      ]);
      const preview = await previewEnterpriseImport({
        bytes,
        fileName: "企业查询数据导出-哈希.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      const batch = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
        select: { storagePath: true },
      });
      await appendFile(path.join(importRoot, batch.storagePath), Buffer.from([0]));

      const result = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(result.status).toBe("FAILED");
      expect(result.infrastructureFailure).toBe(true);
      expect(result.failedRows).toBe(0);
      expect(result.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ reason: "SOURCE_FILE_INVALID" }),
        ]),
      );
      expect(
        await prisma.enterpriseArchive.count({
          where: {
            unifiedSocialCreditCodeBlind:
              sealEnterpriseUscc("91310101MA1HPA0001").blindIndex,
          },
        }),
      ).toBe(0);
      await writeFile(
        path.join(importRoot, batch.storagePath),
        bytes,
        { mode: 0o600 },
      );
      const retried = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(retried).toMatchObject({
        status: "COMPLETED",
        infrastructureFailure: false,
        insertedRows: 1,
        failedRows: 0,
      });
      const retriedBatch =
        await prisma.enterpriseImportBatch.findUniqueOrThrow({
          where: { id: preview.batchId },
        });
      expect(retriedBatch).toMatchObject({
        status: "COMPLETED",
        attempt: 2,
        insertedRows: 1,
        processingToken: null,
        leaseUntil: null,
      });
    }, 30_000);

    it("并发确认同一批次时状态条件更新只允许一个执行者", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const preview = await previewEnterpriseImport({
        bytes: await workbookBuffer([
          {
            name: "并发甲有限公司",
            uscc: "91310101MA1CQNC001",
          },
          {
            name: "并发乙有限公司",
            uscc: "91310101MA1CQNC002",
          },
        ]),
        fileName: "企业查询数据导出-并发.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);

      const attempts = await Promise.allSettled([
        applyEnterpriseImport({
          batchId: preview.batchId,
          importRoot,
          tempDirectory: importRoot,
        }),
        applyEnterpriseImport({
          batchId: preview.batchId,
          importRoot,
          tempDirectory: importRoot,
        }),
      ]);
      const fulfilled = attempts.filter(
        (attempt): attempt is PromiseFulfilledResult<
          Awaited<ReturnType<typeof applyEnterpriseImport>>
        > => attempt.status === "fulfilled",
      );
      expect(
        fulfilled.filter((attempt) => attempt.value.reused === false),
      ).toHaveLength(1);
      expect(fulfilled[0].value.status).toBe("COMPLETED");
      for (const attempt of attempts) {
        if (attempt.status === "rejected") {
          expect(String(attempt.reason)).toContain("正在处理中");
        }
      }

      const batch = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
      });
      expect(batch).toMatchObject({
        status: "COMPLETED",
        attempt: 1,
        processingToken: null,
        leaseUntil: null,
        totalRows: 2,
        insertedRows: 2,
        updatedRows: 0,
      });
      expect(
        await prisma.enterpriseArchive.count({
          where: {
            unifiedSocialCreditCodeBlind: {
              in: [
                sealEnterpriseUscc("91310101MA1CQNC001").blindIndex,
                sealEnterpriseUscc("91310101MA1CQNC002").blindIndex,
              ],
            },
          },
        }),
      ).toBe(2);
    }, 30_000);

    it("501 行跨两个 500 行批次并完整落逐行结果", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const rows = boundaryRows(501);
      const preview = await previewEnterpriseImport({
        bytes: await workbookBuffer(rows),
        fileName: "企业查询数据导出-501行.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      expect(preview).toMatchObject({
        totalRows: 501,
        insertedRows: 501,
        failedRows: 0,
      });

      const result = await applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
      });
      expect(result).toMatchObject({
        status: "COMPLETED",
        infrastructureFailure: false,
        totalRows: 501,
        insertedRows: 501,
        failedRows: 0,
      });
      expect(
        await prisma.enterpriseImportRowResult.count({
          where: { batchId: preview.batchId, status: "INSERTED" },
        }),
      ).toBe(501);
      const batch = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
      });
      expect(batch).toMatchObject({
        status: "COMPLETED",
        attempt: 1,
        processingToken: null,
        leaseUntil: null,
        insertedRows: 501,
      });
    }, 180_000);

    it("旧 worker token 在新 worker 接管后不能续租或提交", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const preview = await previewEnterpriseImport({
        bytes: await workbookBuffer([
          {
            name: "接管甲有限公司",
            uscc: "91310101MA1TK00001",
          },
          {
            name: "接管乙有限公司",
            uscc: "91310101MA1TK00002",
          },
        ]),
        fileName: "企业查询数据导出-接管竞争.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      const oldClaim = await claimEnterpriseImportBatch({
        batchId: preview.batchId,
        now: new Date("2026-12-03T12:00:00.000Z"),
        leaseDurationMs: 60_000,
      });
      expect(oldClaim.processingToken).toBeTruthy();
      await prisma.enterpriseImportBatch.update({
        where: { id: preview.batchId },
        data: {
          leaseUntil: new Date("2026-12-03T11:59:00.000Z"),
        },
      });

      const newWorkerClaimed = deferred();
      const releaseNewWorker = deferred();
      const takeoverPromise = applyEnterpriseImport({
        batchId: preview.batchId,
        importRoot,
        tempDirectory: importRoot,
        now: new Date("2026-12-03T12:05:00.000Z"),
        leaseDurationMs: 60_000,
        hooks: {
          afterClaim: async () => {
            newWorkerClaimed.resolve();
            await releaseNewWorker.promise;
          },
        },
      });
      await waitFor(newWorkerClaimed.promise, "新 worker 获得租约");

      try {
        await expect(
          renewEnterpriseImportBatchLease({
            batchId: preview.batchId,
            processingToken: oldClaim.processingToken!,
            now: new Date("2026-12-03T12:06:00.000Z"),
            leaseDurationMs: 60_000,
          }),
        ).rejects.toThrow("租约");
        const staleCommit = await prisma.enterpriseImportBatch.updateMany({
          where: {
            id: preview.batchId,
            processingToken: oldClaim.processingToken!,
            status: "RUNNING",
          },
          data: { status: "COMPLETED" },
        });
        expect(staleCommit.count).toBe(0);
      } finally {
        releaseNewWorker.resolve();
      }
      const takeover = await takeoverPromise;
      expect(takeover).toMatchObject({
        status: "COMPLETED",
        insertedRows: 2,
      });

      const finalBatch =
        await prisma.enterpriseImportBatch.findUniqueOrThrow({
          where: { id: preview.batchId },
        });
      expect(finalBatch).toMatchObject({
        status: "COMPLETED",
        attempt: 2,
        processingToken: null,
      });
      expect(
        await prisma.enterpriseImportRowResult.count({
          where: { batchId: preview.batchId, status: "INSERTED" },
        }),
      ).toBe(2);
    }, 30_000);

    it("janitor 仅删除无批次引用的陈旧最终源文件", async () => {
      const importedById = await createImporter();
      const importRoot = await createImportRoot();
      const orphanContent = Buffer.from("orphan-synthetic-source");
      const orphanHash = sha256(orphanContent);
      const orphanDirectory = path.join(
        importRoot,
        "enterprise-aiqicha",
        "202611",
      );
      const orphanPath = path.join(
        orphanDirectory,
        `${orphanHash}.xlsx`,
      );
      await mkdir(orphanDirectory, { recursive: true, mode: 0o700 });
      await writeFile(orphanPath, orphanContent, { mode: 0o600 });
      const old = new Date("2026-11-01T00:00:00.000Z");
      await utimes(orphanPath, old, old);

      const preview = await previewEnterpriseImport({
        bytes: await workbookBuffer([
          {
            name: "Janitor保留有限公司",
            uscc: "91310101MA1JAN0001",
          },
        ]),
        fileName: "企业查询数据导出-janitor.xlsx",
        mimeType: XLSX_MIME,
        importedById,
        importRoot,
        tempDirectory: importRoot,
      });
      createdBatchIds.push(preview.batchId);
      const referenced = await prisma.enterpriseImportBatch.findUniqueOrThrow({
        where: { id: preview.batchId },
        select: { storagePath: true },
      });
      const referencedPath = path.join(importRoot, referenced.storagePath);
      await utimes(referencedPath, old, old);

      const result = await cleanupStaleEnterpriseImports({
        importRoot,
        db: prisma,
        now: new Date("2026-12-03T12:00:00.000Z"),
        staleWorkMs: 60_000,
        staleSourceMs: 60_000,
        logger: { warn: () => undefined },
      });
      expect(result.deletedSourceFiles).toBe(1);
      await expect(stat(orphanPath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(stat(referencedPath)).resolves.toBeDefined();
    }, 30_000);
  },
);

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
