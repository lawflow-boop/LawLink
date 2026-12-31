import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, FileText } from "lucide-react";
import { PageHeader, Panel } from "@/components/patterns/moan";
import { requireSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { canExecuteFinance } from "@/lib/roles/catalog";
import { earliestPaymentDay, refileStatuses, type Decision } from "@/lib/approvals/reimbursements";
import { APPROVAL_STATUS_LABELS } from "@/lib/approvals/workspace";
import { formatDate, formatDateTime } from "@/lib/utils";
import { auditStrict } from "@/server/audit";
import { viewExpense, canPost } from "@/server/reimbursements/access";
import { attachment } from "@/server/reimbursements/files";
import { possibleDuplicate } from "@/server/reimbursements/workflow";
import { getApprovalTimeline } from "@/server/approvals/runtime";
import { ApprovalTimeline } from "@/components/approvals/approval-timeline";
import { DecisionPanel } from "./decision";

export default async function ExpenseDetail({params}:{params:Promise<{id:string}>}) {
  const {id} = await params;
  const {user} = await requireSession("approval");
  const access = await viewExpense(prisma,user,id);
  if (!access) notFound();
  const {row,review} = access;
  const mine = row.applicantId===user.id;
  const newer = mine && refileStatuses.includes(row.status) ? await prisma.reimbursement.findFirst({
    where: { priorId: id, applicantId: user.id }, select: { id: true }, orderBy: { submittedAt: "desc" }
  }) : null;
  const actions:Decision["action"][] = [];
  if (review) actions.push("APPROVE","REJECT");
  if (mine && row.status==="PENDING") actions.push("CANCELLED");
  if (canPost(user) && row.status==="APPROVED") actions.push("POST","RETURN","TERMINATE");
  if (canPost(user) && !row.matterId && row.status==="POSTED" && canExecuteFinance(user,"finance.correct")) actions.push("REVERSE");
  const warn = (review || actions.includes("POST")) && await possibleDuplicate(prisma,row,row.applicant.name);
  const timeline = row.approvalRequestId ? await getApprovalTimeline(row.approvalRequestId) : null;
  const summary = row.applicant.name+" · "+row.category+" · ¥"+row.amount.toFixed(2);
  const parsedFiles = attachment.array().parse(row.files);
  await auditStrict({userId:user.id,action:"REIMBURSE_VIEW",targetType:"Reimbursement",targetId:id});
  return <div className="oa-expense space-y-4">
    <PageHeader title={summary} sub={row.matter?.title??"所级公共费用"}
      back={canPost(user)?{href:"/finance/reimbursements",label:"报销台账"}:{href:mine?"/approvals?tab=mine&type=REIMBURSE_APPROVE":"/approvals",label:mine?"我的报销":"审批"}}
      actions={<span className="badge b-teal">{APPROVAL_STATUS_LABELS[row.status==="APPROVED"?"WAITING_PAYMENT":row.status]}</span>}/>
    {warn && <p role="alert" className="card border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">发现同人、同日、同额报销或支出，请核对是否重复。</p>}
    <div className="oa-expense-grid">
      <div className="oa-stack">
        <Panel title="报销明细">
          <div className="space-y-4 break-words text-sm">
            <dl className="grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">发生日期</dt>
                <dd className="mt-0.5 font-mono text-[13px]">{formatDate(row.spentAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">票号</dt>
                <dd className="mt-0.5 font-mono text-[13px]">{row.voucher || "未填"}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted-foreground">费用用途</dt>
                <dd className="mt-0.5 text-[13px] leading-relaxed">{row.note}</dd>
              </div>
            </dl>
            {row.priorId && mine && (
              <div>
                <Link className="text-xs font-medium text-primary hover:underline" href={"/approvals/reimbursements/"+row.priorId}>
                  查看原申请 →
                </Link>
              </div>
            )}
            {parsedFiles.length > 0 && (
              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="text-xs text-muted-foreground">票据与附件（{parsedFiles.length} 份）</div>
                {parsedFiles.map((file, i) => (
                  <div key={i} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[13px]">
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-4 w-4 shrink-0 text-primary" />
                      <span className="badge b-slate">{i ? "附件" : "主票"}</span>
                      <span className="truncate font-medium">{file.name}</span>
                    </div>
                    <a className="btn btn-secondary btn-sm shrink-0" href={"/api/reimbursements/"+id+"/"+i}>
                      <Download className="h-3.5 w-3.5" />
                      下载
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>

        <Panel title="处理记录">
          <div className="divide-y divide-border/60 break-words text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <span><b>{row.applicant.name}</b> 提交申请</span>
              <span className="font-mono text-xs text-muted-foreground">{formatDateTime(row.submittedAt)}</span>
            </div>
            {row.status==="CANCELLED" && (
              <div className="py-2 text-[13px]">
                <span className="text-muted-foreground">撤回原因：</span>{row.opinion}
              </div>
            )}
            {row.reviewer && row.decidedAt && (
              <div className="space-y-0.5 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span><b>{row.reviewer.name}</b> {row.status==="REJECTED"?"驳回":"批准"}</span>
                  <span className="font-mono text-xs text-muted-foreground">{formatDateTime(row.decidedAt)}</span>
                </div>
                {row.opinion && <p className="text-xs text-muted-foreground">{row.opinion}</p>}
              </div>
            )}
            {row.clerk && row.processedAt && (
              <div className="space-y-0.5 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span><b>{row.clerk.name}</b> {row.paidAt?"实付记账":APPROVAL_STATUS_LABELS[row.status]}</span>
                  <span className="font-mono text-xs text-muted-foreground">{formatDateTime(row.processedAt)}</span>
                </div>
                {row.financeNote && <p className="text-xs text-muted-foreground">{row.financeNote}</p>}
              </div>
            )}
            {row.paidAt && (
              <div className="flex flex-wrap gap-x-6 gap-y-1 py-2 text-xs text-muted-foreground">
                <span>付款日：<b className="font-mono text-foreground">{formatDate(row.paidAt)}</b></span>
                <span>付款凭证号：<b className="font-mono text-foreground">{row.receipt || "—"}</b></span>
              </div>
            )}
            {row.reversedBy && row.reversedAt && (
              <div className="space-y-0.5 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span><b>{row.reversedBy.name}</b> 全额冲销</span>
                  <span className="font-mono text-xs text-muted-foreground">{formatDateTime(row.reversedAt)}</span>
                </div>
                {row.reversalReason && <p className="text-xs text-muted-foreground">{row.reversalReason}</p>}
              </div>
            )}
          </div>
        </Panel>
      </div>
      <aside className="oa-stack" aria-label="报销进度与操作">
        <Panel title="费用状态">
          <dl className="oa-fields">
            <div><dt>申请金额</dt><dd>¥{row.amount.toFixed(2)}</dd></div>
            <div><dt>申请人</dt><dd>{row.applicant.name}</dd></div>
            <div><dt>付款状态</dt><dd>{row.reversedAt ? "已冲销" : row.paidAt ? "已实付" : "未登记实付"}</dd></div>
          </dl>
        </Panel>
        {timeline && <Panel title="审批链进度"><ApprovalTimeline timeline={timeline} /></Panel>}
        {actions.length>0 && <DecisionPanel earliestPayment={earliestPaymentDay(row)} matterId={row.matterId} key={row.status} actions={actions} id={id} summary={summary}/>}
        {newer ? <Link className="btn btn-secondary" href={"/approvals/reimbursements/"+newer.id}>查看重新提交的申请</Link>
          : mine && refileStatuses.includes(row.status) && <Link className="btn btn-secondary" href={"/approvals/reimbursements/new?prior="+id}>重新申请</Link>}
        {row.matterId && row.status==="POSTED" && canPost(user) && <Link className="btn btn-secondary" href={"/finance/reconciliation?matterId="+row.matterId}>前往案件对账办理更正</Link>}
      </aside>
    </div>
  </div>;
}
