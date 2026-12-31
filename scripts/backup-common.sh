# 由 backup.sh 和 restore.sh 加载。NUL 分隔保留口令中的空格和特殊字符。
umask 077
tools="$(dirname "${BASH_SOURCE[0]}")/backup-tools.mjs"
unset CONFIG_OK
while IFS= read -r -d '' key && IFS= read -r -d '' value; do
  export "$key=$value"
done < <(node "$tools" config)
[[ "${CONFIG_OK:-}" == yes && "$APP_STORAGE_DIR" != / ]] || exit 1

crypt_stream() {
  if [[ -n "$suffix" ]]; then
    openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE "$@"
  else
    cat
  fi
}
