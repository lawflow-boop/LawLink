import { useState } from "react";
import { previewUrl, type CaseFile } from "./matter-formalities";
import type { SealContractItem } from "./info-extras";
import Link from "next/link";
import { ClipboardCheck } from "lucide-react";
import { ACTION_LABELS } from "@/lib/approvals/rules";
import { approvalHref, APPROVAL_STATUS_LABELS } from "@/lib/approvals/workspace";
import { formatDate } from "@/lib/utils";
import type { listMatterApprovals } from "@/server/approval-permissions/records";

export type MatterApproval = Awaited<ReturnType<typeof listMatterApprovals>>[number];

const taskLabels = { approve: "待我审批", stamp: "待我盖章", issue: "待我开票", terminate: "待我核实" };

function ApprovalRow({ row, seal, file }: { row: MatterApproval; seal?: SealContractItem; file?: CaseFile }) {
  const href = approvalHref(row.action, row.id);
  const status = row.task ? taskLabels[row.task] : APPROVAL_STATUS_LABELS[row.status] ?? "查看状态";
  const tone = row.task ? "b-amber" : row.pending ? "b-blue"
    : ["RETURNED", "REJECTED", "NEEDS_REVISION", "DRAFT"].includes(row.status) ? "b-outline-red"
    : ["APPROVED", "CONVERTED", "STAMPED", "ISSUED", "POSTED", "FILED"].includes(row.status) ? "b-green" : "b-slate";
  return (
    <li>
      <Link className="dos-approval-row" href={href} title={row.title}>
        <span className="dos-approval-title">
          <b>{row.id.startsWith("borrow-") ? "借阅" : ACTION_LABELS[row.action].replace(/审批$/, "")}</b>
          <span className="truncate">{row.title}</span>
          {seal && <span className="mono t-xs t-mute">{seal.code}</span>}
        </span>
        <span className={"badge " + tone}>{status}</span>
        <span className="dos-approval-meta">
          <span>{row.requester}</span>
          <time>{formatDate(row.submittedAt)}</time>
        </span>
        {row.detail && <span className="dos-approval-note">{row.detail}</span>}
      </Link>
      {file && <a className="link dos-refile" href={previewUrl(file) ?? `/api/documents/${file.id}/download`} target="_blank" rel="noreferrer">
        盖章件 · {file.name}
      </a>}
      {row.refile && <Link className="link dos-refile" href={`/approvals/reimbursements/new?prior=${row.id}`}>重新申请</Link>}
    </li>
  );
}

export function MatterApprovals({ rows, full, seals = [], documents = [], action }: {
  rows: MatterApproval[]; full?: boolean; seals?: SealContractItem[]; documents?: CaseFile[]; action?: React.ReactNode;
}) {
  const [filter, setFilter] = useState("all");
  const pending = rows.filter(row => row.pending).length;
  const render = (row: MatterApproval) => {
    const seal = row.action === "SEAL_APPROVE" ? seals.find(s => s.id === row.id) : undefined;
    const file = seal?.stampedDoc && documents.find(d => d.id === seal.stampedDoc?.id);
    return <ApprovalRow key={row.action + row.id} row={row} seal={seal} file={file ?? undefined} />;
  };
  if (full) {
    const visible = rows.filter(r => filter === "all" || (filter === "pending" ? r.pending : r.action === "SEAL_APPROVE"));
    return (
      <section className="card dos-approvals dos-approvals-full" aria-label="审批与用印">
        <div className="panel-head flex-wrap gap-2">
          <div className="panel-title"><ClipboardCheck className="ic" />审批与用印 <span className="mo-count">{rows.length}</span></div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div role="group" aria-label="筛选审批" className="flex gap-1">
              {[["all", "全部"], ["pending", "进行中 " + pending], ["seal", "用印"]].map(([key, label]) => (
                <button key={key} type="button" className="btn btn-ghost btn-sm" aria-pressed={filter === key}
                  onClick={() => setFilter(key)}>{label}</button>
              ))}
            </div>
            {action}
          </div>
        </div>
        {visible.length ? <ul>{visible.map(render)}</ul> : <div className="nd-empty">
          {filter === "all" ? "暂无可见的审批事项" : filter === "pending" ? "暂无进行中的审批" : "暂无可见的用印申请"}
        </div>}
      </section>
    );
  }
  return (
    <section className="card dos-approvals" aria-label="审批">
      <div className="rail-sec-head">
        <ClipboardCheck aria-hidden />审批 <span className="mo-count">{rows.length}</span>
        {pending > 0 && <span className="ml-auto text-xs font-medium text-[var(--teal-deep)]">{pending} 项进行中</span>}
      </div>
      {rows.length ? <ul>{rows.slice(0, 4).map(render)}</ul> : <div className="nd-empty">暂无可见的审批事项</div>}
      {rows.length > 4 && <details>
        <summary>其余 {rows.length - 4} 项审批</summary>
        <ul>{rows.slice(4).map(render)}</ul>
      </details>}
    </section>
  );
}
