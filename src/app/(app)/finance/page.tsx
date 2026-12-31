import { approvalRecordAccess, loadApprovalRecords } from "@/server/approval-permissions/records";
import { getSession } from "@/lib/auth/session";
import {
  listAllFeeEntries,
  listPendingReceipts,
  getFinanceKpis,
  getMonthlyRevenue,
  getPersonalRevenue
} from "@/server/finance/actions";
import { listInvoiceRequests, getInvoiceStats } from "@/server/invoices/actions";
import { getInvoiceReconciliation } from "@/server/finance/invoice-reconciliation";
import { getReceivablesAging } from "@/server/finance/aging";
import { listPendingFinanceCompanions } from "@/server/tasks/actions";
import { hasCustomPermission, scopeFor } from "@/lib/roles/catalog";
import { canConfirmReceipt, isManager } from "@/lib/permissions";
import { FinanceViewV4 } from "./_components/finance-view-v4";

import { getTailQueue } from "@/server/archive/closure-actions";
import { TailQueue } from "@/components/matters/tail-queue";

export default async function FinancePage() {
  const session = await getSession();
  const userId = session!.user.id;

  const [entries, pending, commissions, kpis, monthly, personal, invoiceRequests, invoiceStats, aging, invoiceReconciliation, pendingCompanions, tail] = await Promise.all([
    listAllFeeEntries({ limit: 500 }),
    listPendingReceipts(),
    listAllFeeEntries({ type: "COMMISSION", limit: 500 }),
    getFinanceKpis(),
    getMonthlyRevenue(12),
    getPersonalRevenue(userId),
    listInvoiceRequests(),
    getInvoiceStats(),
    getReceivablesAging(),
    getInvoiceReconciliation(),
    listPendingFinanceCompanions(), getTailQueue()
  ]);

  // 财务查看、审批、上传电子发票分别授权。沿用审批工作台的逐单判断。
  const records = invoiceRequests.length ? await loadApprovalRecords(session!.user, {
    action: "INVOICE_APPROVE", id: { in: invoiceRequests.map(r => r.id) }
  }) : [];
  const access = new Map<string, { approvalStatus: string; approvalLink: string | null }>();
  for (const row of records) {
    const { readable, task } = await approvalRecordAccess(session!.user, row);
    access.set(row.id, {
      approvalStatus: row.status,
      approvalLink: !readable ? null : task==="issue" ? "前往开票回填" : task==="approve" ? "前往审批"
        : task==="terminate" ? "核实终止执行" : "查看审批记录"
    });
  }

  const { monthlyReceived, monthlyReceivable, lastMonthReceived, yearlyReceived, yearlyReceivable, monthConfirmedCount, monthPendingCount, monthPendingAmount, monthRefundAmount, writeOffRate } = kpis;

  return (
    <>
    <TailQueue data={tail}/>
    <FinanceViewV4
      entries={entries.map((entry) => ({
        ...entry,
        amount: Number(entry.amount),
        confirmed: Boolean(entry.billing?.signedAt || entry.invoiceNo)
      }))}
      pendingEntries={pending.map((entry) => ({
        ...entry,
        amount: Number(entry.amount),
        confirmed: Boolean(entry.billing?.signedAt || entry.invoiceNo)
      }))}
      commissionEntries={commissions.map((entry) => ({
        ...entry,
        amount: Number(entry.amount),
        confirmed: Boolean(entry.billing?.signedAt || entry.invoiceNo)
      }))}
      monthly={monthly.slice(-6)}
      aging={aging}
      invoiceReconciliation={invoiceReconciliation}
      pendingCompanions={pendingCompanions}
      canExport={hasCustomPermission(session!.user, "reports.export")}
      canWrite={hasCustomPermission(session!.user, "finance.write")}
      canConfirmReceipt={canConfirmReceipt(session!.user)}
      stats={{
        ledgerReady:kpis.ledgerReady,
        monthlyReceived,
        monthlyReceivable,
        yearlyReceived,
        yearlyReceivable,
        lastMonthReceived,
        personalMonthly: personal.monthlyCommission,
        personalYearly: personal.yearlyCommission,
        monthlyIssued: invoiceStats.monthlyIssued,
        pendingInvoiceCount: records.filter(r=>r.status==="PENDING" || r.status==="WAITING_INVOICE").length,
        monthConfirmedCount,
        monthPendingCount,
        monthPendingAmount,
        monthRefundAmount,
        writeOffRate
      }}
      invoiceRequests={invoiceRequests.map(r=>({...r,...access.get(r.id)}))}
      canCreateUnlinkedInvoice={
        session!.user.role === "FINANCE" ||
        isManager(session!.user) || (session!.user.role==="CUSTOM" && scopeFor(session!.user, "finance.write")==="ALL")
      }
    />
    </>
  );
}
