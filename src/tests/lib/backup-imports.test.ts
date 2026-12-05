// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("企业导入源文件备份与恢复契约", () => {
  it("backup.sh 备份正式 xlsx、排除 .work 并写入 manifest", async () => {
    const backup = await fs.readFile(
      path.join(process.cwd(), "scripts/backup.sh"),
      "utf8",
    );
    expect(backup).toContain('IMPORT_DIR="${APP_IMPORT_DIR:-./imports}"');
    expect(backup).toContain("imports.tar.gz");
    expect(backup).toContain("enterprise-aiqicha/.work");
    expect(backup).toContain('"imports_path"');
    expect(backup).toContain("database.dump storage.tar.gz imports.tar.gz");
    expect(backup).toContain("sha256sum $CHECKSUM_FILES > SHA256SUMS");
    expect(backup).toContain("BACKUP_ERROR=PLAINTEXT_NOT_ALLOWED");
    expect(backup).toContain("BACKUP_ERROR=ENCRYPTION_FAILED");
    expect(backup).toContain("cleanup_backup_artifacts");
    expect(backup).toContain("BACKUP_ERROR=ENCRYPTION_CLEANUP_FAILED");
    expect(backup.indexOf("PLAINTEXT_NOT_ALLOWED")).toBeLessThan(
      backup.indexOf('pg_dump \\'),
    );
    expect(backup).toContain("umask 077");
    expect(backup).toContain("trap cleanup_incomplete_backup EXIT");
    expect(backup).toContain("trap - EXIT");
    expect(backup).toContain("BACKUP_ERROR=PG_DUMP_FAILED");
    expect(backup).toContain("BACKUP_ERROR=STORAGE_ARCHIVE_FAILED");
    expect(backup).toContain("BACKUP_ERROR=IMPORTS_ARCHIVE_FAILED");
    expect(backup).toContain(
      '[ "$BACKUP_PATH" != "/" ]',
    );
    expect(backup).not.toContain('rm -rf "$BACKUP_DIR"');
  });

  it("restore.sh 使用 APP_IMPORT_DIR 并恢复 imports 归档", async () => {
    const restore = await fs.readFile(
      path.join(process.cwd(), "scripts/restore.sh"),
      "utf8",
    );
    expect(restore).toContain(
      'IMPORT_DIR="${APP_IMPORT_DIR:-./imports}"',
    );
    expect(restore).toContain("imports.tar.gz");
    expect(restore).toContain("APP_STORAGE_DIR");
    expect(restore).toContain("BACKUP_PASSPHRASE");
    expect(restore).toContain("sha256sum -c SHA256SUMS");
    expect(restore).toContain("BACKUP_RESTORE_DRY_RUN");
    expect(restore).toContain("DRY_RUN_READY");
    expect(restore).toContain("pg_restore --list");
    expect(restore).toContain("trap cleanup_current_staging EXIT");
    expect(restore).toContain("trap 'exit 130' INT");
    expect(restore).toContain("chmod 700 \"$STAGING_DIR\"");
    expect(restore).toContain(
      'BACKUP_RESTORE_STAGING_MAX_AGE_MINUTES:-360',
    );
    expect(restore).toContain("RESTORE_ERROR=STAGING_CLEANUP_FAILED");
    expect(restore).toContain("umask 077");
    expect(restore).toContain("RESTORE_ERROR=RESTORE_LOCKED");
    expect(restore).toContain("flock -n 9");
    expect(restore).toContain(".lawlink-restore-meta");
    expect(restore).toContain(
      `printf '%s\\n%s\\n' "$$" "$(date -Iseconds)"`,
    );
    expect(restore).toContain("lawlink-restore-lock-${CURRENT_UID}");
    expect(restore).toContain('stat -c \'%u\' "$LOCK_DIR"');
    expect(restore).toContain("RESTORE_ERROR=UNSAFE_LOCK_PATH");
    expect(restore).toContain('[ -L "$LOCK_FILE" ]');
    expect(restore).not.toContain('kill -0 "$pid"');
  });
});
