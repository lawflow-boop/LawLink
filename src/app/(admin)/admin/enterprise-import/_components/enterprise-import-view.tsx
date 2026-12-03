"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  LoaderCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDateTime } from "@/lib/utils";
import type { EnterpriseImportBatchSummary } from "@/server/enterprise/actions";
import {
  isTerminalEnterpriseImportStatus,
  type PublicEnterpriseImportSummary,
} from "@/server/enterprise/import-public";
import {
  applyEnterpriseImportAction,
  pollEnterpriseImportBatchAction,
  previewEnterpriseImportAction,
} from "@/server/enterprise/import-actions";
import {
  normalizeEnterpriseImportFile,
  validateEnterpriseImportFile,
} from "./import-file-validation";
import { ImportHistory } from "./import-history";
import { ImportPreview } from "./import-preview";
import { ImportUploader } from "./import-uploader";

const STATUS_LABEL: Record<string, string> = {
  PREVIEW: "待确认",
  RUNNING: "导入中",
  COMPLETED: "已完成",
  FAILED: "导入失败",
};

function countsOf(summary: PublicEnterpriseImportSummary) {
  return [
    ["新增", summary.insertedRows],
    ["更新", summary.updatedRows],
    ["跳过", summary.skippedRows],
    ["失败", summary.failedRows],
    ["问题", summary.issueCount],
    ["冲突", summary.conflictCount],
  ] as const;
}

