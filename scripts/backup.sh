#!/bin/bash
# 用法：bash scripts/backup.sh [备份目录]。设置 BACKUP_PASSPHRASE 时直接生成密文。
set -euo pipefail
source "$(dirname "$0")/backup-common.sh"

base="${1:-./backups}"
timestamp=$(date +%Y%m%d_%H%M%S)
[[ -d "$APP_STORAGE_DIR" ]] || { echo "本地附件目录不存在，备份中止。" >&2; exit 1; }
storage=$(cd "$APP_STORAGE_DIR" && pwd -P)
mkdir -p "$base"
base=$(cd "$base" && pwd -P)
if [[ "$storage" == / || "$base/" == "$storage/"* || -e "$base/$timestamp" ]]; then
  echo "备份目录不能位于附件目录内，也不能覆盖已有备份。" >&2
  exit 1
fi
# 定时保留策略只识别已完成的时间戳目录。
stage="$base/.$timestamp.partial"
mkdir "$stage"
suffix=""
if [[ -n "$BACKUP_PASSPHRASE" ]]; then
  suffix=.enc
elif [[ "$BACKUP_ALLOW_PLAINTEXT" != true ]]; then
  echo "警告：未设置 BACKUP_PASSPHRASE，备份将以明文保存。" >&2
fi
pg_dump --format=custom --compress=6 | crypt_stream > "$stage/database.dump$suffix"
tar -czf - -C "$(dirname "$storage")" "$(basename "$storage")" | crypt_stream > "$stage/storage.tar.gz$suffix"
node "$tools" create "$stage" "$timestamp"
mv "$stage" "$base/$timestamp"
echo "本地备份完成 $base/$timestamp"
