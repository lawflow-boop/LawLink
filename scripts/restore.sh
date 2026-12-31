#!/bin/bash
# 用法：bash scripts/restore.sh <备份目录> [--verify-only]
set -euo pipefail
if [[ $# -lt 1 || $# -gt 2 || ( $# == 2 && "$2" != --verify-only ) ]]; then
  echo "用法：bash scripts/restore.sh <备份目录> [--verify-only]" >&2
  exit 1
fi
source "$(dirname "$0")/backup-common.sh"
dir="$1"
suffix=$(node "$tools" verify "$dir")
if [[ -n "$suffix" && -z "$BACKUP_PASSPHRASE" ]]; then
  echo "请提供备份口令 BACKUP_PASSPHRASE。" >&2
  exit 1
fi
dump_stream() { crypt_stream -d < "$dir/database.dump$suffix"; }
files_stream() { crypt_stream -d < "$dir/storage.tar.gz$suffix"; }

# 整份解析，不只读取目录。任一管道失败都必须在写入前退出。
dump_stream | pg_restore --no-owner --file=/dev/null
files_stream | tar -tzf - >/dev/null
echo "数据库备份与附件包可读取。"
[[ "${2:-}" != --verify-only ]] || exit 0

echo "目标数据库 $PGDATABASE@$PGHOST:$PGPORT"
echo "目标附件目录 $APP_STORAGE_DIR"
echo "将覆盖数据库内同名对象及同名附件，其他文件会保留。建议使用空库和空目录，且仅恢复可信来源的备份。"
read -r -p "确认继续请输入 YES " confirm
[[ "$confirm" == YES ]] || { echo "已取消"; exit 0; }
mkdir -p "$APP_STORAGE_DIR"
[[ -w "$APP_STORAGE_DIR" && "$(cd "$APP_STORAGE_DIR" && pwd -P)" != / ]] || exit 1
dump_stream | pg_restore --single-transaction --exit-on-error --clean --if-exists --no-owner -d "$PGDATABASE"
files_stream | tar -xzf - --strip-components=1 -C "$APP_STORAGE_DIR"
echo "数据库与本地附件恢复完成。"
