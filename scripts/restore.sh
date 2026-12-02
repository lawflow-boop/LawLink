#!/bin/bash
# LawLink 数据恢复脚本
# 用法: ./scripts/restore.sh <备份目录>
# 加密备份需设置 BACKUP_PASSPHRASE；BACKUP_RESTORE_DRY_RUN=1 只做预检与 staging。

set -euo pipefail
umask 077

BACKUP_PATH="${1:?用法: $0 <备份目录路径>}"

if [ ! -d "$BACKUP_PATH" ]; then
  echo "错误: 备份目录不存在: $BACKUP_PATH" >&2
  exit 1
fi

if [ -f .env ]; then
  # shellcheck disable=SC1091
  source .env
fi

DB_URL="${DATABASE_URL:-}"
STORAGE_DIR="${APP_STORAGE_DIR:-./storage}"
IMPORT_DIR="${APP_IMPORT_DIR:-./imports}"
MANIFEST_FILE="${BACKUP_PATH}/manifest.json"
CHECKSUM_FILE="${BACKUP_PATH}/SHA256SUMS"
STAGING_BASE="${TMPDIR:-/tmp}"
STAGING_MAX_AGE_MINUTES="${BACKUP_RESTORE_STAGING_MAX_AGE_MINUTES:-360}"
STAGING_META=".lawlink-restore-meta"
CURRENT_UID=$(id -u)
LOCK_DIR="${BACKUP_RESTORE_LOCK_DIR:-${STAGING_BASE}/lawlink-restore-lock-${CURRENT_UID}}"
LOCK_FILE="${LOCK_DIR}/restore.lock"
STAGING_DIR=""

if ! [[ "$STAGING_MAX_AGE_MINUTES" =~ ^[1-9][0-9]*$ ]]; then
  echo "错误: BACKUP_RESTORE_STAGING_MAX_AGE_MINUTES 必须是正整数" >&2
  exit 1
fi

cleanup_current_staging() {
  local status=$?
  if [ -n "$STAGING_DIR" ] && [ -e "$STAGING_DIR" ]; then
    if ! rm -rf "$STAGING_DIR"; then
      echo "RESTORE_ERROR=STAGING_CLEANUP_FAILED" >&2
      if [ "$status" -eq 0 ]; then
        status=1
      fi
    fi
  fi
  exit "$status"
}

cleanup_expired_staging() {
  shopt -s nullglob
  local dir=""
  for dir in "$STAGING_BASE"/lawlink-restore.*; do
    [ -d "$dir" ] || continue
    if [ ! -O "$dir" ]; then
      echo "错误: 发现非当前用户所有的恢复 staging，拒绝继续" >&2
      return 1
    fi
    if [ -n "$(find "$dir" -maxdepth 0 -mmin +"$STAGING_MAX_AGE_MINUTES" -print -quit)" ]; then
      if ! rm -rf "$dir"; then
        echo "错误: 过期恢复 staging 清理失败，拒绝继续" >&2
        return 1
      fi
    fi
  done
  return 0
}

trap cleanup_current_staging EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

check_lock_paths() {
  if [ -L "$LOCK_DIR" ] || [ ! -d "$LOCK_DIR" ]; then
    echo "RESTORE_ERROR=UNSAFE_LOCK_PATH" >&2
    return 1
  fi
  if [ "$(stat -c '%u' "$LOCK_DIR")" != "$CURRENT_UID" ]; then
    echo "RESTORE_ERROR=UNSAFE_LOCK_PATH" >&2
    return 1
  fi
  if [ -e "$LOCK_FILE" ] || [ -L "$LOCK_FILE" ]; then
    if [ -L "$LOCK_FILE" ] || [ ! -f "$LOCK_FILE" ]; then
      echo "RESTORE_ERROR=UNSAFE_LOCK_PATH" >&2
      return 1
    fi
    if [ "$(stat -c '%u' "$LOCK_FILE")" != "$CURRENT_UID" ]; then
      echo "RESTORE_ERROR=UNSAFE_LOCK_PATH" >&2
      return 1
    fi
  fi
}

if [ -e "$LOCK_DIR" ] || [ -L "$LOCK_DIR" ]; then
  check_lock_paths
else
  mkdir -p "$LOCK_DIR"
fi
chmod 700 "$LOCK_DIR"
check_lock_paths
exec 9>>"$LOCK_FILE"
chmod 600 "$LOCK_FILE"
if ! flock -n 9; then
  echo "RESTORE_ERROR=RESTORE_LOCKED" >&2
  exit 1
fi

if ! cleanup_expired_staging; then
  exit 1
fi

if [ -z "$DB_URL" ]; then
  echo "错误: DATABASE_URL 未设置" >&2
  exit 1
fi
if [ ! -f "$MANIFEST_FILE" ]; then
  echo "错误: manifest.json 缺失" >&2
  exit 1
fi
if [ ! -f "$CHECKSUM_FILE" ]; then
  echo "错误: SHA256SUMS 缺失，拒绝恢复" >&2
  exit 1
fi

DB_HOST=$(echo "$DB_URL" | sed -E 's/.*@([^:]+):.*/\1/')
DB_PORT=$(echo "$DB_URL" | sed -E 's/.*:([0-9]+)\/.*/\1/')
DB_NAME=$(echo "$DB_URL" | sed -E 's/.*\/([^?]+).*/\1/')
DB_USER=$(echo "$DB_URL" | sed -E 's/.*:\/\/([^:]+):.*/\1/')
DB_PASS=$(echo "$DB_URL" | sed -E 's/.*:\/\/[^:]+:([^@]+)@.*/\1/')

