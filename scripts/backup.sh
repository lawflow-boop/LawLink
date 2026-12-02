#!/bin/bash
# LawLink 数据库 + 文件存储备份脚本
# 用法: ./scripts/backup.sh [/备份/目录]
# 默认备份到 ./backups/

set -euo pipefail
umask 077

BACKUP_DIR="${1:-./backups}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_PATH="${BACKUP_DIR}/${TIMESTAMP}"

# 从 .env 读取数据库配置
if [ -f .env ]; then
  source .env
fi

DB_URL="${DATABASE_URL:-}"
# 2026-09-20 第六轮体检 P1-1：改读 APP_STORAGE_DIR（与应用和 compose 一致）。
# 此前读 STORAGE_PATH——该变量在应用侧不存在，自定义存储目录时会静默打包空目录。
STORAGE_DIR="${APP_STORAGE_DIR:-./storage}"
IMPORT_DIR="${APP_IMPORT_DIR:-./imports}"

if [ -z "$DB_URL" ]; then
  echo "错误: DATABASE_URL 未设置"
  exit 1
fi
if [ -z "${BACKUP_PASSPHRASE:-}" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-}" != "true" ]; then
  echo "BACKUP_ERROR=PLAINTEXT_NOT_ALLOWED" >&2
  exit 1
fi

# 从 DATABASE_URL 解析连接参数
# 格式: postgresql://user:password@host:port/database
DB_HOST=$(echo "$DB_URL" | sed -E 's/.*@([^:]+):.*/\1/')
DB_PORT=$(echo "$DB_URL" | sed -E 's/.*:([0-9]+)\/.*/\1/')
DB_NAME=$(echo "$DB_URL" | sed -E 's/.*\/([^?]+).*/\1/')
DB_USER=$(echo "$DB_URL" | sed -E 's/.*:\/\/([^:]+):.*/\1/')
DB_PASS=$(echo "$DB_URL" | sed -E 's/.*:\/\/[^:]+:([^@]+)@.*/\1/')

mkdir -p "$BACKUP_DIR"
BACKUP_BASE_REAL=$(cd "$BACKUP_DIR" && pwd -P)
if [ "$BACKUP_BASE_REAL" = "/" ]; then
  echo "BACKUP_ERROR=UNSAFE_BACKUP_DIR" >&2
  exit 1
fi
if [ -e "$BACKUP_PATH" ] || [ -L "$BACKUP_PATH" ]; then
  echo "BACKUP_ERROR=BACKUP_PATH_EXISTS" >&2
  exit 1
fi
mkdir "$BACKUP_PATH"
chmod 700 "$BACKUP_PATH"

BACKUP_SUCCESS=false
BACKUP_ERROR_EMITTED=false
BACKUP_STAGE="setup"
cleanup_incomplete_backup() {
  local status=$?
  local cleanup_failed=false
  if [ "$BACKUP_SUCCESS" != "true" ]; then
    if [ -n "${BACKUP_PATH:-}" ] &&
      [ "$BACKUP_PATH" != "/" ] &&
      [ "$BACKUP_PATH" != "$BACKUP_BASE_REAL" ] &&
      [ -d "$BACKUP_PATH" ]; then
      local current_real
      current_real=$(cd "$BACKUP_PATH" && pwd -P)
      if [ "$(dirname "$current_real")" = "$BACKUP_BASE_REAL" ] &&
        [ "$(basename "$current_real")" = "$(basename "$BACKUP_PATH")" ]; then
        if ! rm -rf -- "$current_real"; then
          echo "BACKUP_ERROR=INCOMPLETE_CLEANUP_FAILED" >&2
          cleanup_failed=true
        fi
      else
        echo "BACKUP_ERROR=UNSAFE_CLEANUP_PATH" >&2
        cleanup_failed=true
      fi
    fi
    if [ "$BACKUP_ERROR_EMITTED" != "true" ]; then
      case "$BACKUP_STAGE" in
        pg_dump) echo "BACKUP_ERROR=PG_DUMP_FAILED" >&2 ;;
        storage_archive) echo "BACKUP_ERROR=STORAGE_ARCHIVE_FAILED" >&2 ;;
        imports_archive) echo "BACKUP_ERROR=IMPORTS_ARCHIVE_FAILED" >&2 ;;
        manifest) echo "BACKUP_ERROR=MANIFEST_WRITE_FAILED" >&2 ;;
        checksums) echo "BACKUP_ERROR=CHECKSUM_FAILED" >&2 ;;
        *) echo "BACKUP_ERROR=UNEXPECTED_EXIT" >&2 ;;
      esac
    fi
  fi
  if [ "$status" -eq 0 ]; then
    if [ "$BACKUP_SUCCESS" != "true" ] || [ "$cleanup_failed" = "true" ]; then
      status=1
    fi
  fi
  exit "$status"
}
trap cleanup_incomplete_backup EXIT

