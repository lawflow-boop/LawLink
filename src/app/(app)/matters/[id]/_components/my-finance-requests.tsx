import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { approvalHref } from "@/lib/approvals/workspace";
import { activeStepSelect, requestProgress, terminationSelect } from "@/lib/approvals/matter-progress";
import { refileStatuses } from "@/lib/approvals/reimbursements";
import { formatCurrency, formatDate } from "@/lib/utils";

export async function MyFinanceRequests({ matterId, userId, invoices }: {
  matterId: string; userId: string; invoices: boolean;
}) {
  const [bills, expenses] = await Promise.all([
    invoices ? prisma.invoiceRequest.findMany({
      where: { matterId, requestedById: userId },
      select: {
        id: true, buyerName: true, amount: true, invoiceNo: true, requestedAt: true, status: true, processNote: true,
        approvalRequest: { select: activeStepSelect }, terminationRequests: terminationSelect
      }
    }) : [],
    prisma.reimbursement.findMany({
      where: { matterId, applicantId: userId },
      select: {
        id: true, category: true, submittedAt: true, amount: true, status: true, paidAt: true, note: true,
        opinion: true, financeNote: true, reversalReason: true, approvalRequest: { select: activeStepSelect },
        _count: { select: { refilings: true } }
      }
    })
  ]);
  const rows = [
    ...bills.map(r => ({
      id: r.id, kind: "开票", date: r.requestedAt, amount: r.amount, refile: false,
      title: [r.buyerName, r.invoiceNo].filter(Boolean).join(" · ") || "开票申请",
      progress: requestProgress("invoice", r.status, r.approvalRequest, r.terminationRequests),
      note: r.status === "REJECTED" ? r.processNote : null,
      href: approvalHref("INVOICE_APPROVE", r.id) + "&tab=mine"
    })),
    ...expenses.map(r => ({
      id: r.id, kind: "报销", date: r.submittedAt, amount: r.amount,
      title: r.category + " · " + r.note, progress: requestProgress("expense", r.status, r.approvalRequest),
      note: r.status === "POSTED" && r.paidAt ? formatDate(r.paidAt) + " 已付款"
        : r.status === "REJECTED" ? r.opinion : r.reversalReason || r.financeNote,
      href: approvalHref("REIMBURSE_APPROVE", r.id),
      refile: !r._count.refilings && refileStatuses.includes(r.status)
    }))
  ].sort((a,b) => b.date.getTime() - a.date.getTime());
  if (!rows.length) return null;
  const render = (r: typeof rows[number]) => (
    <div key={r.kind + r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--bd-hair)] py-2 text-xs">
      <div className="min-w-0 flex-1 basis-full sm:basis-48">
        <Link className="block truncate font-medium hover:underline" title={r.title} href={r.href}>{r.kind} · {r.title}</Link>
        <div className="mt-1 break-words text-[var(--t-muted)]">{formatDate(r.date)} 申请
          {r.progress.handler && " · " + r.progress.handler}{r.note && " · " + r.note}
        </div>
      </div>
      <span className="font-mono">{formatCurrency(Number(r.amount))}</span>
      <span className={"badge " + r.progress.tone}>{r.progress.label}</span>
      <Link className="text-primary hover:underline" href={r.href}>查看</Link>
      {r.refile && <Link className="text-primary hover:underline" href={`/approvals/reimbursements/new?prior=${r.id}`}>重新申请</Link>}
    </div>
  );
  return <div className="px-4 py-2">
    <h3 className="mb-1 text-xs font-semibold">我发起的申请 · {rows.length}</h3>
    {rows.slice(0, 3).map(render)}
    {rows.length > 3 && <details><summary className="cursor-pointer text-xs text-primary">其余 {rows.length - 3} 条申请</summary>{rows.slice(3).map(render)}</details>}
  </div>;
}
