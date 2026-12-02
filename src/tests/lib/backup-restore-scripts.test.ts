// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const tempDirectories: string[] = [];

function runExpectFailure(run: () => void): string {
  try {
    run();
  } catch (error) {
    const failure = error as {
      stdout?: Buffer;
      stderr?: Buffer;
      message?: string;
    };
    return [
      failure.stdout?.toString() ?? "",
      failure.stderr?.toString() ?? "",
      failure.message ?? "",
    ].join("\n");
  }
  throw new Error("预期脚本失败，但命令成功");
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe.skipIf(process.platform === "win32")(
  "备份与恢复脚本真实流程",
  () => {
    it("真实执行加密 backup，并完成 restore encrypted staging dry-run", async () => {
      const project = await mkdtemp(
        path.join(tmpdir(), "lawlink-backup-script-"),
      );
      tempDirectories.push(project);
      const mockBin = path.join(project, "mock-bin");
      const backupRoot = path.join(project, "backups");
      const storageDir = path.join(project, "storage");
      const importDir = path.join(project, "imports");
      await mkdir(mockBin, { recursive: true });
      await mkdir(storageDir, { recursive: true });
      await mkdir(
        path.join(importDir, "enterprise-aiqicha", "202612"),
        { recursive: true },
      );
      await mkdir(
        path.join(
          importDir,
          "enterprise-aiqicha",
          ".work",
          "synthetic-work",
        ),
        { recursive: true },
      );
      await writeFile(path.join(storageDir, "attachment.txt"), "attachment");
      const source = Buffer.from("formal-enterprise-source");
      const sourceHash = createHash("sha256").update(source).digest("hex");
      await writeFile(
        path.join(
          importDir,
          "enterprise-aiqicha",
          "202612",
          `${sourceHash}.xlsx`,
        ),
        source,
      );
      await writeFile(
        path.join(
          importDir,
          "enterprise-aiqicha",
          ".work",
          "synthetic-work",
          "source.xlsx",
        ),
        "private-work",
      );

      const pgDump = path.join(mockBin, "pg_dump");
      await writeFile(
        pgDump,
        `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-f" ]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
printf 'synthetic-pg-dump' > "$out"
`,
        { mode: 0o755 },
      );
      await chmod(pgDump, 0o755);
      const pgRestoreMarker = path.join(project, "pg_restore-called");
      const pgRestore = path.join(mockBin, "pg_restore");
      await writeFile(
        pgRestore,
        `#!/bin/sh
if [ "$1" = "--list" ]; then
  if [ "\${MOCK_PG_RESTORE_LIST_FAIL:-}" = "1" ]; then
    exit 1
  fi
  exit 0
fi
printf called > "${pgRestoreMarker}"
exit 99
`,
        { mode: 0o755 },
      );
      await chmod(pgRestore, 0o755);
      const stagingBase = path.join(project, "restore-tmp");
      await mkdir(stagingBase, { recursive: true, mode: 0o700 });
      const staleStaging = path.join(
        stagingBase,
        "lawlink-restore.stale",
      );
      await mkdir(staleStaging, { recursive: true, mode: 0o700 });
      const old = new Date("2026-01-01T00:00:00.000Z");
      await utimes(staleStaging, old, old);

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${mockBin}:${process.env.PATH ?? ""}`,
        TMPDIR: stagingBase,
        DATABASE_URL:
          "postgresql://lawlink:secret@localhost:5432/lawlink?schema=public",
        APP_STORAGE_DIR: storageDir,
        APP_IMPORT_DIR: importDir,
        BACKUP_PASSPHRASE: "synthetic-passphrase",
      };

      execFileSync(
        "bash",
        [path.join(process.cwd(), "scripts/backup.sh"), backupRoot],
        { cwd: project, env },
      );
      const [backupName] = await readdir(backupRoot);
      const backupPath = path.join(backupRoot, backupName);
      for (const name of [
        "database.dump.enc",
        "storage.tar.gz.enc",
        "imports.tar.gz.enc",
        "manifest.json",
        "SHA256SUMS",
      ]) {
        await expect(
          readFile(path.join(backupPath, name)),
        ).resolves.toBeDefined();
      }

      const stagedImports = path.join(project, "imports.verify.tar.gz");
      execFileSync("openssl", [
        "enc",
        "-d",
        "-aes-256-cbc",
        "-pbkdf2",
        "-in",
        path.join(backupPath, "imports.tar.gz.enc"),
        "-out",
        stagedImports,
        "-pass",
        "env:BACKUP_PASSPHRASE",
      ], { env });
      const entries = execFileSync("tar", ["tzf", stagedImports], {
        encoding: "utf8",
      });
      expect(entries).toContain(
        `enterprise-aiqicha/202612/${sourceHash}.xlsx`,
      );
      expect(entries).not.toContain(".work");

      const dryRun = execFileSync(
        "bash",
        [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
        {
          cwd: project,
          env: { ...env, BACKUP_RESTORE_DRY_RUN: "1" },
          encoding: "utf8",
        },
      );
      expect(dryRun).toContain("DRY_RUN_READY");
      expect(dryRun).not.toContain("恢复完成");
      await expect(readFile(staleStaging)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(pgRestoreMarker)).rejects.toMatchObject({
        code: "ENOENT",
      });

      const withoutPassphrase = { ...env };
      delete withoutPassphrase.BACKUP_PASSPHRASE;
      const missingPassphraseOutput = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
          {
            cwd: project,
            env: {
              ...withoutPassphrase,
              BACKUP_RESTORE_DRY_RUN: "1",
            },
            stdio: "pipe",
          },
        ),
      );
      expect(missingPassphraseOutput).not.toContain("恢复完成");

      const listFailureOutput = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
          {
            cwd: project,
            env: {
              ...env,
              BACKUP_RESTORE_DRY_RUN: "1",
              MOCK_PG_RESTORE_LIST_FAIL: "1",
            },
            stdio: "pipe",
          },
        ),
      );
      expect(listFailureOutput).not.toContain("恢复完成");
      await expect(readFile(pgRestoreMarker)).rejects.toMatchObject({
        code: "ENOENT",
      });

      await writeFile(
        path.join(backupPath, "storage.tar.gz.enc"),
        "corrupted",
      );
      const checksumFailureOutput = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
          {
            cwd: project,
            env: { ...env, BACKUP_RESTORE_DRY_RUN: "1" },
            stdio: "pipe",
          },
        ),
      );
      expect(checksumFailureOutput).not.toContain("恢复完成");
      await expect(readdir(stagingBase)).resolves.toEqual([]);
    }, 30_000);
  },
);
