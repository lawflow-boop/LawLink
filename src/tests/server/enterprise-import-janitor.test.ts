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

async function writeLease(input: {
  workPath: string;
  workspaceId: string;
  issuedAt: Date;
  leaseUntil: Date;
  uuid: string;
}): Promise<void> {
  const leaseId = `lease-${input.issuedAt.getTime()}-${input.uuid}`;
  await writeFile(
    path.join(input.workPath, `${leaseId}.json`),
    JSON.stringify({
      workspaceId: input.workspaceId,
      leaseId,
      state: "ACTIVE",
      pid: 1,
      createdAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
      issuedAt: input.issuedAt.toISOString(),
      leaseUntil: input.leaseUntil.toISOString(),
    }),
    { mode: 0o600 },
  );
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
    await writeLease({
      workPath: stale,
      workspaceId: staleId,
      issuedAt: new Date("2026-11-30T00:00:00.000Z"),
      leaseUntil: new Date("2026-12-01T00:00:00.000Z"),
      uuid: "11111111-1111-4111-8111-111111111111",
    });
    await writeLease({
      workPath: fresh,
      workspaceId: freshId,
      issuedAt: new Date("2026-12-03T11:59:00.000Z"),
      leaseUntil: new Date("2026-12-04T00:00:00.000Z"),
      uuid: "22222222-2222-4222-8222-222222222222",
    });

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
      $queryRaw: vi.fn(async (...args: unknown[]) => {
        void args;
        return [{ locked: 1 }];
      }),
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
    expect(tx.$queryRaw.mock.calls[0][1]).toBe(
      Number.parseInt(hash.slice(0, 8), 16) & 0x7fffffff,
    );
    expect(tx.$queryRaw.mock.calls[0][2]).toBe(
      Number.parseInt(hash.slice(8, 16), 16) & 0x7fffffff,
    );
    expect(
      (tx.$queryRaw.mock.calls[0][0] as string[]).join("?"),
    ).toContain("pg_advisory_xact_lock(?::integer, ?::integer)");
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
    const invalidName =
      "lease-1796232000000-33333333-3333-4333-8333-333333333333.json";
    await writeFile(path.join(workPath, invalidName), "{invalid", {
      mode: 0o600,
    });
    const now = new Date("2026-12-03T12:00:00.000Z");
    await utimes(workPath, now, now);
    const warnings: string[] = [];
    const db = {
      $transaction: vi.fn(),
      enterpriseImportBatch: { count: vi.fn() },
    } as unknown as PrismaClient;

    const result = await cleanupStaleEnterpriseImports({
      importRoot: root,
      db,
      now,
      staleWorkMs: 60_000,
      workGraceMs: 0,
      staleSourceMs: 60_000,
      logger: { warn: (message) => warnings.push(message) },
    });

    expect(result.failures).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^\[lawlink\] enterprise_import_janitor scan_id=[0-9a-f-]+ failure_count=1 fs_codes=INVALID_LEASE$/,
    );
    expect(warnings[0]).not.toContain(root);
    expect(warnings[0]).not.toContain(workPath);
  });

  it("全部 lease 无效时，目录超过 stale+grace 后允许清理", async () => {
    const root = await importRoot();
    const workId = "44444444-4444-4444-8444-444444444444";
    const workPath = path.join(
      root,
      "enterprise-aiqicha",
      ".work",
      workId,
    );
    await mkdir(workPath, { mode: 0o700 });
    await writeFile(
      path.join(
        workPath,
        "lease-1799000000000-44444444-4444-4444-8444-444444444444.json",
      ),
      "{half",
      { mode: 0o600 },
    );
    const old = new Date("2026-11-01T00:00:00.000Z");
    await utimes(workPath, old, old);
    const db = {
      $transaction: vi.fn(),
      enterpriseImportBatch: { count: vi.fn() },
    } as unknown as PrismaClient;

    const result = await cleanupStaleEnterpriseImports({
      importRoot: root,
      db,
      now: new Date("2026-12-03T12:00:00.000Z"),
      staleWorkMs: 60_000,
      workGraceMs: 0,
      staleSourceMs: 60_000,
      logger: { warn: () => undefined },
    });

    expect(result.deletedWorkDirectories).toBe(1);
    await expect(
      import("node:fs/promises").then(({ stat }) => stat(workPath)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("count 后文件被新建时重新校验 age，不删除新文件", async () => {
    const root = await importRoot();
    const content = Buffer.from("replacement-source");
    const hash = createHash("sha256").update(content).digest("hex");
    const sourceDirectory = path.join(root, "enterprise-aiqicha", "202612");
    const source = path.join(sourceDirectory, `${hash}.xlsx`);
    await mkdir(sourceDirectory, { recursive: true, mode: 0o700 });
    await writeFile(source, content);
    const old = new Date("2026-11-01T00:00:00.000Z");
    const now = new Date("2026-12-03T12:00:00.000Z");
    await utimes(source, old, old);

    const tx = {
      $queryRaw: vi.fn(async (...args: unknown[]) => {
        void args;
        return [{ locked: 1 }];
      }),
      enterpriseImportBatch: {
        count: vi.fn(async () => {
          await utimes(source, now, now);
          return 0;
        }),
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
      now,
      staleWorkMs: 60_000,
      staleSourceMs: 60_000,
    });

    expect(result.deletedSourceFiles).toBe(0);
    await expect(
      import("node:fs/promises").then(({ stat }) => stat(source)),
    ).resolves.toBeDefined();
  });
});