echo "=== LawLink 备份 ${TIMESTAMP} ==="
echo "数据库: ${DB_NAME}@${DB_HOST}:${DB_PORT}"
echo "存储目录: ${STORAGE_DIR}"
echo "企业导入目录: ${IMPORT_DIR}"
echo ""

# 1. pg_dump（设置了 BACKUP_PASSPHRASE 时产物整体加密，见第 4 步）
echo "[1/4] 导出数据库..."
BACKUP_STAGE="pg_dump"
PGPASSWORD="$DB_PASS" pg_dump \
  -h "$DB_HOST" \
  -p "$DB_PORT" \
  -U "$DB_USER" \
  -d "$DB_NAME" \
  --format=custom \
  --compress=6 \
  -f "${BACKUP_PATH}/database.dump"
echo "  数据库备份完成: $(du -sh "${BACKUP_PATH}/database.dump" | cut -f1)"

# 2. 文件存储
echo "[2/4] 打包文件存储..."
BACKUP_STAGE="storage_archive"
if [ -d "$STORAGE_DIR" ]; then
  tar czf "${BACKUP_PATH}/storage.tar.gz" -C "$(dirname "$STORAGE_DIR")" "$(basename "$STORAGE_DIR")"
  echo "  文件存储备份完成: $(du -sh "${BACKUP_PATH}/storage.tar.gz" | cut -f1)"
else
  echo "  跳过: 存储目录不存在"
fi

# 3. 企业导入源文件（只备份正式 xlsx，排除私有 .work 快照）
echo "[3/4] 打包企业导入源文件..."
BACKUP_STAGE="imports_archive"
if [ -d "${IMPORT_DIR}/enterprise-aiqicha" ]; then
  IMPORT_LIST="$(cd "$BACKUP_PATH" && pwd)/imports.list"
  (
    cd "$IMPORT_DIR"
    find enterprise-aiqicha -type f \
      ! -path 'enterprise-aiqicha/.work/*' \
      -path 'enterprise-aiqicha/[0-9][0-9][0-9][0-9][0-9][0-9]/*.xlsx' \
      -print
  ) > "$IMPORT_LIST"
  if [ -s "$IMPORT_LIST" ]; then
    tar czf "${BACKUP_PATH}/imports.tar.gz" -C "$IMPORT_DIR" -T "$IMPORT_LIST"
    echo "  企业导入源文件备份完成: $(du -sh "${BACKUP_PATH}/imports.tar.gz" | cut -f1)"
  else
    echo "  跳过: 无正式企业导入源文件"
  fi
  rm -f "$IMPORT_LIST"
else
  echo "  跳过: 企业导入目录不存在"
fi

# 4. 元信息
echo "[4/4] 写入元信息..."
BACKUP_STAGE="manifest"
ENCRYPTED="false"
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  ENCRYPTED="true"
fi
FILES_JSON='    {"name": "database.dump", "type": "pg_dump custom compressed"},
    {"name": "storage.tar.gz", "type": "tar gzip"}'
