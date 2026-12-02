// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyImportRecord,
  importFingerprint,
  previewEnterpriseImport,
  redactImportIssue,
  resolveEnterpriseImportFile,
} from "@/server/enterprise/importer";
import { PERMISSIONS } from "@/lib/roles/catalog";

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("企业导入幂等", () => {
  it("同一信用代码更新已有企业", () => {
    expect(
      classifyImportRecord({
        incomingUscc: "91440300MA5T000001",
        existingEnterpriseId: "e1",
      }),
    ).toBe("UPDATE");
  });

  it("新信用代码插入企业", () => {
    expect(
      classifyImportRecord({
        incomingUscc: "91440300MA5T000002",
        existingEnterpriseId: null,
      }),
    ).toBe("INSERT");
  });

  it("同一企业且行指纹一致时跳过重复写入", () => {
    expect(
      classifyImportRecord({
        incomingUscc: "91440300MA5T000001",
        existingEnterpriseId: "e1",
        incomingFingerprint: "same",
        existingFingerprint: "same",
      }),
    ).toBe("SKIP");
  });

  it("行指纹不受字段顺序影响", () => {
    expect(importFingerprint({ a: 1, b: "x" })).toBe(
      importFingerprint({ b: "x", a: 1 }),
    );
  });

  it("行指纹稳定处理日期和嵌套数组", () => {
    const first = importFingerprint({
      dates: [new Date("2026-01-02T00:00:00.000Z")],
      nested: { b: true, a: null },
    });
    const second = importFingerprint({
      nested: { a: null, b: true },
      dates: [new Date("2026-01-02T00:00:00.000Z")],
    });

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("企业导入安全摘要", () => {
  it("行级问题只保留结构定位和固定原因，不夹带任何单元格明文", () => {
    const privateValue = "私密企业及电话 13800000000";
    const safe = redactImportIssue({
      row: 9,
      column: 12,
      header: "电话",
      reason: "INVALID_PHONE",
      rawValue: privateValue,
      enterpriseName: privateValue,
    });

    expect(safe).toEqual({
      row: 9,
      column: 12,
      header: "电话",
      reason: "INVALID_PHONE",
    });
    expect(JSON.stringify(safe)).not.toContain(privateValue);
  });
});

describe("企业导入入口契约", () => {
  it("权限目录注册企业导入全所权限", () => {
    expect(
      PERMISSIONS.find((item) => item.key === "enterprise.import"),
    ).toMatchObject({
      group: "客户",
      scopes: ["ALL"],
    });
  });

  it("预览在解析前拒绝非标准 MIME 类型", async () => {
    await expect(
      previewEnterpriseImport({
        bytes: Buffer.from("not-an-xlsx"),
        fileName: "synthetic.xlsx",
        mimeType: "text/plain",
        importedById: "actor-1",
        importRoot: path.join(tmpdir(), "unused-import-root"),
      }),
    ).rejects.toThrow("MIME");
  });

  it("预览先将原始字节安全落盘，再由解析器拒绝损坏内容", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-enterprise-import-preview-"),
    );
    tempDirectories.push(root);
    const bytes = Buffer.from("not-a-valid-xlsx");
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");
    const db = {
      enterpriseImportBatch: {
        findUnique: async () => null,
      },
    } as unknown as PrismaClient;

    await expect(
      previewEnterpriseImport({
        bytes,
        fileName: "synthetic.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        importedById: "actor-1",
        importRoot: root,
        tempDirectory: root,
        db,
        now: new Date("2026-12-03T04:00:00.000Z"),
      }),
    ).rejects.toBeDefined();

    const stored = path.join(
      root,
      "enterprise-aiqicha",
      "202612",
      `${fileSha256}.xlsx`,
    );
    await expect(readFile(stored)).resolves.toEqual(bytes);
    const storedMetadata = await stat(stored);
    expect(storedMetadata.isFile()).toBe(true);
    if (process.platform !== "win32") {
      expect(storedMetadata.mode & 0o777).toBe(0o600);
    }
  });
});

describe("企业导入文件路径约束", () => {
  it("只允许读取 enterprise-aiqicha 根内的普通文件", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-enterprise-import-path-"),
    );
    tempDirectories.push(root);
    const relativePath = `enterprise-aiqicha/202612/${"0".repeat(64)}.xlsx`;
    const fullPath = path.join(root, relativePath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, "synthetic", { mode: 0o600 });

    await expect(
      resolveEnterpriseImportFile({
        importRoot: root,
        storagePath: relativePath,
        mustExist: true,
      }),
    ).resolves.toBe(fullPath);
  });

  it("拒绝绝对路径和目录穿越", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-enterprise-import-escape-"),
    );
    tempDirectories.push(root);

    await expect(
      resolveEnterpriseImportFile({
        importRoot: root,
        storagePath: "enterprise-aiqicha/../../private.xlsx",
        mustExist: false,
      }),
    ).rejects.toThrow("非法");

    await expect(
      resolveEnterpriseImportFile({
        importRoot: root,
        storagePath: path.join(root, "enterprise-aiqicha", "private.xlsx"),
        mustExist: false,
      }),
    ).rejects.toThrow("非法");
  });
});
