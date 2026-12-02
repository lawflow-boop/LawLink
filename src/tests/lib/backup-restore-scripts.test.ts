// @vitest-environment node
import {
  execFileSync,
  spawn,
  spawnSync,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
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

function waitForProcessOutput(
  child: ReturnType<typeof spawn>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("等待 restore 锁进程超时")),
      10_000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdout?.once("data", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function backupFailureHarness() {
  const project = await mkdtemp(
    path.join(tmpdir(), "lawlink-backup-failure-"),
  );
  tempDirectories.push(project);
  const mockBin = path.join(project, "mock-bin");
  const storageDir = path.join(project, "storage");
  const importDir = path.join(project, "imports");
  const backupRoot = path.join(project, "backups");
  await mkdir(mockBin, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await mkdir(
    path.join(importDir, "enterprise-aiqicha", "202612"),
    { recursive: true },
  );
  await writeFile(path.join(storageDir, "attachment.txt"), "attachment");
  const source = Buffer.from("failure-source");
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

  const pgDump = path.join(mockBin, "pg_dump");
  await writeFile(
    pgDump,
    `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-f" ]; then out="$2"; shift 2; else shift; fi
done
printf partial > "$out"
if [ "\${MOCK_PG_DUMP_FAIL:-}" = "1" ]; then exit 1; fi
`,
    { mode: 0o755 },
  );
  await chmod(pgDump, 0o755);
  const realTar = execFileSync("bash", ["-c", "command -v tar"], {
    encoding: "utf8",
  }).trim();
  const tarMock = path.join(mockBin, "tar");
  await writeFile(
    tarMock,
    `#!/bin/sh
output=""
case "$1" in *f*) output="$2" ;; esac
case " $* " in
  *"storage.tar.gz"*)
    if [ "\${MOCK_STORAGE_TAR_FAIL:-}" = "1" ]; then
      printf partial > "$output"; exit 1
    fi ;;
  *"imports.tar.gz"*)
    if [ "\${MOCK_IMPORTS_TAR_FAIL:-}" = "1" ]; then
      printf partial > "$output"; exit 1
    fi ;;
esac
exec "${realTar}" "$@"
`,
    { mode: 0o755 },
  );
  await chmod(tarMock, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${mockBin}:${process.env.PATH ?? ""}`,
    DATABASE_URL:
      "postgresql://lawlink:secret@localhost:5432/lawlink?schema=public",
    APP_STORAGE_DIR: storageDir,
    APP_IMPORT_DIR: importDir,
    BACKUP_PASSPHRASE: "synthetic-passphrase",
    BACKUP_ALLOW_PLAINTEXT: "false",
  };
  return { project, env, backupRoot };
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
if [ -n "\${PG_DUMP_MARKER:-}" ]; then
  printf called > "$PG_DUMP_MARKER"
fi
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-f" ]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
printf 'partial-or-complete-pg-dump' > "$out"
if [ "\${MOCK_PG_DUMP_FAIL:-}" = "1" ]; then
  exit 1
fi
`,
        { mode: 0o755 },
      );
      await chmod(pgDump, 0o755);
      const realTar = execFileSync("bash", ["-c", "command -v tar"], {
        encoding: "utf8",
      }).trim();
      const tarMock = path.join(mockBin, "tar");
      await writeFile(
        tarMock,
        `#!/bin/sh
output=""
case "$1" in
  *f*) output="$2" ;;
esac
case " $* " in
  *"storage.tar.gz"*)
    if [ "\${MOCK_STORAGE_TAR_FAIL:-}" = "1" ]; then
      printf partial > "$output"
      exit 1
    fi
    ;;
  *"imports.tar.gz"*)
    if [ "\${MOCK_IMPORTS_TAR_FAIL:-}" = "1" ]; then
      printf partial > "$output"
      exit 1
    fi
    ;;
esac
exec "${realTar}" "$@"
`,
        { mode: 0o755 },
      );
      await chmod(tarMock, 0o755);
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
      await writeFile(
        path.join(staleStaging, ".lawlink-restore-meta"),
        `2147483647\n2026-01-01T00:00:00.000Z\n`,
        { mode: 0o600 },
      );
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
        BACKUP_ALLOW_PLAINTEXT: "false",
        PG_DUMP_MARKER: path.join(project, "pg_dump-called"),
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
      if (process.platform !== "win32") {
        expect((await stat(backupPath)).mode & 0o777).toBe(0o700);
        for (const name of await readdir(backupPath)) {
          expect((await stat(path.join(backupPath, name))).mode & 0o777).toBe(
            0o600,
          );
        }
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

      const activeStaging = path.join(
        stagingBase,
        "lawlink-restore.active",
      );
      await mkdir(activeStaging, { recursive: true, mode: 0o700 });
      await writeFile(
        path.join(activeStaging, ".lawlink-restore-meta"),
        `${process.pid}\n${new Date().toISOString()}\n`,
        { mode: 0o600 },
      );
      await utimes(activeStaging, old, old);
      execFileSync(
        "bash",
        [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
        {
          cwd: project,
          env: { ...env, BACKUP_RESTORE_DRY_RUN: "1" },
        },
      );
      await expect(stat(activeStaging)).rejects.toMatchObject({
        code: "ENOENT",
      });

      const competitionLockDir = path.join(
        stagingBase,
        "restore-competition-lock",
      );
      await mkdir(competitionLockDir, { recursive: true, mode: 0o700 });
      const competitionLock = path.join(
        competitionLockDir,
        "restore.lock",
      );
      const lockHolder = spawn(
        "bash",
        [
          "-c",
          'exec 9>"$1"; flock -n 9 || exit 2; printf locked; sleep 20',
          "lock-holder",
          competitionLock,
        ],
        {
          cwd: project,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      try {
        await waitForProcessOutput(lockHolder);
        const lockFailure = runExpectFailure(() =>
          execFileSync(
            "bash",
            [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
            {
              cwd: project,
              env: {
                ...env,
                BACKUP_RESTORE_DRY_RUN: "1",
                BACKUP_RESTORE_LOCK_DIR: competitionLockDir,
              },
              stdio: "pipe",
            },
          ),
        );
        expect(lockFailure).toContain("RESTORE_ERROR=RESTORE_LOCKED");
        expect(lockFailure).not.toContain("恢复完成");
      } finally {
        lockHolder.kill("SIGTERM");
      }

      const realLockDir = path.join(stagingBase, "real-lock-dir");
      const symlinkLockDir = path.join(stagingBase, "symlink-lock-dir");
      await mkdir(realLockDir, { recursive: true, mode: 0o700 });
      await symlink(realLockDir, symlinkLockDir, "dir");
      const unsafeLockOutput = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
          {
            cwd: project,
            env: {
              ...env,
              BACKUP_RESTORE_DRY_RUN: "1",
              BACKUP_RESTORE_LOCK_DIR: symlinkLockDir,
            },
            stdio: "pipe",
          },
        ),
      );
      expect(unsafeLockOutput).toContain(
        "RESTORE_ERROR=UNSAFE_LOCK_PATH",
      );
      expect(unsafeLockOutput).not.toContain("恢复完成");

      const lockFileSymlinkDir = path.join(
        stagingBase,
        "lock-file-symlink-dir",
      );
      const lockTarget = path.join(stagingBase, "lock-target");
      await mkdir(lockFileSymlinkDir, { recursive: true, mode: 0o700 });
      await writeFile(lockTarget, "target", { mode: 0o600 });
      await symlink(
        lockTarget,
        path.join(lockFileSymlinkDir, "restore.lock"),
        "file",
      );
      const unsafeLockFileOutput = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
          {
            cwd: project,
            env: {
              ...env,
              BACKUP_RESTORE_DRY_RUN: "1",
              BACKUP_RESTORE_LOCK_DIR: lockFileSymlinkDir,
            },
            stdio: "pipe",
          },
        ),
      );
      expect(unsafeLockFileOutput).toContain(
        "RESTORE_ERROR=UNSAFE_LOCK_PATH",
      );
      expect(unsafeLockFileOutput).not.toContain("恢复完成");

      const failingRmBin = path.join(project, "failing-rm-bin");
      await mkdir(failingRmBin, { recursive: true });
      const failingRm = path.join(failingRmBin, "rm");
      await writeFile(failingRm, "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      await chmod(failingRm, 0o755);
      const cleanupFailure = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
          {
            cwd: project,
            env: {
              ...env,
              BACKUP_RESTORE_DRY_RUN: "1",
              PATH: `${failingRmBin}:${env.PATH ?? ""}`,
            },
            stdio: "pipe",
          },
        ),
      );
      expect(cleanupFailure).toContain(
        "RESTORE_ERROR=STAGING_CLEANUP_FAILED",
      );
      expect(cleanupFailure).not.toContain(project);
      expect(cleanupFailure).not.toContain("恢复完成");
      const residualStaging = (await readdir(stagingBase)).find((name) =>
        name.startsWith("lawlink-restore."),
      );
      expect(residualStaging).toBeTruthy();
      const residualPath = path.join(stagingBase, residualStaging!);
      const residualMeta = await readFile(
        path.join(residualPath, ".lawlink-restore-meta"),
        "utf8",
      );
      expect(residualMeta).toMatch(
        /^[1-9][0-9]*\n[^\n]+\n$/,
      );
      expect((await stat(residualPath)).mode & 0o777).toBe(0o700);
      expect(
        (await stat(path.join(residualPath, ".lawlink-restore-meta")))
          .mode & 0o777,
      ).toBe(0o600);
      for (const name of await readdir(stagingBase)) {
        if (name.startsWith("lawlink-restore.")) {
          await rm(path.join(stagingBase, name), {
            recursive: true,
            force: true,
          });
        }
      }

      const preservedFailure = spawnSync(
        "bash",
        [path.join(process.cwd(), "scripts/restore.sh"), backupPath],
        {
          cwd: project,
          env: {
            ...env,
            BACKUP_RESTORE_DRY_RUN: "1",
            MOCK_PG_RESTORE_LIST_FAIL: "1",
            PATH: `${failingRmBin}:${env.PATH ?? ""}`,
          },
          encoding: "utf8",
        },
      );
      expect(preservedFailure.status).toBe(1);
      const preservedOutput = [
        preservedFailure.stdout,
        preservedFailure.stderr,
      ].join("\n");
      expect(preservedOutput).toContain(
        "RESTORE_ERROR=STAGING_CLEANUP_FAILED",
      );
      expect(preservedOutput).not.toContain("恢复完成");
      for (const name of await readdir(stagingBase)) {
        if (name.startsWith("lawlink-restore.")) {
          await rm(path.join(stagingBase, name), {
            recursive: true,
            force: true,
          });
        }
      }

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
      await expect(
        (await readdir(stagingBase)).filter((name) =>
          name.startsWith("lawlink-restore."),
        ),
      ).toEqual([]);

      const pgDumpMarker = path.join(project, "pg_dump-called");
      await rm(pgDumpMarker, { force: true });
      const plaintextRoot = path.join(project, "plaintext-backups");
      const noPassphraseEnv: NodeJS.ProcessEnv = {
        ...env,
        BACKUP_ALLOW_PLAINTEXT: "false",
      };
      delete noPassphraseEnv.BACKUP_PASSPHRASE;
      const plaintextFailure = runExpectFailure(() =>
        execFileSync(
          "bash",
          [path.join(process.cwd(), "scripts/backup.sh"), plaintextRoot],
          {
            cwd: project,
            env: noPassphraseEnv,
            stdio: "pipe",
          },
        ),
      );
      expect(plaintextFailure).toContain(
        "BACKUP_ERROR=PLAINTEXT_NOT_ALLOWED",
      );
      await expect(readFile(pgDumpMarker)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        import("node:fs/promises").then(({ stat }) => stat(plaintextRoot)),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const failingBin = path.join(project, "failing-bin");
      await mkdir(failingBin, { recursive: true });
      const failingOpenSsl = path.join(failingBin, "openssl");
      await writeFile(failingOpenSsl, "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      await chmod(failingOpenSsl, 0o755);
      const encryptionFailureRoot = path.join(
        project,
        "encryption-failure-backups",
      );
      const encryptionHistorical = path.join(
        encryptionFailureRoot,
        "historical-backup",
      );
      await mkdir(encryptionHistorical, { recursive: true, mode: 0o700 });
      await writeFile(
        path.join(encryptionHistorical, "keep.txt"),
        "historical",
        { mode: 0o600 },
      );
      const encryptionFailure = runExpectFailure(() =>
        execFileSync(
          "bash",
          [
            path.join(process.cwd(), "scripts/backup.sh"),
            encryptionFailureRoot,
          ],
          {
            cwd: project,
            env: {
              ...env,
              PATH: `${failingBin}:${mockBin}:${process.env.PATH ?? ""}`,
            },
            stdio: "pipe",
          },
        ),
      );
      expect(encryptionFailure).toContain(
        "BACKUP_ERROR=ENCRYPTION_FAILED",
      );
      expect(encryptionFailure).not.toContain("备份完成");
      await expect(readdir(encryptionFailureRoot)).resolves.toEqual([
        "historical-backup",
      ]);
      await expect(
        readFile(path.join(encryptionHistorical, "keep.txt")),
      ).resolves.toEqual(Buffer.from("historical"));
    }, 30_000);
  },
);

describe.skipIf(process.platform === "win32")(
  "backup 中途失败清理",
  () => {
    it.each([
      ["pg_dump", "MOCK_PG_DUMP_FAIL", "BACKUP_ERROR=PG_DUMP_FAILED"],
      [
        "storage tar",
        "MOCK_STORAGE_TAR_FAIL",
        "BACKUP_ERROR=STORAGE_ARCHIVE_FAILED",
      ],
      [
        "imports tar",
        "MOCK_IMPORTS_TAR_FAIL",
        "BACKUP_ERROR=IMPORTS_ARCHIVE_FAILED",
      ],
    ])(
      "%s 失败时删除本次目录并保留历史备份",
      async (_label, flag, expected) => {
        const { project, env, backupRoot } =
          await backupFailureHarness();
        const historical = path.join(backupRoot, "historical-backup");
        await mkdir(historical, { recursive: true, mode: 0o700 });
        await writeFile(
          path.join(historical, "keep.txt"),
          "historical",
          { mode: 0o600 },
        );

        const output = runExpectFailure(() =>
          execFileSync(
            "bash",
            [path.join(process.cwd(), "scripts/backup.sh"), backupRoot],
            {
              cwd: project,
              env: { ...env, [flag]: "1" },
              stdio: "pipe",
            },
          ),
        );

        expect(output).toContain(expected);
        expect(output).not.toContain("备份完成");
        await expect(readdir(backupRoot)).resolves.toEqual([
          "historical-backup",
        ]);
        await expect(
          readFile(path.join(historical, "keep.txt")),
        ).resolves.toEqual(Buffer.from("historical"));
      },
      30_000,
    );
  },
);
