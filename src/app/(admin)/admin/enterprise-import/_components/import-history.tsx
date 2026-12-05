import { History, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/utils";
import type { EnterpriseImportBatchSummary } from "@/server/enterprise/actions";

const STATUS_LABEL: Record<string, string> = {
  PREVIEW: "待确认",
  RUNNING: "导入中",
  COMPLETED: "已完成",
  FAILED: "失败",
};

function statusVariant(status: string) {
  if (status === "COMPLETED") return "green" as const;
  if (status === "FAILED") return "red" as const;
  if (status === "RUNNING") return "blue" as const;
  return "outline" as const;
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={statusVariant(status)}>
      {STATUS_LABEL[status] ?? status}
    </Badge>
  );
}

function CountSummary({ batch }: { batch: EnterpriseImportBatchSummary }) {
  return (
    <span className="font-mono text-[11.5px] text-[var(--t-secondary)]">
      {batch.counts.inserted} 新增 · {batch.counts.updated} 更新 ·{" "}
      {batch.counts.skipped} 跳过 · {batch.counts.failed} 失败
    </span>
  );
}

export function ImportHistory({
  batches,
}: {
  batches: EnterpriseImportBatchSummary[];
}) {
  return (
    <section
      role="region"
      aria-label="导入历史"
      className="card min-w-0"
    >
      <div className="panel-head">
        <div className="panel-title min-w-0">
          <History className="ic" aria-hidden="true" />
          <span>最近导入历史</span>
          <span className="mo-count">{batches.length}</span>
        </div>
      </div>

      {batches.length ? (
        <>
          <div
            role="region"
            aria-label="桌面导入历史"
            className="hidden min-w-0 overflow-hidden md:block"
          >
            <div className="mo-scroll-x">
              <table className="mo-table min-w-[980px]">
                <thead>
                  <tr>
                    <th>文件 / 批次</th>
                    <th>状态</th>
                    <th>计数</th>
                    <th>安全摘要</th>
                    <th>开始 / 完成</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((batch) => (
                    <tr key={batch.id}>
                      <td className="max-w-[20rem]">
                        <span className="block break-all font-semibold">
                          {batch.fileName}
                        </span>
                        <span className="mt-0.5 block font-mono text-[11px] text-[var(--t-muted)]">
                          {batch.id}
                        </span>
                      </td>
                      <td>
                        <StatusBadge status={batch.status} />
                      </td>
                      <td>
                        <CountSummary batch={batch} />
                      </td>
                      <td>
                        <span className="text-[11.5px] text-[var(--t-muted)]">
                          {batch.errorSummary.present ? "有错误记录" : "无错误记录"}
                          {" · "}冲突 {batch.errorSummary.conflictCount}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-[11px] text-[var(--t-muted)]">
                        {batch.times.startedAt
                          ? formatDateTime(batch.times.startedAt)
                          : "尚未开始"}
                        <br />
                        {batch.times.completedAt
                          ? formatDateTime(batch.times.completedAt)
                          : "尚未完成"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div
            role="region"
            aria-label="移动导入历史"
            className="grid gap-3 p-3 md:hidden"
          >
            {batches.map((batch) => (
              <article
                key={batch.id}
                className="rounded-[10px] border border-[var(--bd-hair)] p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="break-all text-[13px] font-semibold">
                      {batch.fileName}
                    </h3>
                    <p className="mt-1 break-all font-mono text-[10.5px] text-[var(--t-muted)]">
                      {batch.id}
                    </p>
                  </div>
                  <StatusBadge status={batch.status} />
                </div>
                <div className="mt-3">
                  <CountSummary batch={batch} />
                </div>
                <p className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--t-muted)]">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {batch.errorSummary.present ? "有错误记录" : "无错误记录"}
                  {" · "}冲突 {batch.errorSummary.conflictCount}
                </p>
                <p className="mt-2 text-[11px] text-[var(--t-muted)]">
                  开始{" "}
                  {batch.times.startedAt
                    ? formatDateTime(batch.times.startedAt)
                    : "尚未开始"}
                  {" · "}完成{" "}
                  {batch.times.completedAt
                    ? formatDateTime(batch.times.completedAt)
                    : "尚未完成"}
                </p>
              </article>
            ))}
          </div>
        </>
      ) : (
        <div className="p-5 text-[12.5px] text-[var(--t-muted)]">
          尚无企业档案导入批次。完成首次预检后会在这里显示安全历史摘要。
        </div>
      )}
    </section>
  );
}
