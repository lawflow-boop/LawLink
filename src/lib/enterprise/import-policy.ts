export const MAX_ENTERPRISE_IMPORT_BYTES = 20 * 1024 * 1024;

export const ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE =
  "文件超过 20 MB 处理上限，请拆分后重新上传";

export const SAFE_IMPORT_REASON_PATTERN =
  /^[A-Z][A-Z0-9_]{0,63}$/;

export const IMPORT_ERROR_REASON = "IMPORT_ERROR";