if [ -f "${BACKUP_PATH}/imports.tar.gz" ]; then
  FILES_JSON="${FILES_JSON},
    {\"name\": \"imports.tar.gz\", \"type\": \"tar gzip; formal AIQICHA xlsx only\"}"
fi
cat > "${BACKUP_PATH}/manifest.json" << EOF
{
  "timestamp": "${TIMESTAMP}",
  "date": "$(date -Iseconds)",
  "database": "${DB_NAME}",
  "storage_path": "${STORAGE_DIR}",
  "imports_path": "${IMPORT_DIR}",
  "restore_order": ["database.dump", "storage.tar.gz", "imports.tar.gz"],
  "encrypted": "${ENCRYPTED}",
  "files": [
${FILES_JSON}
  ]
}
EOF

# 4. 整包加密（可选但强烈建议）
# 备份含密码哈希、AES-GCM 密文与恢复码哈希；与主密钥同机的明文备份等于
# 全量解密。设置 BACKUP_PASSPHRASE（环境变量或 .env）即用 openssl 加密；
# 恢复命令：openssl enc -d -aes-256-cbc -pbkdf2 -in <file>.enc -out <file>
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  echo "[附加] 加密备份产物..."
  cleanup_backup_artifacts() {
    rm -f \
      "${BACKUP_PATH}/database.dump" \
      "${BACKUP_PATH}/database.dump.enc" \
      "${BACKUP_PATH}/storage.tar.gz" \
      "${BACKUP_PATH}/storage.tar.gz.enc" \
      "${BACKUP_PATH}/imports.tar.gz" \
      "${BACKUP_PATH}/imports.tar.gz.enc" \
      "${BACKUP_PATH}/imports.list" \
      "${BACKUP_PATH}/manifest.json" \
      "${BACKUP_PATH}/SHA256SUMS"
  }
  for f in database.dump storage.tar.gz imports.tar.gz; do
    if [ -f "${BACKUP_PATH}/${f}" ]; then
      if ! openssl enc -aes-256-cbc -pbkdf2 -salt \
        -in "${BACKUP_PATH}/${f}" \
        -out "${BACKUP_PATH}/${f}.enc" \
        -pass env:BACKUP_PASSPHRASE; then
        if cleanup_backup_artifacts; then
          echo "BACKUP_ERROR=ENCRYPTION_FAILED" >&2
        else
          echo "BACKUP_ERROR=ENCRYPTION_CLEANUP_FAILED" >&2
        fi
        BACKUP_ERROR_EMITTED=true
        exit 1
      fi
      if ! rm -f "${BACKUP_PATH}/${f}"; then
        cleanup_backup_artifacts || true
        echo "BACKUP_ERROR=ENCRYPTION_CLEANUP_FAILED" >&2
        BACKUP_ERROR_EMITTED=true
        exit 1
      fi
      echo "  已加密: ${f}.enc"
    fi
  done
elif [ "${BACKUP_ALLOW_PLAINTEXT:-}" != "true" ]; then
  echo "BACKUP_ERROR=PLAINTEXT_NOT_ALLOWED" >&2
  exit 1
else
  echo "警告: 已显式允许明文备份（BACKUP_ALLOW_PLAINTEXT=true）。"
fi

BACKUP_STAGE="checksums"
CHECKSUM_FILES="manifest.json"
for f in database.dump storage.tar.gz imports.tar.gz; do
  if [ -f "${BACKUP_PATH}/${f}.enc" ]; then
    CHECKSUM_FILES="${CHECKSUM_FILES} ${f}.enc"
  elif [ -f "${BACKUP_PATH}/${f}" ]; then
    CHECKSUM_FILES="${CHECKSUM_FILES} ${f}"
  fi
done
(
  cd "$BACKUP_PATH"
  sha256sum $CHECKSUM_FILES > SHA256SUMS
)

BACKUP_SUCCESS=true
trap - EXIT

echo ""
echo "=== 备份完成 ==="
echo "路径: ${BACKUP_PATH}"
echo "总大小: $(du -sh "$BACKUP_PATH" | cut -f1)"
echo ""
echo "建议: 将 ${BACKUP_PATH} 上传到异地存储（S3 / OSS / 其他服务器）"
