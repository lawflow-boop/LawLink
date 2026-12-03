"use client";

import { useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  ShieldAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/utils";
import type { PublicEnterpriseImportSummary } from "@/server/enterprise/import-public";

const ISSUE_LIMIT = 20;

const STATUS_LABEL: Record<string, string> = {
  PREVIEW: "预检完成",
  RUNNING: "导入中",
  COMPLETED: "已完成",
  FAILED: "导入失败",
};

export function ImportPreview({
  summary,
  headingRef,
  applying,
  canApply,
  onApply,
}: {
  summary: PublicEnterpriseImportSummary;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  applying: boolean;
  canApply: boolean;
  onApply: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const issues = summary.issues.slice(0, ISSUE_LIMIT);
  const omitted = Math.max(0, summary.issueCount - issues.length);
  const applicationBlocked =
    summary.status === "RUNNING" || summary.status === "COMPLETED";
  const statusAnnouncement =
    summary.status === "RUNNING"
      ? "批次正在导入"
      : summary.status === "COMPLETED"
        ? "批次已完成"
        : summary.status === "FAILED"
          ? "批次导入失败"
          : "预检完成";
  const reuseNotice =
    summary.status === "PREVIEW" && summary.reused
      ? "复用了已有待确认批次，请核对后确认导入"
      : summary.status === "FAILED" && summary.reused
        ? "复用了已有失败批次，可确认后重试"
        : summary.status === "RUNNING"
          ? "该批次正在导入，不能重复应用"
          : summary.status === "COMPLETED"
            ? "该批次已完成，不能再次应用"
            : null;

  const setDialog = (open: boolean) => {
    if (!open) setReviewed(false);
    setConfirmOpen(open);
  };

  return (
    <section
      role="region"
      aria-label="预检结果"
      className="card min-w-0 p-4 sm:p-5"
    >
      <span className="sr-only" role="status" aria-live="polite">
        {statusAnnouncement}，共 {summary.totalRows} 行，失败{" "}
        {summary.failedRows} 行
      </span>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="text-[17px] font-semibold tracking-[-0.015em]"
          >
            预检结果
          </h2>
          <p className="mt-1 break-all text-[12.5px] text-[var(--t-muted)]">
            {summary.fileName} · 批次{" "}
            <span className="font-mono">{summary.batchId}</span>
          </p>
        </div>
        <Badge variant={summary.status === "FAILED" ? "red" : "teal"}>
          {STATUS_LABEL[summary.status] ?? summary.status}
        </Badge>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[
          ["总行数", summary.totalRows],
          ["预计新增", summary.insertedRows],
          ["预计更新", summary.updatedRows],
          ["跳过", summary.skippedRows],
          ["失败", summary.failedRows],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded-[9px] border border-[var(--bd-hair)] bg-[var(--bg-sunken)] px-3 py-3"
          >
            <dt className="text-[11px] text-[var(--t-muted)]">{label}</dt>
            <dd className="mt-1 font-mono text-[18px] font-semibold text-[var(--t-primary)]">
              {value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-3 flex flex-wrap gap-2 text-[11.5px] text-[var(--t-muted)]">
        <Badge variant="outline">安全问题 {summary.issueCount}</Badge>
        <Badge variant={summary.conflictCount ? "amber" : "outline"}>
          冲突 {summary.conflictCount}
        </Badge>
        {summary.startedAt ? (
          <span className="inline-flex min-h-7 items-center">
            开始 {formatDateTime(summary.startedAt)}
          </span>
        ) : null}
        {summary.completedAt ? (
          <span className="inline-flex min-h-7 items-center">
            完成 {formatDateTime(summary.completedAt)}
          </span>
        ) : null}
      </div>

      {reuseNotice ? (
        <div className="mt-4 flex items-start gap-2 rounded-[10px] border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-3 text-[12.5px] leading-5 text-[var(--amber)]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>{reuseNotice}</p>
        </div>
      ) : null}

      <section
        role="region"
        aria-label="预检问题"
        className="mt-5 min-w-0"
      >
        <div className="flex items-center gap-2">
          <FileCheck2 className="h-4 w-4 text-[var(--teal)]" aria-hidden="true" />
          <h3 className="text-[14px] font-semibold">安全问题明细</h3>
        </div>
        <p className="mt-1 text-[11.5px] text-[var(--t-muted)]">
          只展示行号、列号/表头与固定原因，不展示企业名称、联系方式、信用代码或原始单元格。
        </p>

        {issues.length ? (
          <>
            <div className="mo-scroll-x mt-3 hidden rounded-[9px] border border-[var(--bd-hair)] md:block">
              <table className="mo-table min-w-[680px]">
                <thead>
                  <tr>
                    <th>行号</th>
                    <th>列号 / 表头</th>
                    <th>固定原因</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((issue, index) => (
                    <tr key={`${issue.row}-${issue.column}-${index}`}>
                      <td className="font-mono">{issue.row}</td>
                      <td>
                        {issue.column ?? "—"}
                        {issue.header ? ` · ${issue.header}` : ""}
                      </td>
                      <td className="font-mono text-[11.5px]">{issue.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="mt-3 space-y-2 md:hidden">
              {issues.map((issue, index) => (
                <li
                  key={`${issue.row}-${issue.column}-${index}`}
                  className="rounded-[9px] border border-[var(--bd-hair)] px-3 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px]">
                      第 {issue.row} 行
                    </span>
                    <span className="font-mono text-[11px] text-[var(--red)]">
                      {issue.reason}
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] text-[var(--t-muted)]">
                    {issue.column ?? "—"}
                    {issue.header ? ` · ${issue.header}` : ""}
                  </p>
                </li>
              ))}
            </ul>
            {omitted > 0 ? (
              <p className="mt-3 text-[11.5px] text-[var(--t-muted)]">
                还有 {omitted} 条问题未显示
              </p>
            ) : null}
          </>
        ) : (
          <div className="mt-3 flex items-center gap-2 rounded-[9px] border border-[var(--green-line)] bg-[var(--green-bg)] px-3 py-3 text-[12.5px] text-[var(--green)]">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            未发现安全问题
          </div>
        )}
      </section>

      {!applicationBlocked ? (
        <div className="mt-5 border-t border-[var(--bd-hair)] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[12px] leading-5 text-[var(--t-muted)]">
              确认前请再次核对计数和问题明细。确认后会立即写企业档案。
            </p>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={!canApply || applying}
              onClick={() => setDialog(true)}
            >
              <FileCheck2 aria-hidden="true" />
              确认导入
            </Button>
          </div>
        </div>
      ) : null}

      <Dialog open={confirmOpen} onOpenChange={setDialog}>
        <DialogContent
          className="[&>button]:h-11 [&>button]:w-11"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dialogTitleRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle ref={dialogTitleRef} tabIndex={-1}>
              确认导入企业档案
            </DialogTitle>
            <DialogDescription>
              这是写入操作。请确认文件与预检结果无误。
            </DialogDescription>
          </DialogHeader>

          <dl className="grid gap-2 rounded-[10px] border border-[var(--bd-hair)] bg-[var(--bg-sunken)] p-3 text-[12.5px]">
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--t-muted)]">文件</dt>
              <dd className="break-all text-right">{summary.fileName}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--t-muted)]">预计行数</dt>
              <dd>预计 {summary.totalRows} 行，失败 {summary.failedRows} 行</dd>
            </div>
          </dl>

          <div className="flex items-start gap-2 rounded-[10px] border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-3 text-[12px] leading-5 text-[var(--amber)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            确认后可能新增或更新大量企业档案，并记录导入审计。
          </div>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-[13px]">
            <Checkbox
              checked={reviewed}
              onCheckedChange={(checked) => setReviewed(checked === true)}
              aria-label="我已核对预检结果"
            />
            我已核对预检结果
          </label>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => setDialog(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={!reviewed || applying}
              onClick={() => {
                if (!reviewed || applying) return;
                setDialog(false);
                onApply();
              }}
            >
              确认导入批次
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
