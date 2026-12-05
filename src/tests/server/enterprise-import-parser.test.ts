// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  symlink,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { deflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import PizZip from "pizzip";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AIQICHA_COLUMN_COUNT,
  AIQICHA_HEADERS,
  AIQICHA_HEADER_ROW,
} from "@/server/enterprise/import-schema";
import {
  AiqichaImportError,
  parseAiqichaWorkbook,
  parseAiqichaWorkbookBatches,
} from "@/server/enterprise/parser";

const EXPECTED_HEADERS = [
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
  registeredCapital: 3,
  paidCapital: 4,
  establishedAt: 5,
  approvedAt: 6,
  businessTerm: 7,
  province: 8,
  city: 9,
  district: 10,
  phone: 11,
  morePhones: 12,
  email: 13,
  moreEmails: 14,
  uscc: 15,
  taxpayerId: 16,
  registrationNumber: 17,
  organizationCode: 18,
  insuredCount: 19,
  enterpriseType: 20,
  industry: 21,
  formerNames: 22,
  registeredAddress: 23,
  annualReportAddress: 24,
  website: 25,
  businessScope: 26,
} as const;

const FAKE_USCC = "91310101MA1FL00001";
const SECOND_FAKE_USCC = "91310101MA1FL00002";
const PRIVATE_WORKSPACE_ROOT = ".lawlink-aiqicha-root";
const WORKSPACE_MARKER = ".lawlink-aiqicha-workspace.json";
const ABANDONED_SIDECAR =
  ".lawlink-aiqicha-workspace.abandoned.json";
const MIN_STALE_WORKSPACE_MS = 60 * 60 * 1000;
const tempDirectories: string[] = [];

interface RawZipEntry {
  name: string;
  data?: Buffer;
  directory?: boolean;
  centralCompressedSize?: number;
  centralUncompressedSize?: number;
  externalFileAttributes?: number;
}

function makeRow(values: Partial<Record<number, unknown>> = {}): unknown[] {
  return Array.from({ length: AIQICHA_COLUMN_COUNT }, (_, index) =>
    Object.prototype.hasOwnProperty.call(values, index) ? values[index] : null,
  );
}

