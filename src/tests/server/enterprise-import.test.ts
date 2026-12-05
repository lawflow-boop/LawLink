// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  enterpriseImportRowHash,
  previewEnterpriseImport,
  redactImportIssue,
  resolveEnterpriseImportFile,
} from "@/server/enterprise/importer";
import { PERMISSIONS } from "@/lib/roles/catalog";

const yaml = require("js-yaml") as {
  load(input: string): unknown;
};

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("企业导入幂等", () => {
  it("行指纹不受字段顺序影响", () => {
    expect(enterpriseImportRowHash({ a: 1, b: "x" })).toBe(
      enterpriseImportRowHash({ b: "x", a: 1 }),
    );
  });

  it("行指纹稳定处理日期和嵌套数组", () => {
    const first = enterpriseImportRowHash({
      dates: [new Date("2026-01-02T00:00:00.000Z")],
      nested: { b: true, a: null },
    });
    const second = enterpriseImportRowHash({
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
  it("企业导入不再是可配置业务权限", () => {
    const matches = PERMISSIONS.filter(
      (item) => item.key === "enterprise.import",
    );
    expect(matches).toHaveLength(0);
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

  it("预览解析失败时不保留最终源文件或私有快照", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-enterprise-import-preview-"),
    );
    tempDirectories.push(root);
    const bytes = Buffer.from("not-a-valid-xlsx");
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");
    const db = {
      enterpriseImportBatch: {
        findUnique: async () => null,
        count: async () => 0,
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
    await expect(stat(stored)).rejects.toMatchObject({ code: "ENOENT" });
    const workRoot = path.join(root, "enterprise-aiqicha", ".work");
    await expect(readdir(workRoot)).resolves.toEqual([]);
  });

  it("worker 首次检查后出现 janitor claim 时以 LEASE_LOST 退出", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-enterprise-import-claim-race-"),
    );
    tempDirectories.push(root);
    let claimedWorkPath = "";
    const db = {
      enterpriseImportBatch: {
        findUnique: async () => null,
        count: async () => 0,
      },
    } as unknown as PrismaClient;

    await expect(
      previewEnterpriseImport({
        bytes: Buffer.from("not-valid-xlsx"),
        fileName: "synthetic.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        importedById: "actor-1",
        importRoot: root,
        tempDirectory: root,
        db,
        workLeaseHooks: {
          afterFirstCheck: async ({ workspaceId }) => {
            claimedWorkPath = path.join(
              root,
              "enterprise-aiqicha",
              ".work",
              workspaceId,
            );
            await writeFile(
              path.join(
                claimedWorkPath,
                `claim-${randomUUID()}.json`,
              ),
              "{}",
              { mode: 0o600 },
            );
          },
        },
      }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
    await expect(stat(claimedWorkPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("worker 写入新 lease 前目录被接管删除时以 LEASE_LOST 退出", async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "lawlink-enterprise-import-lease-enoent-"),
    );
    tempDirectories.push(root);
    const db = {
      enterpriseImportBatch: {
        findUnique: async () => null,
        count: async () => 0,
      },
    } as unknown as PrismaClient;

    await expect(
      previewEnterpriseImport({
        bytes: Buffer.from("not-valid-xlsx"),
        fileName: "synthetic.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        importedById: "actor-1",
        importRoot: root,
        tempDirectory: root,
        db,
        workLeaseHooks: {
          afterFirstCheck: async ({ workspaceId }) => {
            await rm(
              path.join(
                root,
                "enterprise-aiqicha",
                ".work",
                workspaceId,
              ),
              { recursive: true, force: true },
            );
          },
        },
      }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
  });

  it("二次 claim 检查通过后目录消失时仍以 LEASE_LOST 退出", async () => {
    const root = await mkdtemp(
      path.join(
        tmpdir(),
        "lawlink-enterprise-import-second-check-enoent-",
      ),
    );
    tempDirectories.push(root);
    const db = {
      enterpriseImportBatch: {
        findUnique: async () => null,
        count: async () => 0,
      },
    } as unknown as PrismaClient;

    await expect(
      previewEnterpriseImport({
        bytes: Buffer.from("not-valid-xlsx"),
        fileName: "synthetic.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        importedById: "actor-1",
        importRoot: root,
        tempDirectory: root,
        db,
        workLeaseHooks: {
          afterSecondCheck: async ({ workspaceId }) => {
            await rm(
              path.join(
                root,
                "enterprise-aiqicha",
                ".work",
                workspaceId,
              ),
              { recursive: true, force: true },
            );
          },
        },
      }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
  });
});

describe("企业导入构建上下文", () => {
  it("本地临时目录、Next 生成物和日志不进入 Docker build context", async () => {
    const rules = (
      await readFile(path.join(process.cwd(), ".dockerignore"), "utf8")
    )
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));

    expect(rules).toEqual(
      expect.arrayContaining([
        ".tmp/",
        ".next/",
        ".next-dev/",
        ".next-build/",
        ".next-*/",
        "*.log",
        "**/*.log",
        "tsconfig.tsbuildinfo",
      ]),
    );
    for (const source of [
      "Dockerfile",
      "src/app/(app)/crm/customers/new/page.tsx",
      "src/server/crm/customer-entry/create.ts",
      "prisma/schema.prisma",
    ]) {
      expect(rules).not.toContain(source);
    }
  });

  it("imports/ 同时被 Git 与 Docker build context 排除", async () => {
    const ignored = execFileSync(
      "git",
      ["check-ignore", "-v", "imports/enterprise-aiqicha/synthetic.xlsx"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(ignored).toContain("imports/");

    const dockerignore = await readFile(
      path.join(process.cwd(), ".dockerignore"),
      "utf8",
    );
    expect(
      dockerignore
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ).toEqual(expect.arrayContaining(["/imports/"]));

    for (const nestedPath of [
      "src/lib/imports/synthetic.ts",
      "src/server/imports/synthetic.ts",
    ]) {
      const nested = spawnSync(
        "git",
        ["check-ignore", "-q", nestedPath],
        { cwd: process.cwd() },
      );
      expect(nested.status, `${nestedPath} 不应被根 imports 规则忽略`).toBe(
        1,
      );
    }
  });

  it("标准 Compose 为应用注入并持久化 APP_IMPORT_DIR", async () => {
    const compose = yaml.load(
      await readFile(path.join(process.cwd(), "docker-compose.yml"), "utf8"),
    ) as {
      services: {
        app: {
          environment: Record<string, string>;
          volumes: string[];
        };
      };
      volumes: Record<string, unknown>;
    };
    expect(compose.services.app.environment.APP_IMPORT_DIR).toBe(
      "/app/imports",
    );
    expect(compose.services.app.volumes).toContain(
      "app_imports:/app/imports",
    );
    expect(compose.volumes).toHaveProperty("app_imports");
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
