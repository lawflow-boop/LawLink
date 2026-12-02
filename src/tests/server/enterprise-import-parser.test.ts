// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import ExcelJS from "exceljs";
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
const tempDirectories: string[] = [];
const nodeRequire = createRequire(import.meta.url);

interface TestZipArchive {
  file(name: string, content: string | Buffer): void;
  generate(options: {
    type: "nodebuffer";
    compression: "DEFLATE";
  }): Buffer;
}

const PizZip = nodeRequire("pizzip") as new () => TestZipArchive;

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

function validRow(overrides: Partial<Record<number, unknown>> = {}): unknown[] {
  return makeRow({
    [COLUMN.name]: "测试科技有限公司",
    [COLUMN.status]: "在业",
    [COLUMN.uscc]: FAKE_USCC,
    ...overrides,
  });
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
});
