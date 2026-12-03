export const MAX_ENTERPRISE_IMPORT_BYTES = 64 * 1024 * 1024;
export const ENTERPRISE_XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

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
    return "文件超过 64 MB 安全处理大小，请拆分后重新上传";
  }
  const normalizedType = file.type.split(";", 1)[0]?.trim().toLowerCase();
  if (normalizedType && normalizedType !== ENTERPRISE_XLSX_MIME) {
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

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