async function workbookBuffer(options: {
  headers?: readonly unknown[];
  rows?: readonly unknown[][];
  extraHeaderValue?: string;
  preludeRows?: readonly unknown[][];
} = {}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("公司查询导出数据");
  const preludeRows = options.preludeRows ?? [
    ["企业查询导出数据"],
    ["导出说明"],
  ];
  for (const row of preludeRows) sheet.addRow(row);

  const headers = [...(options.headers ?? EXPECTED_HEADERS)];
  if (options.extraHeaderValue) headers.push(options.extraHeaderValue);
  sheet.addRow(headers);

  for (const row of options.rows ?? []) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function zipBuffer(files: Record<string, string | Buffer>): Buffer {
  const zip = new PizZip();
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

function zipEntriesFromBuffer(buffer: Buffer): RawZipEntry[] {
  const zip = new PizZip(buffer);
  return Object.entries(zip.files).map(([name, entry]) => ({
    name,
    directory: entry.dir,
    data: entry.dir ? Buffer.alloc(0) : Buffer.from(entry.asNodeBuffer()),
  }));
}

function rawZipBuffer(entries: readonly RawZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const fileName = Buffer.from(entry.name, "utf8");
    const data = entry.data ?? Buffer.alloc(0);
    const isDirectory = entry.directory ?? entry.name.endsWith("/");
    const method = isDirectory ? 0 : 8;
    const compressed = isDirectory ? data : deflateRawSync(data);
    const centralCompressedSize =
      entry.centralCompressedSize ?? compressed.length;
    const centralUncompressedSize =
      entry.centralUncompressedSize ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, fileName, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(centralCompressedSize, 20);
    central.writeUInt32LE(centralUncompressedSize, 24);
    central.writeUInt16LE(fileName.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(
      entry.externalFileAttributes ?? (isDirectory ? 0x10 : 0),
      38,
    );
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, fileName);

    localOffset += local.length + fileName.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

function mutateZipEntry(
  buffer: Buffer,
  entryName: string,
  mutate: (content: string) => string,
): Buffer {
  const entries = zipEntriesFromBuffer(buffer);
  const entry = entries.find((item) => item.name === entryName);
  if (!entry) throw new Error(`synthetic zip entry missing: ${entryName}`);
  entry.data = Buffer.from(mutate(entry.data?.toString("utf8") ?? ""), "utf8");
  return rawZipBuffer(entries);
}

function validRow(overrides: Partial<Record<number, unknown>> = {}): unknown[] {
  return makeRow({
    [COLUMN.name]: "测试科技有限公司",
    [COLUMN.status]: "在业",
    [COLUMN.uscc]: FAKE_USCC,
    ...overrides,
  });
}

function workspaceMarker(
  workspaceId: string,
  pid: number,
  createdAt: Date,
  options: {
    state?: "ACTIVE" | "ABANDONED";
    processToken?: string;
    updatedAt?: Date;
    abandonedAt?: Date | null;
  } = {},
): string {
  const updatedAt = options.updatedAt ?? createdAt;
  return JSON.stringify({
    workspaceId,
    pid,
    state: options.state ?? "ACTIVE",
    processToken: options.processToken ?? "old-process-token",
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    abandonedAt:
      options.state === "ABANDONED"
        ? (options.abandonedAt ?? updatedAt).toISOString()
        : null,
  });
}

async function preparePrivateWorkspaceRoot(root: string): Promise<string> {
  const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
  await mkdir(privateRoot, { recursive: true, mode: 0o700 });
  return privateRoot;
}

async function createMarkedWorkspace(
  root: string,
  name: string,
  marker: string,
): Promise<string> {
  const privateRoot = await preparePrivateWorkspaceRoot(root);
  const workspacePath = path.join(privateRoot, name);
  await mkdir(workspacePath, { mode: 0o700 });
  await writeFile(
    path.join(workspacePath, WORKSPACE_MARKER),
    marker,
    { encoding: "utf8", mode: 0o600 },
  );
  return workspacePath;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("爱企查固定导入表头", () => {
  it("固定为第 3 行的 27 列且顺序与名称准确", () => {
    expect(AIQICHA_HEADER_ROW).toBe(3);
    expect(AIQICHA_COLUMN_COUNT).toBe(27);
    expect(AIQICHA_HEADERS).toEqual(EXPECTED_HEADERS);
  });
});

describe("parseAiqichaWorkbook", () => {
  it("解析完整的 27 列企业数据并归一化资本、日期、联系方式和多值字段", async () => {
    const buffer = await workbookBuffer({
      rows: [
        makeRow({
          [COLUMN.name]: " 测试科技有限公司 ",
          [COLUMN.status]: "在业",
          [COLUMN.legalRepresentative]: "测试法人",
          [COLUMN.registeredCapital]: "1,000万(美元)",
          [COLUMN.paidCapital]: "100万元",
          [COLUMN.establishedAt]: "2020-01-02",
          [COLUMN.approvedAt]: "2025-01-02",
          [COLUMN.businessTerm]: "长期",
          [COLUMN.province]: "广东省",
          [COLUMN.city]: "深圳市",
          [COLUMN.district]: "南山区",
          [COLUMN.phone]: "138 0000 0000",
          [COLUMN.morePhones]: "0755-12345678,13800000001",
          [COLUMN.email]: "sales@example.test",
          [COLUMN.moreEmails]:
            "legal@example.test；sales@example.test",
          [COLUMN.uscc]: FAKE_USCC,
          [COLUMN.taxpayerId]: "91310101MA1FL00001",
          [COLUMN.registrationNumber]: "310101000000001",
          [COLUMN.organizationCode]: "MA1FL0000",
          [COLUMN.insuredCount]: "1,024",
          [COLUMN.enterpriseType]: "有限责任公司",
          [COLUMN.industry]: "科技推广和应用服务业",
          [COLUMN.formerNames]:
            "旧测试科技有限公司；测试集团",
          [COLUMN.registeredAddress]: "测试路 1 号",
          [COLUMN.annualReportAddress]: "测试路 2 号",
          [COLUMN.website]: "https://example.test",
          [COLUMN.businessScope]: "技术开发；技术咨询。",
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.totalRows).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toEqual(
      expect.objectContaining({
        sourceRow: 4,
        name: "测试科技有限公司",
        normalizedName: "测试科技有限公司",
        registrationStatus: "在业",
        legalRepresentative: "测试法人",
        normalizedLegalRepresentative: "测试法人",
        registeredCapitalRaw: "1,000万(美元)",
        registeredCapitalAmount: "1000",
        registeredCapitalUnit: "万",
        registeredCapitalCurrency: "USD",
        paidCapitalRaw: "100万元",
        paidCapitalAmount: "100",
        paidCapitalUnit: "万",
        paidCapitalCurrency: "CNY",
        establishedAt: new Date("2020-01-02T00:00:00.000Z"),
        approvedAt: new Date("2025-01-02T00:00:00.000Z"),
        businessTermRaw: "长期",
        province: "广东省",
        city: "深圳市",
        district: "南山区",
        primaryPhone: "13800000000",
        morePhones: ["075512345678", "13800000001"],
        phones: ["13800000000", "075512345678", "13800000001"],
        primaryEmail: "sales@example.test",
        moreEmails: ["legal@example.test"],
        emails: ["sales@example.test", "legal@example.test"],
        unifiedSocialCreditCode: FAKE_USCC,
        taxpayerId: "91310101MA1FL00001",
        registrationNumber: "310101000000001",
        organizationCode: "MA1FL0000",
        insuredCount: 1024,
        enterpriseType: "有限责任公司",
        industry: "科技推广和应用服务业",
        formerNames: ["旧测试科技有限公司", "测试集团"],
        registeredAddress: "测试路 1 号",
        annualReportAddress: "测试路 2 号",
        website: "https://example.test",
        businessScope: "技术开发;技术咨询。",
      }),
    );
    expect(result.validUsccRows).toBe(1);
    expect(result.invalidUsccRows).toBe(0);
    expect(result.missingPhoneRows).toBe(0);
    expect(result.validDateValues).toBe(2);
  });

  it("跳过标题、说明和空白行，只统计数据内容行并保留源行号", async () => {
    const buffer = await workbookBuffer({
      rows: [
        makeRow(),
        validRow({ [COLUMN.name]: "第一测试科技有限公司" }),
        makeRow({ [COLUMN.phone]: "13800000002" }),
        validRow({
          [COLUMN.name]: "第二测试科技有限公司",
          [COLUMN.uscc]: SECOND_FAKE_USCC,
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.totalRows).toBe(3);
    expect(result.rows.map((row) => row.sourceRow)).toEqual([5, 6, 7]);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: 6,
          column: 1,
          header: "企业名称",
          reason: "MISSING_NAME",
        }),
      ]),
    );
  });

  it("严格拒绝表头名称、顺序或额外列不一致的工作簿", async () => {
    const wrongOrder = [...EXPECTED_HEADERS];
    [wrongOrder[0], wrongOrder[1]] = [wrongOrder[1], wrongOrder[0]];

    await expect(
      parseAiqichaWorkbook(await workbookBuffer({ headers: wrongOrder })),
    ).rejects.toMatchObject({
      name: "AiqichaImportError",
      code: "INVALID_HEADER",
    });

    await expect(
      parseAiqichaWorkbook(
        await workbookBuffer({ extraHeaderValue: "额外列" }),
      ),
    ).rejects.toMatchObject({
      name: "AiqichaImportError",
      code: "INVALID_HEADER",
    });
  });

  it("记录非法行与字段错误但继续解析后续有效行，错误对象不包含 PII", async () => {
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const privateName = "私密测试企业名称";
    const privateLegalRepresentative = "私密测试法人";
    const privatePhone = "非法私密电话";
    const privateEmail = "非法私密邮箱";
    const privateAddress = "私密测试地址";

    const buffer = await workbookBuffer({
      rows: [
        makeRow({
          [COLUMN.name]: privateName,
          [COLUMN.legalRepresentative]: privateLegalRepresentative,
          [COLUMN.phone]: privatePhone,
          [COLUMN.email]: privateEmail,
          [COLUMN.uscc]: "PRIVATE-INVALID-USCC",
          [COLUMN.establishedAt]: "2026-13-50",
          [COLUMN.insuredCount]: "不是数字",
          [COLUMN.registeredAddress]: privateAddress,
        }),
        validRow({
          [COLUMN.name]: "后续测试科技有限公司",
          [COLUMN.uscc]: SECOND_FAKE_USCC,
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.rows).toHaveLength(2);
    expect(result.rows[1]).toMatchObject({
      sourceRow: 5,
      name: "后续测试科技有限公司",
      unifiedSocialCreditCode: SECOND_FAKE_USCC,
    });
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: 4,
          column: 16,
          header: "统一社会信用代码",
          reason: "INVALID_USCC",
        }),
        expect.objectContaining({
          row: 4,
          column: 6,
          header: "成立日期",
          reason: "INVALID_DATE",
        }),
        expect.objectContaining({
          row: 4,
          column: 20,
          header: "参保人数",
          reason: "INVALID_INSURED_COUNT",
        }),
        expect.objectContaining({
          row: 4,
          column: 12,
          header: "电话",
          reason: "INVALID_PHONE",
        }),
        expect.objectContaining({
          row: 4,
          column: 14,
          header: "邮箱",
          reason: "INVALID_EMAIL",
        }),
      ]),
    );

    const serializedErrors = JSON.stringify(result.errors);
    for (const privateValue of [
      privateName,
      privateLegalRepresentative,
      privatePhone,
      privateEmail,
      privateAddress,
      "PRIVATE-INVALID-USCC",
    ]) {
      expect(serializedErrors).not.toContain(privateValue);
    }
    for (const error of result.errors) {
      expect(Object.keys(error).sort()).toEqual([
        "column",
        "header",
        "reason",
        "row",
      ]);
    }
    expect(consoleLog).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("占位符转为 null，非法资本只保留安全原始文本并记录原因", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({
          [COLUMN.legalRepresentative]: "-",
          [COLUMN.paidCapital]: "暂无",
          [COLUMN.registeredCapital]: "面议",
          [COLUMN.approvedAt]: "/",
          [COLUMN.morePhones]: "-",
          [COLUMN.moreEmails]: "-",
          [COLUMN.formerNames]: "无",
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);
    const row = result.rows[0];

    expect(row.legalRepresentative).toBeNull();
    expect(row.normalizedLegalRepresentative).toBeNull();
    expect(row.paidCapitalRaw).toBeNull();
    expect(row.paidCapitalAmount).toBeNull();
    expect(row.registeredCapitalRaw).toBe("面议");
    expect(row.registeredCapitalAmount).toBeNull();
    expect(row.approvedAt).toBeNull();
    expect(row.morePhones).toEqual([]);
    expect(row.moreEmails).toEqual([]);
    expect(row.formerNames).toEqual([]);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: 4,
          column: 4,
          reason: "INVALID_CAPITAL",
        }),
      ]),
    );
  });

  it("把常见中文数字参保人数解析为整数", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({
          [COLUMN.name]: "中文参保一测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00061",
          [COLUMN.insuredCount]: "一人",
        }),
        validRow({
          [COLUMN.name]: "中文参保十二测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00062",
          [COLUMN.insuredCount]: "十二人",
        }),
        validRow({
          [COLUMN.name]: "中文参保百人测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00063",
          [COLUMN.insuredCount]: "一百零二人",
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.rows.map((row) => row.insuredCount)).toEqual([1, 12, 102]);
    expect(result.errors).toEqual([]);
  });

  it("保留重复 USCC 的两行并仅报告后续重复源行，交由导入器分类", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({ [COLUMN.name]: "重复甲测试有限公司" }),
        validRow({
          [COLUMN.name]: "重复乙测试有限公司",
          [COLUMN.uscc]: " 91-310101-ma1fl00001 ",
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.rows.map((row) => row.sourceRow)).toEqual([4, 5]);
    expect(result.rows.map((row) => row.unifiedSocialCreditCode)).toEqual([
      FAKE_USCC,
      FAKE_USCC,
    ]);
    expect(result.duplicateUsccRows).toEqual([5]);
    expect(result.errors).toEqual([]);
  });

  it("把 USCC 统一返回为规范化 18 位值，非法值返回 null", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({ [COLUMN.uscc]: " 91-310101-ma1fl00001 " }),
        validRow({
          [COLUMN.name]: "非法 USCC 测试有限公司",
          [COLUMN.uscc]: "PRIVATE-INVALID-USCC",
        }),
      ],
    });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.rows[0].unifiedSocialCreditCode).toBe(FAKE_USCC);
    expect(result.rows[1].unifiedSocialCreditCode).toBeNull();
  });

  it("按指定批大小 yield 数据行批次", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({
          [COLUMN.name]: "批次一测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00011",
        }),
        validRow({
          [COLUMN.name]: "批次二测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00012",
        }),
        validRow({
          [COLUMN.name]: "批次三测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00013",
        }),
      ],
    });

    const batches = [];
    for await (const batch of parseAiqichaWorkbookBatches(buffer, {
      batchSize: 2,
    })) {
      batches.push(batch);
    }

    expect(batches.map((batch) => batch.rows.map((row) => row.sourceRow))).toEqual([
      [4, 5],
      [6],
    ]);
  });

  it("拒绝 xls、csv、非 ZIP 内容和 OLE 伪装为 xlsx 的文件", async () => {
    const validBuffer = await workbookBuffer({ rows: [validRow()] });
    const csvBuffer = Buffer.from("企业名称,经营状态\n测试,在业\n", "utf8");
    const oleBuffer = Buffer.from([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
    ]);

    await expect(
      parseAiqichaWorkbook(validBuffer, { fileName: "data.xls" }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });
    await expect(
      parseAiqichaWorkbook(validBuffer, { fileName: "data.csv" }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });
    await expect(
      parseAiqichaWorkbook(csvBuffer, { fileName: "data.xlsx" }),
    ).rejects.toMatchObject({ code: "INVALID_FILE_TYPE" });
    await expect(
      parseAiqichaWorkbook(oleBuffer, { fileName: "data.xlsx" }),
    ).rejects.toMatchObject({ code: "INVALID_FILE_TYPE" });
  });

  it("拒绝 DOCX 和普通 ZIP 伪装为 xlsx", async () => {
    const docxLike = zipBuffer({
      "[Content_Types].xml":
        '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      "_rels/.rels": "<Relationships/>",
      "word/document.xml": "<document>synthetic</document>",
      "xl/workbook.xml": "<workbook/>",
    });
    const ordinaryZip = zipBuffer({
      "notes.txt": "synthetic",
      "assets/data.bin": Buffer.from([1, 2, 3]),
    });

    await expect(
      parseAiqichaWorkbook(docxLike, { fileName: "renamed.xlsx" }),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
    await expect(
      parseAiqichaWorkbook(ordinaryZip, { fileName: "renamed.xlsx" }),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("第 28 列或更远存在内容时返回行错误并计入失败行", async () => {
    const row = validRow();
    row[27] = "UNEXPECTED-SYNTHETIC-VALUE";
    const buffer = await workbookBuffer({ rows: [row] });

    const result = await parseAiqichaWorkbook(buffer);

    expect(result.rows).toHaveLength(1);
    expect(result.errors).toContainEqual({
      row: 4,
      column: 28,
      header: null,
      reason: "UNEXPECTED_COLUMN_DATA",
    });
    expect(result.failedRows).toBe(1);
  });

  it("表头必须严格位于第 3 行，表头下移到第 4 行时拒绝", async () => {
    const buffer = await workbookBuffer({
      preludeRows: [
        ["企业查询导出数据"],
        ["导出说明"],
        [null],
      ],
      rows: [validRow()],
    });

    await expect(parseAiqichaWorkbook(buffer)).rejects.toMatchObject({
      code: "INVALID_HEADER",
    });
  });

  it("表头列下移或第 3 行为空时同样拒绝", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("公司查询导出数据");
    sheet.addRow(["企业查询导出数据"]);
    sheet.addRow(["导出说明"]);
    sheet.addRow([]);
    sheet.getCell("A4").value = EXPECTED_HEADERS[0];
    for (let index = 1; index < EXPECTED_HEADERS.length; index += 1) {
      sheet.getCell(4, index + 1).value = EXPECTED_HEADERS[index];
    }
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    await expect(parseAiqichaWorkbook(buffer)).rejects.toMatchObject({
      code: "INVALID_HEADER",
    });
  });

  it("有界读取 stream 并执行签名与结构预检", async () => {
    const validBuffer = await workbookBuffer({ rows: [validRow()] });
    const stream = Readable.from([
      validBuffer.subarray(0, 11),
      validBuffer.subarray(11),
    ]);

    const result = await parseAiqichaWorkbook(stream, {
      fileName: "stream-synthetic.xlsx",
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].unifiedSocialCreditCode).toBe(FAKE_USCC);
  });

  it("stream 缺少文件名或签名错误时拒绝，且不能绕过结构预检", async () => {
    await expect(
      parseAiqichaWorkbook(Readable.from([Buffer.from("not-a-zip")])),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });

    await expect(
      parseAiqichaWorkbook(Readable.from([Buffer.from("not-a-zip")]), {
        fileName: "renamed.xlsx",
      }),
    ).rejects.toMatchObject({ code: "INVALID_FILE_TYPE" });

    await expect(
      parseAiqichaWorkbook(
        Readable.from([zipBuffer({ "notes.txt": "synthetic" })]),
        { fileName: "ordinary.xlsx" },
      ),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("拒绝无效 MIME 类型", async () => {
    const buffer = await workbookBuffer({ rows: [validRow()] });

    await expect(
      parseAiqichaWorkbook(buffer, {
        fileName: "synthetic.xlsx",
        mimeType: "application/pdf",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MIME_TYPE" });
  });

  it("限制压缩文件大小、entry 数、单 entry 和总解压大小", async () => {
    const buffer = await workbookBuffer({ rows: [validRow()] });

    await expect(
      parseAiqichaWorkbook(buffer, {
        limits: { maxCompressedBytes: buffer.length - 1 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(
      parseAiqichaWorkbook(buffer, {
        limits: { maxEntries: 2 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(
      parseAiqichaWorkbook(buffer, {
        limits: { maxEntryUncompressedBytes: 128 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(
      parseAiqichaWorkbook(buffer, {
        limits: { maxTotalUncompressedBytes: 128 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
  });

  it("拒绝超过压缩比限制的工作簿", async () => {
    const buffer = await workbookBuffer({ rows: [validRow()] });

    await expect(
      parseAiqichaWorkbook(buffer, {
        limits: { maxCompressionRatio: 1 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
  });

  it("拒绝超长单元格、超过最大行/列和收集行数限制", async () => {
    const longCell = validRow({
      [COLUMN.name]: `合成${"长".repeat(200)}有限公司`,
    });
    const wideRow = validRow();
    wideRow.length = 32;
    wideRow[30] = "synthetic-column";
    const threeRows = await workbookBuffer({
      rows: [
        validRow({
          [COLUMN.name]: "限制一测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00041",
        }),
        validRow({
          [COLUMN.name]: "限制二测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00042",
        }),
        validRow({
          [COLUMN.name]: "限制三测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00043",
        }),
      ],
    });

    await expect(
      parseAiqichaWorkbook(await workbookBuffer({ rows: [longCell] }), {
        limits: { maxCellCharacters: 50 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(
      parseAiqichaWorkbook(await workbookBuffer({ rows: [wideRow] }), {
        limits: { maxColumns: 29 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(
      parseAiqichaWorkbook(threeRows, { limits: { maxRows: 5 } }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(
      parseAiqichaWorkbook(threeRows, { limits: { maxCollectedRows: 1 } }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
  });

  it("重复读取同一安全重封装工作簿保持确定性", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({
          [COLUMN.name]: "确定性测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00051",
        }),
      ],
    });

    for (let iteration = 0; iteration < 12; iteration += 1) {
      const result = await parseAiqichaWorkbook(buffer);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].sourceRow).toBe(4);
      expect(result.rows[0].unifiedSocialCreditCode).toBe(
        "91310101MA1FL00051",
      );
    }
  });

  it("支持从 .xlsx 路径流式读取而不是读取整个工作簿到内存", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "lawlink-aiqicha-"));
    tempDirectories.push(directory);
    const filePath = path.join(directory, "synthetic-aiqicha.xlsx");
    await writeFile(
      filePath,
      await workbookBuffer({
        rows: [
          validRow({
            [COLUMN.name]: "路径测试科技有限公司",
            [COLUMN.uscc]: "91310101MA1FL00021",
          }),
        ],
      }),
    );

    const result = await parseAiqichaWorkbook(filePath);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      sourceRow: 4,
      name: "路径测试科技有限公司",
    });
  });

  it("以稳定且不带原始内容的错误类型报告表头问题", async () => {
    const wrongHeaders: string[] = [...EXPECTED_HEADERS];
    wrongHeaders[26] = "私密错误表头";

    let caught: unknown;
    try {
      await parseAiqichaWorkbook(
        await workbookBuffer({ headers: wrongHeaders }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AiqichaImportError);
    expect(caught).toMatchObject({ code: "INVALID_HEADER" });
    expect(String(caught)).not.toContain("私密错误表头");
  });

  it("不信任 central directory 声明大小，按实际解压输出立即拒绝", async () => {
    const workspaceRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-bomb-cleanup-"),
    );
    tempDirectories.push(workspaceRoot);
    const base = await workbookBuffer({ rows: [validRow()] });
    const entries = zipEntriesFromBuffer(base);
    entries.push({
      name: "xl/media/synthetic-forged.bin",
      data: Buffer.alloc(2 * 1024 * 1024, 0x41),
      centralUncompressedSize: 16,
    });

    await expect(
      parseAiqichaWorkbook(rawZipBuffer(entries), {
        limits: {
          maxEntryUncompressedBytes: 64 * 1024,
          maxTotalUncompressedBytes: 4 * 1024 * 1024,
          maxCompressionRatio: 1_000_000_000,
        },
        tempDirectory: workspaceRoot,
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(readdir(workspaceRoot)).resolves.toEqual([
      PRIVATE_WORKSPACE_ROOT,
    ]);
    await expect(
      readdir(path.join(workspaceRoot, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toEqual([]);
  });

  it("高压缩载荷即使中央目录尺寸真实也在实际输出超限时拒绝", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const entries = zipEntriesFromBuffer(base);
    entries.push({
      name: "xl/media/synthetic-repetitive.bin",
      data: Buffer.alloc(2 * 1024 * 1024, 0x42),
    });

    await expect(
      parseAiqichaWorkbook(rawZipBuffer(entries), {
        limits: {
          maxEntryUncompressedBytes: 64 * 1024,
          maxTotalUncompressedBytes: 4 * 1024 * 1024,
          maxCompressionRatio: 1_000_000_000,
        },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
  });

  it("拒绝重复 ZIP entry 名称", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const entries = zipEntriesFromBuffer(base);
    const duplicate = entries.find(
      (entry) => entry.name === "docProps/core.xml",
    );
    expect(duplicate).toBeDefined();
    entries.push({ ...duplicate! });

    await expect(
      parseAiqichaWorkbook(rawZipBuffer(entries)),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("entry 数量限制包含目录条目", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const entries = zipEntriesFromBuffer(base);
    for (let index = 0; index < 20; index += 1) {
      entries.push({
        name: `synthetic-directory-${index}/`,
        directory: true,
      });
    }

    await expect(
      parseAiqichaWorkbook(rawZipBuffer(entries), {
        limits: { maxEntries: entries.length - 5 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
  });

  it("拒绝 ZIP 路径穿越条目，即使不会按名称落盘", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const entries = zipEntriesFromBuffer(base);
    entries.push({
      name: "../outside-synthetic.xml",
      data: Buffer.from("<outside/>", "utf8"),
    });

    await expect(
      parseAiqichaWorkbook(rawZipBuffer(entries)),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it.each([
    ["Unix symlink", 0o120777],
    ["FIFO special file", 0o010644],
  ])("拒绝 %s ZIP entry mode", async (_label, mode) => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const entries = zipEntriesFromBuffer(base);
    entries.push({
      name: `xl/media/${mode.toString(8)}-synthetic.bin`,
      data: Buffer.from("../synthetic-target", "utf8"),
      externalFileAttributes: (mode << 16) >>> 0,
    });

    await expect(
      parseAiqichaWorkbook(rawZipBuffer(entries)),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("通过 workbook.xml.rels 解析真实工作表关系并拒绝错配", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const mismatched = mutateZipEntry(
      base,
      "xl/_rels/workbook.xml.rels",
      (xml) =>
        xml.replace(
          /Target="worksheets\/sheet1\.xml"/,
          'Target="worksheets/missing-synthetic.xml"',
        ),
    );

    await expect(
      parseAiqichaWorkbook(mismatched),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("要求第一张工作表名称固定为“公司查询导出数据”", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const renamed = mutateZipEntry(base, "xl/workbook.xml", (xml) =>
      xml.replace(
        'name="公司查询导出数据"',
        'name="错误合成工作表名称"',
      ),
    );

    await expect(
      parseAiqichaWorkbook(renamed),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("校验目标工作表的 OOXML content type", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const wrongContentType = mutateZipEntry(
      base,
      "[Content_Types].xml",
      (xml) =>
        xml.replace(
          /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.worksheet\+xml/g,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml",
        ),
    );

    await expect(
      parseAiqichaWorkbook(wrongContentType),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("忽略注释中的伪 sheet 元素", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const injected = mutateZipEntry(base, "xl/workbook.xml", (xml) =>
      xml.replace(
        "<sheets>",
        '<sheets><!-- <sheet name="错误注释工作表" sheetId="99" r:id="rId99"/> -->',
      ),
    );

    const result = await parseAiqichaWorkbook(injected);
    expect(result.rows).toHaveLength(1);
  });

  it("忽略 CDATA 和 processing instruction 中的伪 sheet 元素", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const injected = mutateZipEntry(base, "xl/workbook.xml", (xml) =>
      xml.replace(
        "<sheets>",
        '<sheets><![CDATA[<sheet name="错误CDATA工作表" sheetId="98" r:id="rId98"/>]]><?synthetic <sheet name="错误PI工作表" sheetId="97" r:id="rId97"/> ?>',
      ),
    );

    const result = await parseAiqichaWorkbook(injected);
    expect(result.rows).toHaveLength(1);
  });

  it("拒绝任何 DOCTYPE/DTD 声明", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const injected = mutateZipEntry(base, "xl/workbook.xml", (xml) =>
      xml.replace(
        /<workbook\b/,
        '<!DOCTYPE workbook [<!ENTITY synthetic "expanded">]><workbook',
      ),
    );

    await expect(
      parseAiqichaWorkbook(injected),
    ).rejects.toMatchObject({ code: "INVALID_XML" });
  });

  it("把未知自定义实体和 RangeError 映射为 INVALID_XML", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const customEntity = mutateZipEntry(base, "xl/workbook.xml", (xml) =>
      xml.replace(
        'name="公司查询导出数据"',
        'name="&synthetic-custom-entity;"',
      ),
    );

    await expect(
      parseAiqichaWorkbook(customEntity),
    ).rejects.toMatchObject({ code: "INVALID_XML" });
  });

  it("按属性 namespace URI 解析不同前缀的 relationship id", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const differentPrefix = mutateZipEntry(
      base,
      "xl/workbook.xml",
      (xml) =>
        xml
          .replace("xmlns:r=", "xmlns:rel=")
          .replaceAll("r:id=", "rel:id="),
    );

    const result = await parseAiqichaWorkbook(differentPrefix);
    expect(result.rows).toHaveLength(1);
  });

  it("忽略错误 namespace 中同名的 sheet 元素", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const namespaceSpoof = mutateZipEntry(
      base,
      "xl/workbook.xml",
      (xml) =>
        xml.replace(
          "<sheets>",
          '<sheets><bad:sheet xmlns:bad="urn:not-spreadsheet" name="错误命名空间工作表" sheetId="96" r:id="rId96"/>',
        ),
    );

    const result = await parseAiqichaWorkbook(namespaceSpoof);
    expect(result.rows).toHaveLength(1);
  });

  it("拒绝重复 relationship ID", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const duplicated = mutateZipEntry(
      base,
      "xl/_rels/workbook.xml.rels",
      (xml) => {
        const relationship = xml.match(
          /<Relationship\b[^>]*Type="[^"]*\/worksheet"[^>]*\/>/,
        )?.[0];
        if (!relationship) throw new Error("synthetic relationship missing");
        return xml.replace(relationship, `${relationship}${relationship}`);
      },
    );

    await expect(
      parseAiqichaWorkbook(duplicated),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("拒绝重复 first sheet/sheetId", async () => {
    const base = await workbookBuffer({ rows: [validRow()] });
    const duplicated = mutateZipEntry(base, "xl/workbook.xml", (xml) => {
      const sheet = xml.match(
        /<sheet\b[^>]*name="公司查询导出数据"[^>]*\/>/,
      )?.[0];
      if (!sheet) throw new Error("synthetic sheet missing");
      return xml.replace(sheet, `${sheet}${sheet}`);
    });

    await expect(
      parseAiqichaWorkbook(duplicated),
    ).rejects.toMatchObject({ code: "INVALID_XLSX_STRUCTURE" });
  });

  it("每行错误数量独立限流，额外列每行仅保留一个错误并统计总数", async () => {
    const invalidRow = validRow({
      [COLUMN.registeredCapital]: "面议",
      [COLUMN.establishedAt]: "2026-13-50",
      [COLUMN.email]: "非法邮箱",
      [COLUMN.insuredCount]: "未知",
    });
    invalidRow.length = 32;
    for (let column = 27; column < 32; column += 1) {
      invalidRow[column] = `synthetic-extra-${column}`;
    }
    const buffer = await workbookBuffer({ rows: [invalidRow] });

    const limited = await parseAiqichaWorkbook(buffer, {
      limits: { maxErrorsPerRow: 2 },
    });
    expect(limited.errors.filter((error) => error.row === 4)).toHaveLength(2);

    const withExtras = await parseAiqichaWorkbook(buffer);
    expect(
      withExtras.errors.filter(
        (error) =>
          error.row === 4 && error.reason === "UNEXPECTED_COLUMN_DATA",
      ),
    ).toHaveLength(1);
    expect(withExtras.unexpectedColumnErrorCount).toBe(5);
  });

  it("达到全局 maxErrors 后立即终止，避免错误放大", async () => {
    const buffer = await workbookBuffer({
      rows: [
        validRow({
          [COLUMN.name]: "错误限流甲测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00071",
          [COLUMN.establishedAt]: "2026-13-50",
          [COLUMN.email]: "非法邮箱甲",
        }),
        validRow({
          [COLUMN.name]: "错误限流乙测试有限公司",
          [COLUMN.uscc]: "91310101MA1FL00072",
          [COLUMN.establishedAt]: "2026-13-50",
          [COLUMN.email]: "非法邮箱乙",
        }),
      ],
    });

    await expect(
      parseAiqichaWorkbook(buffer, { limits: { maxErrors: 2 } }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
  });

  it("工作目录在批读取期间可见安全输入/解压/重封装文件，并在成功后清理", async () => {
    const workspaceRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-observable-"),
    );
    const fixtureRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-large-input-"),
    );
    tempDirectories.push(workspaceRoot);
    tempDirectories.push(fixtureRoot);
    const rows = Array.from({ length: 1_200 }, (_, index) =>
      validRow({
        [COLUMN.name]: `流式观察${index}测试有限公司`,
        [COLUMN.uscc]: `91310101MA1FL${String(index).padStart(5, "0")}`,
        [COLUMN.businessScope]: `${index}-${"合成经营".repeat(80)}`,
      }),
    );
    const buffer = await workbookBuffer({ rows });
    const inputPath = path.join(fixtureRoot, "large-synthetic.xlsx");
    await writeFile(inputPath, buffer);
    const iterator = parseAiqichaWorkbookBatches(inputPath, {
      batchSize: 300,
      tempDirectory: workspaceRoot,
    });

    try {
      const first = await iterator.next();
      expect(first.done).toBe(false);

      const rootEntries = await readdir(workspaceRoot, {
        withFileTypes: true,
      });
      expect(rootEntries).toHaveLength(1);
      expect(rootEntries[0].isDirectory()).toBe(true);
      expect(rootEntries[0].name).toBe(PRIVATE_WORKSPACE_ROOT);
      const privateRoot = path.join(workspaceRoot, rootEntries[0].name);
      const workspaces = await readdir(privateRoot, {
        withFileTypes: true,
      });
      expect(workspaces).toHaveLength(1);
      expect(workspaces[0].isDirectory()).toBe(true);
      const workspacePath = path.join(privateRoot, workspaces[0].name);
      const workspaceEntries = await readdir(workspacePath, {
        recursive: true,
      });
      expect(workspaceEntries).toEqual(
        expect.arrayContaining([
          expect.stringContaining("input.xlsx"),
          expect.stringContaining("safe.xlsx"),
          expect.stringContaining("extracted"),
          expect.stringContaining(WORKSPACE_MARKER),
        ]),
      );
      expect(
        (await stat(path.join(workspacePath, "safe.xlsx"))).size,
      ).toBeGreaterThan(0);

      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
      }
    } finally {
      await iterator.return(undefined);
    }

    await expect(readdir(workspaceRoot)).resolves.toEqual([
      PRIVATE_WORKSPACE_ROOT,
    ]);
    await expect(
      readdir(path.join(workspaceRoot, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toEqual([]);
  });

  it("失败路径同样清理临时工作目录", async () => {
    const workspaceRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-cleanup-"),
    );
    tempDirectories.push(workspaceRoot);
    const shiftedHeader = await workbookBuffer({
      preludeRows: [
        ["企业查询导出数据"],
        ["导出说明"],
        [null],
      ],
      rows: [validRow()],
    });

    await expect(
      parseAiqichaWorkbook(shiftedHeader, {
        tempDirectory: workspaceRoot,
      }),
    ).rejects.toMatchObject({ code: "INVALID_HEADER" });
    await expect(readdir(workspaceRoot)).resolves.toEqual([
      PRIVATE_WORKSPACE_ROOT,
    ]);
    await expect(
      readdir(path.join(workspaceRoot, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toEqual([]);
  });

  it("持续增长的 stream 在 limit+1 时停止并销毁输入", async () => {
    const workspaceRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-growth-"),
    );
    tempDirectories.push(workspaceRoot);
    let generatedBytes = 0;
    const growingInput = new Readable({
      read() {
        if (generatedBytes >= 512 * 1024) {
          this.push(null);
          return;
        }
        generatedBytes += 8 * 1024;
        this.push(Buffer.alloc(8 * 1024, 0x43));
      },
    });

    await expect(
      parseAiqichaWorkbook(growingInput, {
        fileName: "growing-synthetic.xlsx",
        tempDirectory: workspaceRoot,
        limits: { maxCompressedBytes: 32 * 1024 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    expect(growingInput.destroyed).toBe(true);
    await expect(readdir(workspaceRoot)).resolves.toEqual([
      PRIVATE_WORKSPACE_ROOT,
    ]);
    await expect(
      readdir(path.join(workspaceRoot, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toEqual([]);
  });

  it("路径输入使用有界流复制，超限后不继续读取并清理工作目录", async () => {
    const workspaceRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-path-limit-"),
    );
    const fixtureRoot = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-path-source-"),
    );
    tempDirectories.push(workspaceRoot);
    tempDirectories.push(fixtureRoot);
    const validBuffer = await workbookBuffer({ rows: [validRow()] });
    const inputPath = path.join(fixtureRoot, "oversized-synthetic.xlsx");
    await writeFile(
      inputPath,
      Buffer.concat([validBuffer, Buffer.alloc(64 * 1024, 0x44)]),
    );

    await expect(
      parseAiqichaWorkbook(inputPath, {
        tempDirectory: workspaceRoot,
        limits: { maxCompressedBytes: validBuffer.length + 1024 },
      }),
    ).rejects.toMatchObject({ code: "WORKBOOK_LIMIT_EXCEEDED" });
    await expect(readdir(workspaceRoot)).resolves.toEqual([
      PRIVATE_WORKSPACE_ROOT,
    ]);
    await expect(
      readdir(path.join(workspaceRoot, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toEqual([]);
  });

  it("安全模块不公开裸复制/任意路径清理，并提供 workspace handle", async () => {
    const security = await import("@/server/enterprise/import-security");
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    expect(security).not.toHaveProperty("copyBoundedStreamToTemp");
    expect(security).not.toHaveProperty("cleanupAiqichaWorkbook");
    expect(security).toHaveProperty("openAiqichaWorkbook");
    expect(workspaceModule).not.toHaveProperty(
      "runStaleWorkspaceJanitor",
    );
  });

  it("workspace handle 仅清理自身随机目录并保持 close 幂等", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-handle-"),
    );
    tempDirectories.push(root);
    const sibling = path.join(root, "keep-synthetic");
    await writeFile(sibling, "keep", "utf8");
    const security = await import("@/server/enterprise/import-security");
    const openAiqichaWorkbook = (
      security as typeof security & {
        openAiqichaWorkbook?: (
          input: Buffer,
          options: { tempDirectory: string },
        ) => Promise<{
          safeWorkbookPath: string;
          close(): Promise<void>;
        }>;
      }
    ).openAiqichaWorkbook;
    expect(openAiqichaWorkbook).toBeTypeOf("function");
    if (!openAiqichaWorkbook) return;

    const session = await openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      { tempDirectory: root },
    );
    const children = await readdir(root, { withFileTypes: true });
    expect(children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "keep-synthetic" }),
        expect.objectContaining({
          name: PRIVATE_WORKSPACE_ROOT,
        }),
      ]),
    );
    await expect(
      readdir(path.join(root, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toHaveLength(1);
    expect(session.safeWorkbookPath).toContain("safe.xlsx");

    await session.close();
    await expect(session.close()).resolves.toBeUndefined();
    expect(await readdir(root)).toEqual(
      expect.arrayContaining(["keep-synthetic", PRIVATE_WORKSPACE_ROOT]),
    );
    await expect(
      readdir(path.join(root, PRIVATE_WORKSPACE_ROOT)),
    ).resolves.toEqual([]);
  });

  it("使用固定私有应用根目录并创建有效 workspace marker", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-private-root-"),
    );
    tempDirectories.push(root);
    const security = await import("@/server/enterprise/import-security");
    const session = await security.openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      { tempDirectory: root },
    );

    await expect(readdir(root)).resolves.toEqual([PRIVATE_WORKSPACE_ROOT]);
    const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
    const workspaces = await readdir(privateRoot);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatch(/^lawlink-aiqicha-/);
    const marker = JSON.parse(
      await readFile(
        path.join(privateRoot, workspaces[0], WORKSPACE_MARKER),
        "utf8",
      ),
    ) as {
      workspaceId: string;
      pid: number;
      state: string;
      processToken: string;
      createdAt: string;
      updatedAt: string;
      abandonedAt: string | null;
    };
    expect(marker).toMatchObject({
      workspaceId: workspaces[0],
      pid: process.pid,
      state: "ACTIVE",
      abandonedAt: null,
    });
    expect(marker.processToken.length).toBeGreaterThan(10);
    expect(Number.isNaN(Date.parse(marker.createdAt))).toBe(false);
    expect(Number.isNaN(Date.parse(marker.updatedAt))).toBe(false);
    expect(
      (await readdir(path.join(privateRoot, workspaces[0]))).filter((name) =>
        name.endsWith(".tmp"),
      ),
    ).toEqual([]);
    await expect(
      stat(path.join(privateRoot, workspaces[0], ABANDONED_SIDECAR)),
    ).rejects.toMatchObject({ code: "ENOENT" });

    await session.close();
  });

  it("marker 原子写入 fsync 失败时不暴露截断目标并清理 temp", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-atomic-marker-"),
    );
    tempDirectories.push(root);
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    const createAiqichaWorkspace = (
      workspaceModule as typeof workspaceModule & {
        createAiqichaWorkspace?: (
          tempDirectory: string,
          options: {
            dependencies?: { open?: typeof open };
            staleMs: number;
          },
        ) => Promise<unknown>;
      }
    ).createAiqichaWorkspace;
    if (!createAiqichaWorkspace) return;
    const failingOpen: typeof open = (async (
      filePath,
      flags,
      mode,
    ) => {
      const handle = await open(filePath, flags, mode);
      return new Proxy(handle, {
        get(target, property) {
          if (property === "writeFile") {
            return async (data: string | Buffer) => {
              const text = String(data);
              await target.writeFile(text.slice(0, 7));
            };
          }
          if (property === "sync") {
            return async () => {
              throw Object.assign(new Error("synthetic fsync failure"), {
                code: "EIO",
              });
            };
          }
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as typeof open;

    await expect(
      createAiqichaWorkspace(root, {
        staleMs: MIN_STALE_WORKSPACE_MS,
        dependencies: { open: failingOpen },
      }),
    ).rejects.toBeDefined();

    const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
    const entries = await readdir(privateRoot, { recursive: true });
    expect(entries).toEqual([]);
  });

  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    MIN_STALE_WORKSPACE_MS - 1,
    1.5,
  ])("拒绝非法 staleMs=%s", async (staleMs) => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-stale-invalid-"),
    );
    tempDirectories.push(root);

    await expect(
      parseAiqichaWorkbook(await workbookBuffer({ rows: [validRow()] }), {
        tempDirectory: root,
        staleWorkspaceMs: staleMs,
      }),
    ).rejects.toMatchObject({
      code: "INVALID_WORKSPACE_CONFIGURATION",
    });
    await expect(readdir(root)).resolves.toEqual([]);
  });

  it("接受 staleMs 最小一小时边界", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-stale-min-"),
    );
    tempDirectories.push(root);

    const session = await (
      await import("@/server/enterprise/import-security")
    ).openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      {
        tempDirectory: root,
        staleWorkspaceMs: MIN_STALE_WORKSPACE_MS,
      },
    );
    await session.close();
  });

  it("safe ZIP 输出计数流在写入超过 maxBytes 前立即报错", async () => {
    const security = await import("@/server/enterprise/import-security");
    const createByteLimitTransform = (
      security as typeof security & {
        createByteLimitTransform?: (
          maxBytes: number,
          errorFactory: () => Error,
        ) => NodeJS.ReadWriteStream;
      }
    ).createByteLimitTransform;
    expect(createByteLimitTransform).toBeTypeOf("function");
    if (!createByteLimitTransform) return;

    let written = 0;
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        written += Buffer.byteLength(chunk);
        callback();
      },
    });
    await expect(
      pipeline(
        Readable.from([Buffer.alloc(8), Buffer.alloc(1)]),
        createByteLimitTransform(8, () => new Error("synthetic output limit")),
        sink,
      ),
    ).rejects.toThrow("synthetic output limit");
    expect(written).toBeLessThanOrEqual(8);
  });

  it.skipIf(process.platform !== "linux")(
    "Linux 下 workspace/input/safe 文件权限符合安全边界",
    async () => {
      const root = await mkdtemp(
        path.join(tmpdir(), "lawlink-aiqicha-modes-"),
      );
      tempDirectories.push(root);
      const security = await import("@/server/enterprise/import-security");
      const openAiqichaWorkbook = (
        security as typeof security & {
          openAiqichaWorkbook?: (
            input: Buffer,
            options: { tempDirectory: string },
          ) => Promise<{ close(): Promise<void> }>;
        }
      ).openAiqichaWorkbook;
      if (!openAiqichaWorkbook) return;
      const session = await openAiqichaWorkbook(
        await workbookBuffer({ rows: [validRow()] }),
        { tempDirectory: root },
      );
      const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
      expect((await stat(privateRoot)).mode & 0o777).toBe(0o700);
      const workspace = (await readdir(privateRoot))[0];
      const workspacePath = path.join(privateRoot, workspace);
      expect((await stat(workspacePath)).mode & 0o777).toBe(0o700);
      expect(
        (await stat(path.join(workspacePath, "input.xlsx"))).mode & 0o777,
      ).toBe(0o400);
      expect(
        (await stat(path.join(workspacePath, "safe.xlsx"))).mode & 0o777,
      ).toBe(0o400);
      expect(
        (await stat(path.join(workspacePath, WORKSPACE_MARKER))).mode &
          0o777,
      ).toBe(0o600);
      await session.close();
    },
  );

  it.skipIf(
    process.platform !== "linux" || process.getuid?.() === 0,
  )("cleanup 失败抛出安全错误，不向 API 泄漏路径", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-cleanup-fail-"),
    );
    tempDirectories.push(root);
    const security = await import("@/server/enterprise/import-security");
    const openAiqichaWorkbook = (
      security as typeof security & {
        openAiqichaWorkbook?: (
          input: Buffer,
          options: { tempDirectory: string },
        ) => Promise<{ close(): Promise<void> }>;
      }
    ).openAiqichaWorkbook;
    if (!openAiqichaWorkbook) return;
    const session = await openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      { tempDirectory: root },
    );

    const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
    await chmod(privateRoot, 0o500);
    try {
      await expect(session.close()).rejects.toMatchObject({
        code: "WORKBOOK_CLEANUP_FAILED",
      });
    } finally {
      await chmod(privateRoot, 0o700);
    }
  });

  it("并发 close 共享同一清理 Promise，成功后目录消失", async () => {
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    const WorkspaceHandle = (
      workspaceModule as typeof workspaceModule & {
        WorkspaceHandle?: new (
          workspacePath: string,
          rootPath: string,
          dependencies?: {
            rm?: typeof rm;
          },
        ) => { close(): Promise<void> };
      }
    ).WorkspaceHandle;
    expect(WorkspaceHandle).toBeTypeOf("function");
    if (!WorkspaceHandle) return;

    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-concurrent-close-"),
    );
    tempDirectories.push(root);
    const workspacePath = path.join(root, "lawlink-aiqicha-concurrent");
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(workspacePath, { recursive: true }),
    );
    let rmCalls = 0;
    const handle = new WorkspaceHandle(workspacePath, root, {
      rm: async (...args) => {
        rmCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return rm(...args);
      },
    });

    await Promise.all([handle.close(), handle.close(), handle.close()]);

    expect(rmCalls).toBe(1);
    await expect(stat(workspacePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.skipIf(process.platform !== "win32")(
    "Windows close 使用 realpath 和大小写不敏感比较，兼容 8.3 短路径",
    async () => {
      const workspaceModule = await import(
        "@/server/enterprise/import-workspace"
      );
      const WorkspaceHandle = (
        workspaceModule as typeof workspaceModule & {
          WorkspaceHandle?: new (
            workspacePath: string,
            rootPath: string,
            dependencies?: { rm?: typeof rm },
          ) => { close(): Promise<void> };
        }
      ).WorkspaceHandle;
      if (!WorkspaceHandle) return;

      const root = await mkdtemp(
        path.join(tmpdir(), "lawlink-aiqicha-short-path-"),
      );
      tempDirectories.push(root);
      const workspacePath = path.join(root, "lawlink-aiqicha-short-path");
      await mkdir(workspacePath);
      const shortRoot = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:LAWLINK_TEST_PATH).ShortPath",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            LAWLINK_TEST_PATH: root,
          },
        },
      ).trim();
      const comparisonRoot = shortRoot.toLowerCase();

      const handle = new WorkspaceHandle(workspacePath, comparisonRoot);
      await handle.close();
      await expect(stat(workspacePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it.each(["EBUSY", "EPERM"] as const)(
    "%s 清理失败保留目录、发出安全事件并允许重试",
    async (fsCode) => {
      const workspaceModule = await import(
        "@/server/enterprise/import-workspace"
      );
      const { WorkspaceHandle, WorkspaceCleanupError } =
        workspaceModule as typeof workspaceModule & {
          WorkspaceHandle: new (
            workspacePath: string,
            rootPath: string,
            dependencies?: {
              activeWorkspaceRegistry?: Set<string>;
              rm?: typeof rm;
              emitEvent?: (event: Record<string, unknown>) => void;
              processToken?: string;
            },
          ) => { close(): Promise<void> };
          WorkspaceCleanupError: new (...args: never[]) => Error & {
            code?: string;
            fsCode?: string;
          };
        };
      const root = await mkdtemp(
        path.join(tmpdir(), "lawlink-aiqicha-cleanup-retry-"),
      );
      tempDirectories.push(root);
      const workspacePath = path.join(root, "lawlink-aiqicha-retry");
      await import("node:fs/promises").then(({ mkdir }) =>
        mkdir(workspacePath, { recursive: true }),
      );
      await writeFile(
        path.join(workspacePath, WORKSPACE_MARKER),
        workspaceMarker(
          "lawlink-aiqicha-retry",
          process.pid,
          new Date(),
          { processToken: "test-process-token" },
        ),
        { encoding: "utf8", mode: 0o600 },
      );
      let fail = true;
      const events: Array<Record<string, unknown>> = [];
      const activeRegistry = new Set(["lawlink-aiqicha-retry"]);
      const handle = new WorkspaceHandle(workspacePath, root, {
        activeWorkspaceRegistry: activeRegistry,
        processToken: "test-process-token",
        rm: async (...args) => {
          if (
            fail &&
            path.basename(String(args[0])) === path.basename(workspacePath)
          ) {
            throw Object.assign(
              new Error(`private path ${workspacePath}`),
              { code: fsCode },
            );
          }
          return rm(...args);
        },
        emitEvent: (event) => events.push(event),
      });

      let caught: unknown;
      try {
        await handle.close();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(WorkspaceCleanupError);
      expect(caught).toMatchObject({
        code: "WORKBOOK_CLEANUP_FAILED",
        fsCode,
      });
      expect(String(caught)).not.toContain(workspacePath);
      expect(events).toEqual(
        expect.arrayContaining([
        expect.objectContaining({
          type: "cleanup_failed",
          fsCode,
        }),
        ]),
      );
      expect(JSON.stringify(events)).not.toContain(workspacePath);
      expect(
        JSON.parse(
          await readFile(
            path.join(workspacePath, WORKSPACE_MARKER),
            "utf8",
          ),
        ),
      ).toMatchObject({
        state: "ACTIVE",
        processToken: "test-process-token",
      });
      expect(
        JSON.parse(
          await readFile(
            path.join(workspacePath, ABANDONED_SIDECAR),
            "utf8",
          ),
        ),
      ).toMatchObject({
        workspaceId: "lawlink-aiqicha-retry",
        processToken: "test-process-token",
        pid: process.pid,
        abandonedAt: expect.any(String),
      });
      expect(activeRegistry.has("lawlink-aiqicha-retry")).toBe(false);
      await expect(stat(workspacePath)).resolves.toBeDefined();

      fail = false;
      await handle.close();
      await expect(stat(workspacePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("ABANDONED 标记失败发安全事件，但保留 close 错误并允许重试", async () => {
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    const { WorkspaceHandle } = workspaceModule as typeof workspaceModule & {
      WorkspaceHandle: new (
        workspacePath: string,
        rootPath: string,
        dependencies?: {
          activeWorkspaceRegistry?: Set<string>;
          emitEvent?: (event: Record<string, unknown>) => void;
          open?: typeof open;
          processToken?: string;
          rm?: typeof rm;
        },
      ) => { close(): Promise<void> };
    };
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-abandon-fail-"),
    );
    tempDirectories.push(root);
    const workspacePath = path.join(root, "lawlink-aiqicha-abandon-fail");
    await mkdir(workspacePath);
    const markerPath = path.join(workspacePath, WORKSPACE_MARKER);
    await writeFile(
      markerPath,
      workspaceMarker(
        "lawlink-aiqicha-abandon-fail",
        process.pid,
        new Date(),
        { processToken: "test-process-token" },
      ),
      { encoding: "utf8", mode: 0o600 },
    );
    let rmShouldFail = true;
    const events: Array<Record<string, unknown>> = [];
    const activeRegistry = new Set(["lawlink-aiqicha-abandon-fail"]);
    const failingOpen: typeof open = (async (
      filePath,
      flags,
      mode,
    ) => {
      const handle = await open(filePath, flags, mode);
      return new Proxy(handle, {
        get(target, property) {
          if (property === "writeFile") {
            return async (data: string | Buffer) => {
              await target.writeFile(String(data).slice(0, 9));
            };
          }
          if (property === "sync") {
            return async () => {
              throw Object.assign(new Error("synthetic fsync failure"), {
                code: "EIO",
              });
            };
          }
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as typeof open;
    const handle = new WorkspaceHandle(workspacePath, root, {
      activeWorkspaceRegistry: activeRegistry,
      emitEvent: (event) => events.push(event),
      processToken: "test-process-token",
      rm: async (targetPath, options) => {
        if (
          rmShouldFail &&
          path.basename(String(targetPath)) === path.basename(workspacePath)
        ) {
          throw Object.assign(new Error(`private path ${targetPath}`), {
            code: "EBUSY",
          });
        }
        return rm(targetPath, options);
      },
      open: failingOpen,
    });

    let caught: unknown;
    try {
      await handle.close();
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "WORKBOOK_CLEANUP_FAILED",
      fsCode: "EBUSY",
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "cleanup_failed" }),
        expect.objectContaining({
          type: "mark_abandoned_failed",
          fsCode: "EIO",
        }),
      ]),
    );
    expect(JSON.stringify(events)).not.toContain(workspacePath);
    expect(
      JSON.parse(await readFile(markerPath, "utf8")),
    ).toMatchObject({ state: "ACTIVE" });
    await expect(
      stat(path.join(workspacePath, ABANDONED_SIDECAR)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (await readdir(workspacePath)).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
    expect(activeRegistry.has("lawlink-aiqicha-abandon-fail")).toBe(false);

    rmShouldFail = false;
    await handle.close();
    await expect(stat(workspacePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("janitor 只删除 marker 有效、ID 匹配、进程已退出的陈旧 workspace", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-auto-janitor-"),
    );
    tempDirectories.push(root);
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const fresh = new Date();
    const staleDead = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-stale-dead",
      workspaceMarker(
        "lawlink-aiqicha-stale-dead",
        2_147_483_647,
        old,
      ),
    );
    const activeOldToken = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-active-old-token",
      workspaceMarker(
        "lawlink-aiqicha-active-old-token",
        process.pid,
        old,
        { processToken: "old-process-token" },
      ),
    );
    const abandonedLiveOld = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-abandoned-live",
      workspaceMarker(
        "lawlink-aiqicha-abandoned-live",
        process.pid,
        old,
        { state: "ABANDONED", abandonedAt: old },
      ),
    );
    const freshDead = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-fresh-dead",
      workspaceMarker(
        "lawlink-aiqicha-fresh-dead",
        2_147_483_647,
        fresh,
      ),
    );
    const noMarker = path.join(
      await preparePrivateWorkspaceRoot(root),
      "lawlink-aiqicha-no-marker",
    );
    await mkdir(noMarker);
    const badMarker = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-bad-marker",
      "{not-json",
    );
    const abandonedBadMarker = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-abandoned-bad",
      JSON.stringify({
        workspaceId: "lawlink-aiqicha-abandoned-bad",
        pid: process.pid,
        state: "ABANDONED",
        createdAt: "not-a-date",
        updatedAt: "not-a-date",
        abandonedAt: "not-a-date",
      }),
    );
    const sidecarGood = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-sidecar-good",
      workspaceMarker(
        "lawlink-aiqicha-sidecar-good",
        process.pid,
        old,
      ),
    );
    await writeFile(
      path.join(sidecarGood, ABANDONED_SIDECAR),
      JSON.stringify({
        workspaceId: "lawlink-aiqicha-sidecar-good",
        processToken: "old-process-token",
        pid: process.pid,
        abandonedAt: old.toISOString(),
      }),
      { encoding: "utf8", mode: 0o600 },
    );
    const sidecarBad = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-sidecar-bad",
      workspaceMarker(
        "lawlink-aiqicha-sidecar-bad",
        process.pid,
        old,
      ),
    );
    await writeFile(
      path.join(sidecarBad, ABANDONED_SIDECAR),
      '{"workspaceId":"mismatch","processToken":"","pid":0,"abandonedAt":"not-a-date"}',
      { encoding: "utf8", mode: 0o600 },
    );
    const sidecarOversized = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-sidecar-large",
      workspaceMarker(
        "lawlink-aiqicha-sidecar-large",
        process.pid,
        old,
      ),
    );
    await writeFile(
      path.join(sidecarOversized, ABANDONED_SIDECAR),
      "x".repeat(5000),
      { encoding: "utf8", mode: 0o600 },
    );
    const mismatch = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-mismatch",
      workspaceMarker("different-workspace-id", 2_147_483_647, old),
    );
    const unrelated = path.join(
      await preparePrivateWorkspaceRoot(root),
      "do-not-delete",
    );
    await mkdir(unrelated);
    const security = await import("@/server/enterprise/import-security");

    const session = await security.openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      {
        tempDirectory: root,
        staleWorkspaceMs: 24 * 60 * 60 * 1000,
      },
    );
    await expect(stat(staleDead)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(abandonedLiveOld)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(activeOldToken)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(sidecarGood)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(freshDead)).resolves.toBeDefined();
    await expect(stat(noMarker)).resolves.toBeDefined();
    await expect(stat(badMarker)).resolves.toBeDefined();
    await expect(stat(abandonedBadMarker)).resolves.toBeDefined();
    await expect(stat(sidecarBad)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(sidecarOversized)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(mismatch)).resolves.toBeDefined();
    await expect(stat(unrelated)).resolves.toBeDefined();
    await session.close();
  });

  it("ACTIVE 且 processToken/registry 命中时即使 marker 超时也不删", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-active-registry-"),
    );
    tempDirectories.push(root);
    const security = await import("@/server/enterprise/import-security");
    const first = await security.openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      { tempDirectory: root, staleWorkspaceMs: MIN_STALE_WORKSPACE_MS },
    );
    const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
    const firstWorkspace = path.join(
      privateRoot,
      (await readdir(privateRoot))[0],
    );
    const markerPath = path.join(firstWorkspace, WORKSPACE_MARKER);
    const marker = JSON.parse(await readFile(markerPath, "utf8")) as Record<
      string,
      unknown
    >;
    const old = new Date(
      Date.now() - 2 * MIN_STALE_WORKSPACE_MS,
    ).toISOString();
    await writeFile(
      markerPath,
      JSON.stringify({ ...marker, createdAt: old, updatedAt: old }),
      { encoding: "utf8", mode: 0o600 },
    );

    const second = await security.openAiqichaWorkbook(
      await workbookBuffer({ rows: [validRow()] }),
      { tempDirectory: root, staleWorkspaceMs: MIN_STALE_WORKSPACE_MS },
    );
    await expect(stat(firstWorkspace)).resolves.toBeDefined();
    await second.close();
    await first.close();
  });

  it("janitor 删除失败输出通用 console 日志和安全 fsCode", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-janitor-log-"),
    );
    tempDirectories.push(root);
    const stale = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-stale-log",
      workspaceMarker(
        "lawlink-aiqicha-stale-log",
        2_147_483_647,
        new Date(Date.now() - 48 * 60 * 60 * 1000),
      ),
    );
    const warnings: string[] = [];
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    const createAiqichaWorkspace = (
      workspaceModule as typeof workspaceModule & {
        createAiqichaWorkspace?: (
          tempDirectory: string,
          options: {
            dependencies?: {
              chmod?: typeof chmod;
              logger?: { warn(message: string): void };
              rm?: typeof rm;
            };
            staleMs: number;
          },
        ) => Promise<{ handle: { close(): Promise<void> } }>;
      }
    ).createAiqichaWorkspace;
    expect(createAiqichaWorkspace).toBeTypeOf("function");
    if (!createAiqichaWorkspace) return;

    const workspace = await createAiqichaWorkspace(root, {
      staleMs: 24 * 60 * 60 * 1000,
      dependencies: {
        logger: {
          warn: (message) => warnings.push(message),
        },
        rm: async (targetPath, options) => {
          if (
            path.basename(String(targetPath)) === path.basename(stale)
          ) {
            throw Object.assign(new Error(`private path ${stale}`), {
              code: "EACCES",
            });
          }
          return rm(targetPath, options);
        },
      },
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("failure_count=1");
    expect(warnings[0]).toContain("fs_codes=EACCES");
    expect(warnings[0]).not.toContain(stale);
    await expect(stat(stale)).resolves.toBeDefined();
    await workspace.handle.close();
  });

  it("invalid sidecar 计入 failure 后回退 marker，bad marker 也记录安全日志", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-invalid-metadata-"),
    );
    tempDirectories.push(root);
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const fallback = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-sidecar-fallback",
      workspaceMarker(
        "lawlink-aiqicha-sidecar-fallback",
        process.pid,
        old,
        { processToken: "old-process-token" },
      ),
    );
    await writeFile(
      path.join(fallback, ABANDONED_SIDECAR),
      "",
      { encoding: "utf8", mode: 0o600 },
    );
    const badMarker = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-invalid-marker-log",
      "{partial",
    );
    const warnings: string[] = [];
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    const createAiqichaWorkspace = (
      workspaceModule as typeof workspaceModule & {
        createAiqichaWorkspace?: (
          tempDirectory: string,
          options: {
            dependencies?: {
              logger?: { warn(message: string): void };
            };
            staleMs: number;
          },
        ) => Promise<{ handle: { close(): Promise<void> } }>;
      }
    ).createAiqichaWorkspace;
    if (!createAiqichaWorkspace) return;

    const workspace = await createAiqichaWorkspace(root, {
      staleMs: MIN_STALE_WORKSPACE_MS,
      dependencies: {
        logger: {
          warn: (message) => warnings.push(message),
        },
      },
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("failure_count=2");
    expect(warnings[0]).toContain("INVALID_MARKER");
    expect(warnings[0]).toContain("INVALID_SIDECAR");
    expect(warnings[0]).not.toContain(fallback);
    await expect(stat(fallback)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(badMarker)).resolves.toBeDefined();
    await workspace.handle.close();
  });

  it("拒绝 symlink temp root", async () => {
    const base = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-symlink-root-"),
    );
    tempDirectories.push(base);
    const realRoot = path.join(base, "real-root");
    const linkedRoot = path.join(base, "linked-root");
    const fsPromises = await import("node:fs/promises");
    await fsPromises.mkdir(realRoot);
    await symlink(
      realRoot,
      linkedRoot,
      process.platform === "win32" ? "junction" : "dir",
    );

    await expect(
      parseAiqichaWorkbook(await workbookBuffer({ rows: [validRow()] }), {
        tempDirectory: linkedRoot,
      }),
    ).rejects.toMatchObject({ code: "INVALID_FILE_TYPE" });
    await expect(readdir(realRoot)).resolves.toEqual([]);
  });

  it.skipIf(
    process.platform !== "linux" || process.getuid?.() === 0,
  )("Linux stale janitor 权限失败记录通用日志且不删除", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-aiqicha-janitor-perm-"),
    );
    tempDirectories.push(root);
    const stale = await createMarkedWorkspace(
      root,
      "lawlink-aiqicha-stale-perm",
      workspaceMarker(
        "lawlink-aiqicha-stale-perm",
        2_147_483_647,
        new Date(Date.now() - 48 * 60 * 60 * 1000),
      ),
    );
    const privateRoot = path.join(root, PRIVATE_WORKSPACE_ROOT);
    const warnings: string[] = [];
    const workspaceModule = await import(
      "@/server/enterprise/import-workspace"
    );
    const createAiqichaWorkspace = (
      workspaceModule as typeof workspaceModule & {
        createAiqichaWorkspace?: (
          tempDirectory: string,
          options: {
            dependencies?: {
              logger?: { warn(message: string): void };
            };
            staleMs: number;
          },
        ) => Promise<unknown>;
      }
    ).createAiqichaWorkspace;
    if (!createAiqichaWorkspace) return;

    try {
      await expect(
        createAiqichaWorkspace(root, {
          staleMs: 24 * 60 * 60 * 1000,
          dependencies: {
            chmod: async (targetPath, mode) => {
              await chmod(targetPath, mode);
              if (String(targetPath) === privateRoot) {
                await chmod(privateRoot, 0o500);
              }
            },
            logger: {
              warn: (message) => warnings.push(message),
            },
          },
        }),
      ).rejects.toBeDefined();
    } finally {
      await chmod(privateRoot, 0o700);
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("failure_count=1");
    expect(warnings[0]).not.toContain(stale);
    await expect(stat(stale)).resolves.toBeDefined();
  });

  it.skipIf(process.platform !== "linux")(
    "Linux janitor 拒绝权限过宽的 ABANDONED sidecar",
    async () => {
      const root = await mkdtemp(
        path.join(tmpdir(), "lawlink-aiqicha-sidecar-mode-"),
      );
      tempDirectories.push(root);
      const workspacePath = await createMarkedWorkspace(
        root,
        "lawlink-aiqicha-sidecar-mode",
        workspaceMarker(
          "lawlink-aiqicha-sidecar-mode",
          process.pid,
          new Date(Date.now() - 48 * 60 * 60 * 1000),
        ),
      );
      const sidecarPath = path.join(workspacePath, ABANDONED_SIDECAR);
      await writeFile(
        sidecarPath,
        JSON.stringify({
          workspaceId: "lawlink-aiqicha-sidecar-mode",
          abandonedAt: new Date(
            Date.now() - 48 * 60 * 60 * 1000,
          ).toISOString(),
        }),
        { encoding: "utf8", mode: 0o644 },
      );
      await chmod(sidecarPath, 0o644);

      const session = await (
        await import("@/server/enterprise/import-security")
      ).openAiqichaWorkbook(
        await workbookBuffer({ rows: [validRow()] }),
        {
          tempDirectory: root,
          staleWorkspaceMs: MIN_STALE_WORKSPACE_MS,
        },
      );
      await expect(stat(workspacePath)).resolves.toBeDefined();
      await session.close();
    },
  );
});
