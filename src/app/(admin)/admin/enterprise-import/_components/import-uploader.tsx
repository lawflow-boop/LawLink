import type { RefObject } from "react";
import {
  FileSpreadsheet,
  LoaderCircle,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ENTERPRISE_XLSX_MIME,
  formatFileSize,
} from "./import-file-validation";

export function ImportUploader({
  file,
  error,
  errorRef,
  inputVersion,
  validating,
  previewing,
  locked,
  previewEnabled,
  onFileChange,
  onPreview,
}: {
  file: File | null;
  error: string | null;
  errorRef: RefObject<HTMLDivElement | null>;
  inputVersion: number;
  validating: boolean;
  previewing: boolean;
  locked: boolean;
  previewEnabled: boolean;
  onFileChange: (file: File | undefined) => void;
  onPreview: () => void;
}) {
  return (
    <section
      role="region"
      aria-label="上传企业档案"
      aria-busy={validating || previewing}
      className="card min-w-0 p-4 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[var(--navy)] text-white shadow-[var(--sh-card)]">
          <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="h2">1. 选择官方导出文件</h2>
          <p className="mt-1 text-[12.5px] leading-5 text-[var(--t-muted)]">
            只接受爱企查企业版官方 `.xlsx`。文件最终保存到 NAS import
            directory，预检不会写入企业档案。
          </p>
        </div>
      </div>

      <ol className="mt-4 grid gap-2 text-[12px] sm:grid-cols-3">
        {[
          "选择文件",
          "预检核对",
          "勾选并确认导入",
        ].map((label, index) => (
          <li
            key={label}
            className="flex min-h-10 items-center gap-2 rounded-[8px] border border-[var(--bd-hair)] bg-[var(--bg-sunken)] px-3"
          >
            <span className="font-mono text-[11px] text-[var(--teal-deep)]">
              0{index + 1}
            </span>
            <span>{label}</span>
          </li>
        ))}
      </ol>

      <div className="mt-5 max-w-2xl space-y-1.5">
        <Label htmlFor="enterprise-import-file">企业档案文件</Label>
        <Input
          key={inputVersion}
          id="enterprise-import-file"
          type="file"
          accept={`.xlsx,${ENTERPRISE_XLSX_MIME}`}
          className="min-h-[44px] [&>input]:h-[44px] [&>input]:inset-[-1px]"
          disabled={locked || previewing || validating}
          aria-invalid={Boolean(error)}
          aria-describedby={[
            "enterprise-import-file-help",
            error ? "enterprise-import-file-error" : null,
          ].filter(Boolean).join(" ")}
          onChange={(event) => onFileChange(event.target.files?.[0])}
        />
        <p
          id="enterprise-import-file-help"
          className="text-[11.5px] leading-5 text-[var(--t-muted)]"
        >
          仅官方 XLSX；文件上限 20 MB；会校验扩展名、MIME 与 ZIP
          文件头，空或 octet-stream MIME 会在通过 magic 后规范化。
        </p>
      </div>

      <div className="mt-4 flex min-h-11 flex-wrap items-center gap-3">
        <Button
          type="button"
          className="min-h-[44px]"
          disabled={locked || !previewEnabled || previewing || validating}
          onClick={onPreview}
        >
          {previewing ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Upload aria-hidden="true" />
          )}
          {previewing ? "预检中" : "预检"}
        </Button>
        {validating ? (
          <span className="inline-flex min-h-11 items-center gap-2 text-[12px] text-[var(--t-muted)]">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在检查文件
          </span>
        ) : null}
        {file ? (
          <span
            className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-[8px] bg-[var(--bg-sunken)] px-3 text-[12px]"
            aria-live="polite"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="break-all text-[var(--t-secondary)]">{file.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--t-muted)]">
              {formatFileSize(file.size)}
            </span>
          </span>
        ) : null}
      </div>

      {error ? (
        <div
          ref={errorRef}
          id="enterprise-import-file-error"
          role="alert"
          tabIndex={-1}
          className="mt-3 rounded-[8px] border border-[var(--red-line)] bg-[var(--red-bg)] px-3 py-2.5 text-[12.5px] text-[var(--red)]"
        >
          {error}
        </div>
      ) : null}

      <div className="mt-4 flex items-start gap-2 rounded-[10px] border border-[var(--teal-line)] bg-[var(--teal-soft)] px-3 py-3 text-[12px] leading-5 text-[var(--teal-deep)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          客户端校验仅用于操作体验；服务端仍会重新检查文件类型、工作簿结构和安全限制。
        </p>
      </div>
    </section>
  );
}
