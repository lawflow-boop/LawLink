import {
  ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE,
  MAX_ENTERPRISE_IMPORT_BYTES,
} from "@/lib/enterprise/import-policy";

export { MAX_ENTERPRISE_IMPORT_BYTES } from "@/lib/enterprise/import-policy";

export const ENTERPRISE_XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ACCEPTED_UPLOAD_MIME = new Set([
  "",
  "application/octet-stream",
  ENTERPRISE_XLSX_MIME,
]);

const ZIP_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];

export async function validateEnterpriseImportFile(
  file: File,
): Promise<string | null> {
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return "仅支持爱企查企业版官方 .xlsx 文件，不接受 .xls 或 .csv";
  }
  if (file.size <= 0) {
    return "文件为空，请选择爱企查企业版官方 .xlsx 文件";
  }
  if (file.size > MAX_ENTERPRISE_IMPORT_BYTES) {
    return ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE;
  }
  const normalizedType = (
    file.type.split(";", 1)[0] ?? ""
  ).trim().toLowerCase();
  if (!ACCEPTED_UPLOAD_MIME.has(normalizedType)) {
    return "文件类型不是标准 XLSX 工作簿";
  }

  try {
    const header = new Uint8Array(
      await file.slice(0, 4).arrayBuffer(),
    );
    const isZip = ZIP_SIGNATURES.some((signature) =>
      signature.every((byte, index) => header[index] === byte),
    );
    return isZip
      ? null
      : "文件扩展名为 .xlsx，但不是有效的 XLSX 工作簿";
  } catch {
    return "无法读取文件内容，请重新选择文件";
  }
}

export function normalizeEnterpriseImportFile(file: File): File {
  const normalizedType = (
    file.type.split(";", 1)[0] ?? ""
  ).trim().toLowerCase();
  if (
    normalizedType === ENTERPRISE_XLSX_MIME ||
    !ACCEPTED_UPLOAD_MIME.has(normalizedType)
  ) {
    return file;
  }
  return new File([file], file.name, {
    type: ENTERPRISE_XLSX_MIME,
    lastModified: file.lastModified,
  });
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
