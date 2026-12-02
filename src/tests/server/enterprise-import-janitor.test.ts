// @vitest-environment node
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupStaleEnterpriseImports } from "@/server/enterprise/importer";

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function importRoot(): Promise<string> {
  const root = await mkdtemp(
    path.join(tmpdir(), "lawlink-enterprise-janitor-"),
  );
  tempDirectories.push(root);
  await mkdir(path.join(root, "enterprise-aiqicha", ".work"), {
    recursive: true,
    mode: 0o700,
  });
  return root;
}

function workMarker(input: {
  workspaceId: string;
  leaseUntil: Date;
}): string {
  return JSON.stringify({
    workspaceId: input.workspaceId,
    state: "ACTIVE",
    pid: 1,
    createdAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
    updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
    leaseUntil: input.leaseUntil.toISOString(),
  });
}

describe("企业导入 stale janitor", () => {
  it("只删除租约超期的 .work 目录", async () => {
    const root = await importRoot();
    const workRoot = path.join(root, "enterprise-aiqicha", ".work");
    const staleId = "11111111-1111-4111-8111-111111111111";
    const freshId = "22222222-2222-4222-8222-222222222222";
    const stale = path.join(workRoot, staleId);
    const fresh = path.join(workRoot, freshId);
    await mkdir(stale, { mode: 0o700 });
    await mkdir(fresh, { mode: 0o700 });
    await writeFile(
      path.join(stale, ".lawlink-enterprise-import-work.json"),
      workMarker({
        workspaceId: staleId,
        leaseUntil: new Date("2026-12-01T00:00:00.000Z"),
      }),
      { mode: 0o600 },
    );
    await writeFile(
      path.join(fresh, ".lawlink-enterprise-import-work.json"),
      workMarker({
        workspaceId: freshId,
        leaseUntil: new Date("2026-12-04T00:00:00.000Z"),
      }),
      { mode: 0o600 },
    );

    const db = {
      $transaction: vi.fn(),
      enterpriseImportBatch: { count: vi.fn() },
    } as unknown as PrismaClient;
    const result = await cleanupStaleEnterpriseImports({
      importRoot: root,
      db,
      now: new Date("2026-12-03T12:00:00.000Z"),
      staleWorkMs: 60_000,
      staleSourceMs: 60_000,
    });

    expect(result.deletedWorkDirectories).toBe(1);
    await expect(
      import("node:fs/promises").then(({ stat }) => stat(stale)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      import("node:fs/promises").then(({ stat }) => stat(fresh)),
    ).resolves.toBeDefined();
  });

  it("在 advisory lock 内删除无批次引用的陈旧最终源文件", async () => {
    const root = await importRoot();
    const content = Buffer.from("synthetic-xlsx");
    const hash = createHash("sha256").update(content).digest("hex");
    const sourceDirectory = path.join(root, "enterprise-aiqicha", "202612");
    const source = path.join(sourceDirectory, `${hash}.xlsx`);
    await mkdir(sourceDirectory, { recursive: true, mode: 0o700 });
    await writeFile(source, content);
    const old = new Date("2026-11-01T00:00:00.000Z");
    await utimes(source, old, old);

    const tx = {
      $queryRaw: vi.fn(async () => [{ locked: 1 }]),
      enterpriseImportBatch: {
        count: vi.fn(async () => 0),
      },
    };
    const db = {
      $transaction: vi.fn(
        async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
      ),
    } as unknown as PrismaClient;
    const result = await cleanupStaleEnterpriseImports({
      importRoot: root,
      db,
      now: new Date("2026-12-03T12:00:00.000Z"),
      staleWorkMs: 60_000,
      staleSourceMs: 60_000,
    });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(result.deletedSourceFiles).toBe(1);
    await expect(
      import("node:fs/promises").then(({ stat }) => stat(source)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("janitor 失败日志只含扫描 ID、计数和通用 fsCode", async () => {
    const root = await importRoot();
    const workId = "33333333-3333-4333-8333-333333333333";
    const workPath = path.join(
      root,
      "enterprise-aiqicha",
      ".work",
      workId,
    );
    await mkdir(workPath, { mode: 0o700 });
    await writeFile(
      path.join(workPath, ".lawlink-enterprise-import-work.json"),
      "{invalid",
      { mode: 0o600 },
    );
    const warnings: string[] = [];
    const db = {
      $transaction: vi.fn(),
      enterpriseImportBatch: { count: vi.fn() },
    } as unknown as PrismaClient;

    const result = await cleanupStaleEnterpriseImports({
      importRoot: root,
      db,
      now: new Date("2026-12-03T12:00:00.000Z"),
      staleWorkMs: 60_000,
      staleSourceMs: 60_000,
      logger: { warn: (message) => warnings.push(message) },
    });

    expect(result.failures).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^\[lawlink\] enterprise_import_janitor scan_id=[0-9a-f-]+ failure_count=1 fs_codes=INVALID_MARKER$/,
    );
    expect(warnings[0]).not.toContain(root);
    expect(warnings[0]).not.toContain(workPath);
  });
});