node - "$MANIFEST_FILE" <<'NODE'
const fs = require("node:fs");
const manifestPath = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
if (!manifest || typeof manifest !== "object") throw new Error("manifest 不是对象");
if (!Array.isArray(manifest.files)) throw new Error("manifest.files 缺失");
if (!Array.isArray(manifest.restore_order)) throw new Error("manifest.restore_order 缺失");
for (const name of ["database.dump", "storage.tar.gz"]) {
  if (!manifest.restore_order.includes(name)) throw new Error(`restore_order 缺少 ${name}`);
}
NODE

(
  cd "$BACKUP_PATH"
  sha256sum -c SHA256SUMS
)

artifact_for() {
  local name="$1"
  if [ -f "${BACKUP_PATH}/${name}.enc" ]; then
    printf '%s\n' "${BACKUP_PATH}/${name}.enc"
  elif [ -f "${BACKUP_PATH}/${name}" ]; then
    printf '%s\n' "${BACKUP_PATH}/${name}"
  fi
}

DB_ARTIFACT=$(artifact_for database.dump)
STORAGE_ARTIFACT=$(artifact_for storage.tar.gz)
IMPORT_ARTIFACT=$(artifact_for imports.tar.gz)

if [ -z "$DB_ARTIFACT" ]; then
  echo "错误: 数据库备份缺失" >&2
  exit 1
fi
if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  for artifact in "$DB_ARTIFACT" "$STORAGE_ARTIFACT" "$IMPORT_ARTIFACT"; do
    case "$artifact" in
      *.enc)
        echo "错误: 加密备份缺少 BACKUP_PASSPHRASE" >&2
        exit 1
        ;;
    esac
  done
fi

STAGING_DIR=$(mktemp -d "${STAGING_BASE}/lawlink-restore.XXXXXX")
chmod 700 "$STAGING_DIR"
printf '%s\n%s\n' "$$" "$(date -Iseconds)" > "${STAGING_DIR}/${STAGING_META}"
chmod 600 "${STAGING_DIR}/${STAGING_META}"

stage_artifact() {
  local name="$1"
  local artifact="$2"
  local required="$3"
  if [ -z "$artifact" ]; then
    if [ "$required" = "true" ]; then
      echo "错误: 缺少 ${name}" >&2
      exit 1
    fi
    return 0
  fi
  case "$artifact" in
    *.enc)
      openssl enc -d -aes-256-cbc -pbkdf2 \
        -in "$artifact" \
        -out "${STAGING_DIR}/${name}" \
        -pass env:BACKUP_PASSPHRASE
      ;;
    *)
      cp "$artifact" "${STAGING_DIR}/${name}"
      ;;
  esac
  chmod 600 "${STAGING_DIR}/${name}"
}

stage_artifact database.dump "$DB_ARTIFACT" true
stage_artifact storage.tar.gz "$STORAGE_ARTIFACT" false
stage_artifact imports.tar.gz "$IMPORT_ARTIFACT" false

if [ -f "${STAGING_DIR}/storage.tar.gz" ]; then
  tar tzf "${STAGING_DIR}/storage.tar.gz" >/dev/null
fi
if [ -f "${STAGING_DIR}/imports.tar.gz" ]; then
  tar tzf "${STAGING_DIR}/imports.tar.gz" >/dev/null
fi
pg_restore --list "${STAGING_DIR}/database.dump" >/dev/null

if [ "${BACKUP_RESTORE_DRY_RUN:-}" = "1" ]; then
  echo "DRY_RUN_READY"
  exit 0
fi

echo "=== LawLink 数据恢复 ==="
echo "备份: ${BACKUP_PATH}"
echo "目标数据库: ${DB_NAME}@${DB_HOST}:${DB_PORT}"
echo ""
echo "⚠️  警告: 此操作将覆盖当前数据库和文件存储！"
read -p "确认继续？(输入 YES): " CONFIRM
if [ "$CONFIRM" != "YES" ]; then
  echo "已取消"
  exit 0
fi

# 所有源文件已在 staging 完成解密、SHA256 与 tar 可读性验证。
# 从这里开始才允许执行破坏性的 pg_restore --clean。
echo "[1/3] 恢复数据库..."
PGPASSWORD="$DB_PASS" pg_restore \
  -h "$DB_HOST" \
  -p "$DB_PORT" \
  -U "$DB_USER" \
  -d "$DB_NAME" \
  --clean \
  --if-exists \
  --no-owner \
  "${STAGING_DIR}/database.dump"

echo "[2/3] 恢复文件存储..."
if [ -f "${STAGING_DIR}/storage.tar.gz" ]; then
  tar xzf "${STAGING_DIR}/storage.tar.gz" \
    -C "$(dirname "$STORAGE_DIR" 2>/dev/null || echo ".")"
else
  echo "  跳过: 备份中无文件存储"
fi

echo "[3/3] 恢复企业导入源文件..."
if [ -f "${STAGING_DIR}/imports.tar.gz" ]; then
  mkdir -p "$IMPORT_DIR"
  tar xzf "${STAGING_DIR}/imports.tar.gz" -C "$IMPORT_DIR"
else
  echo "  跳过: 备份中无企业导入源文件"
fi

echo ""
echo "=== 恢复完成 ==="