export function EnterpriseImportView({
  initialHistory,
}: {
  initialHistory: EnterpriseImportBatchSummary[];
}) {
  const router = useRouter();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileValid, setFileValid] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileInputVersion, setFileInputVersion] = useState(0);
  const [validating, setValidating] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] =
    useState<PublicEnterpriseImportSummary | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [progress, setProgress] =
    useState<PublicEnterpriseImportSummary | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [connectionInterrupted, setConnectionInterrupted] =
    useState(false);
  const [final, setFinal] =
    useState<PublicEnterpriseImportSummary | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [failedBatchId, setFailedBatchId] = useState<string | null>(null);

  const fileRequest = useRef(0);
  const applyLock = useRef(false);
  const attemptSeq = useRef(0);
  const activeAttempt = useRef<number | null>(null);
  const settledRef = useRef<number | null>(null);
  const focusPreviewNext = useRef(false);
  const focusFinalNext = useRef(false);
  const fileErrorRef = useRef<HTMLDivElement>(null);
  const previewErrorRef = useRef<HTMLDivElement>(null);
  const previewHeadingRef = useRef<HTMLHeadingElement>(null);
  const finalHeadingRef = useRef<HTMLHeadingElement>(null);
  const applyErrorRef = useRef<HTMLHeadingElement>(null);

  const settleTerminal = useCallback(
    (
      summary: PublicEnterpriseImportSummary,
      attempt: number,
    ) => {
      if (
        activeAttempt.current !== attempt ||
        settledRef.current === attempt
      ) {
        return;
      }
      settledRef.current = attempt;
      applyLock.current = false;
      setProgress(null);
      setProgressError(null);
      setConnectionInterrupted(false);
      setFinal(summary);
      setPreview(summary);
      setApplyError(null);
      setFailedBatchId(null);
      setApplying(false);
      setActiveBatchId(null);
      focusFinalNext.current = true;
      router.refresh();
    },
    [router],
  );

  useEffect(() => {
    if (fileError) fileErrorRef.current?.focus();
  }, [fileError]);

  useEffect(() => {
    if (previewError) previewErrorRef.current?.focus();
  }, [previewError]);

  useEffect(() => {
    if (preview && focusPreviewNext.current) {
      focusPreviewNext.current = false;
      previewHeadingRef.current?.focus();
    }
  }, [preview]);

  useEffect(() => {
    if (final && focusFinalNext.current) {
      focusFinalNext.current = false;
      finalHeadingRef.current?.focus();
    }
  }, [final]);

  useEffect(() => {
    if (applyError) applyErrorRef.current?.focus();
  }, [applyError]);

  useEffect(() => {
    if (!applying || !activeBatchId) return;
    const attempt = activeAttempt.current;
    if (attempt === null) return;
    let alive = true;
    let polling = false;
    let timer: number | null = null;

    const poll = async () => {
      if (polling || !alive) return;
      polling = true;
      try {
        const batch = await pollEnterpriseImportBatchAction({
          batchId: activeBatchId,
        });
        if (alive && batch) {
          setProgress(batch);
          setProgressError(null);
          if (isTerminalEnterpriseImportStatus(batch.status)) {
            alive = false;
            if (timer !== null) window.clearInterval(timer);
            settleTerminal(batch, attempt);
          }
        }
      } catch {
        if (alive) {
          setProgressError("状态轮询暂不可用，导入请求仍在服务端继续执行。");
        }
      } finally {
        polling = false;
      }
    };

    void poll();
    timer = window.setInterval(() => void poll(), 2_000);
    return () => {
      alive = false;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [activeBatchId, applying, settleTerminal]);

  const onFileChange = async (file: File | undefined) => {
    const seq = ++fileRequest.current;
    const normalizedFile = file
      ? normalizeEnterpriseImportFile(file)
      : null;
    setFileError(null);
    setFileValid(false);
    setSelectedFile(normalizedFile);
    setPreview(null);
    setPreviewError(null);
    setApplyError(null);
    setConnectionInterrupted(false);
    setFinal(null);
    setFailedBatchId(null);
    if (!normalizedFile) {
      setValidating(false);
      return;
    }

    setValidating(true);
    const error = await validateEnterpriseImportFile(normalizedFile);
    if (seq !== fileRequest.current) return;
    setValidating(false);
    setFileError(error);
    setFileValid(!error);
    if (error) setFileInputVersion((version) => version + 1);
  };

  const runPreview = async () => {
    if (!selectedFile || !fileValid || previewing) return;
    setPreviewing(true);
    setPreview(null);
    setPreviewError(null);
    setApplyError(null);
    setConnectionInterrupted(false);
    setFinal(null);
    setFailedBatchId(null);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      const response = await previewEnterpriseImportAction(formData);
      focusPreviewNext.current = true;
      setPreview(response);
      router.refresh();
    } catch (error) {
      setPreviewError(
        actionErrorMessage(error) || "企业档案预检失败，请检查文件后重试",
      );
    } finally {
      setPreviewing(false);
    }
  };

  const runApply = async () => {
    if (!preview || applyLock.current) return;
    if (preview.status === "COMPLETED" || preview.status === "RUNNING") {
      return;
    }

    const batchId = preview.batchId;
    const attempt = ++attemptSeq.current;
    activeAttempt.current = attempt;
    settledRef.current = null;
    let keepPolling = false;
    applyLock.current = true;
    setApplying(true);
    setActiveBatchId(batchId);
    setProgress(null);
    setProgressError(null);
    setConnectionInterrupted(false);
    setFinal(null);
    setApplyError(null);
    setFailedBatchId(null);
    try {
      const result = await applyEnterpriseImportAction({ batchId });
      if (
        activeAttempt.current !== attempt ||
        settledRef.current === attempt
      ) {
        return;
      }
      if (isTerminalEnterpriseImportStatus(result.status)) {
        settleTerminal(result, attempt);
      } else {
        setProgress(result);
        keepPolling = true;
      }
    } catch (error) {
      if (
        activeAttempt.current !== attempt ||
        settledRef.current === attempt
      ) {
        return;
      }
      let recovered: PublicEnterpriseImportSummary | null = null;
      try {
        recovered = await pollEnterpriseImportBatchAction({ batchId });
      } catch {
        recovered = null;
      }
      if (
        activeAttempt.current !== attempt ||
        settledRef.current === attempt
      ) {
        return;
      }
      if (
        recovered &&
        isTerminalEnterpriseImportStatus(recovered.status)
      ) {
        settleTerminal(recovered, attempt);
        return;
      }
      if (recovered?.status === "RUNNING") {
        setProgress(recovered);
        setProgressError(null);
        setConnectionInterrupted(true);
        keepPolling = true;
        return;
      }
      setProgress(null);
      setActiveBatchId(null);
      setConnectionInterrupted(false);
      setFailedBatchId(batchId);
      setApplyError(
        actionErrorMessage(error) ||
          "企业档案导入未完成，请稍后重试",
      );
      router.refresh();
    } finally {
      if (activeAttempt.current === attempt) {
        if (!keepPolling) applyLock.current = false;
        if (!keepPolling && settledRef.current !== attempt) {
          setApplying(false);
          setActiveBatchId(null);
        }
      }
    }
  };

  const canApply = Boolean(
    preview &&
      preview.status !== "COMPLETED" &&
      preview.status !== "RUNNING",
  );

  return (
    <div className="min-w-0 space-y-5">
      <ImportUploader
        file={selectedFile}
        error={fileError}
        errorRef={fileErrorRef}
        inputVersion={fileInputVersion}
        validating={validating}
        previewing={previewing}
        locked={applying}
        previewEnabled={fileValid && !applying}
        onFileChange={(file) => void onFileChange(file)}
        onPreview={() => void runPreview()}
      />

      {previewError ? (
        <div
          ref={previewErrorRef}
          role="alert"
          tabIndex={-1}
          className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-4 py-3 text-[12.5px] text-[var(--red)]"
        >
          {previewError}
        </div>
      ) : null}

      {preview && final?.status !== "COMPLETED" ? (
        <ImportPreview
          summary={preview}
          headingRef={previewHeadingRef}
          applying={applying}
          canApply={canApply}
          onApply={() => void runApply()}
        />
      ) : null}

      {applying ? (
        <section
          role="region"
          aria-label="导入进度"
          aria-busy="true"
          aria-live="polite"
          className="card min-w-0 p-4 sm:p-5"
        >
          <div className="flex items-start gap-3">
            <LoaderCircle
              className="mt-0.5 h-5 w-5 animate-spin text-[var(--teal)]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold">正在导入企业档案</h2>
              <p className="mt-1 text-[12.5px] leading-5 text-[var(--t-muted)]">
                批次 <span className="font-mono">{activeBatchId}</span> ·{" "}
                {progress?.status
                  ? STATUS_LABEL[progress.status] ?? progress.status
                  : "RUNNING · 导入中"}
              </p>
              {progress ? (
                <p className="mt-2 font-mono text-[11.5px] text-[var(--t-secondary)]">
                  已新增 {progress.insertedRows} · 已更新{" "}
                  {progress.updatedRows} · 跳过 {progress.skippedRows} ·
                  失败 {progress.failedRows}
                </p>
              ) : null}
              {connectionInterrupted ? (
                <p className="mt-2 text-[11.5px] text-[var(--amber)]">
                  连接中断，服务端仍在导入；每 2 秒继续查询批次状态。
                </p>
              ) : null}
              {progressError ? (
                <p role="alert" className="mt-2 text-[11.5px] text-[var(--amber)]">
                  {progressError}
                </p>
              ) : null}
              <p className="mt-2 text-[11.5px] text-[var(--t-muted)]">
                导入请求完成前不能关闭此状态；请保持页面打开。
              </p>
            </div>
          </div>
        </section>
      ) : null}

      {applyError ? (
        <section
          role="region"
          aria-label="导入失败"
          className="rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] p-4"
        >
          <h2
            ref={applyErrorRef}
            tabIndex={-1}
            className="text-[16px] font-semibold text-[var(--red)]"
          >
            导入未完成
          </h2>
          <p className="mt-2 break-all text-[12.5px] text-[var(--red)]">
            {applyError}
          </p>
          <p className="mt-2 font-mono text-[11.5px] text-[var(--red)]">
            批次 ID：{failedBatchId}
          </p>
          <p className="mt-2 text-[12px] text-[var(--red)]">
            批次 ID 已保留。核对服务状态后可再次确认导入重试；已成功写入的行不会重复创建。
          </p>
        </section>
      ) : null}

      {final ? (
        <section
          role="region"
          aria-label="导入结果"
          className="card min-w-0 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2
                ref={finalHeadingRef}
                tabIndex={-1}
                className="text-[17px] font-semibold"
              >
                导入结果
              </h2>
              <p className="mt-1 break-all text-[12px] text-[var(--t-muted)]">
                {final.fileName} · 批次{" "}
                <span className="font-mono">{final.batchId}</span>
              </p>
            </div>
            <Badge variant={final.status === "FAILED" ? "red" : "green"}>
              {final.status === "COMPLETED" ? (
                <CheckCircle2 aria-hidden="true" />
              ) : (
                <AlertCircle aria-hidden="true" />
              )}
              {STATUS_LABEL[final.status] ?? final.status}
            </Badge>
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {countsOf(final).map(([label, value]) => (
              <div
                key={label}
                className="rounded-[9px] border border-[var(--bd-hair)] bg-[var(--bg-sunken)] px-3 py-3"
              >
                <dt className="text-[11px] text-[var(--t-muted)]">{label}</dt>
                <dd className="mt-1 font-mono text-[17px] font-semibold">
                  {value}
                </dd>
              </div>
            ))}
          </dl>

          <div className="mt-3 grid gap-2 text-[11.5px] text-[var(--t-muted)] sm:grid-cols-2">
            <p>
              开始：
              {final.startedAt ? formatDateTime(final.startedAt) : "未记录"}
            </p>
            <p>
              完成：
              {final.completedAt ? formatDateTime(final.completedAt) : "未记录"}
            </p>
          </div>
          {final.status === "FAILED" ? (
            <div className="mt-3 rounded-[9px] border border-[var(--red-line)] bg-[var(--red-bg)] px-3 py-3 text-[12px] leading-5 text-[var(--red)]">
              批次 ID 已保留。核对服务状态后可再次确认导入重试；已成功写入的行不会重复创建。
            </div>
          ) : null}
        </section>
      ) : null}

      <ImportHistory batches={initialHistory} />
    </div>
  );
}
