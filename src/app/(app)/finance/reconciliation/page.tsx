import { matterHref } from "@/lib/matters/route";
import Link from "next/link";
import { canConfirmReceipt } from "@/lib/permissions";
import { requireSession } from "@/lib/auth/session";
import { canExecuteFinance, hasCustomPermission } from "@/lib/roles/catalog";
import { getFinanceLedger } from "@/server/finance/ledger-actions";
import { PageHeader } from "@/components/patterns/moan";
import { LedgerWorkspace } from "./_components/ledger-workspace";

export default async function ReconciliationPage({ searchParams }: { searchParams: Promise<{ matterId?: string; from?: string; tab?: string; procedure?: string; action?: string }> }) {
  const session = await requireSession("finance.read");
  const { matterId, from, tab, procedure, action } = await searchParams;
  const data = await getFinanceLedger(matterId);
  const selected = from === "matter" && data.matters.find(m => m.id === matterId);
  const back = new URLSearchParams({ view: "finance" });
  if (typeof procedure === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(procedure)) back.set("procedure", procedure);
  const returnHref = selected ? matterHref(selected, "?" + back) : undefined;
  return <div className="space-y-5">
    <PageHeader title="应收与收款分配" sub="将已确认收款分配到应收或发票，分别计算余额。" actions={<Link className="btn btn-secondary btn-sm" href="/finance">返回财务</Link>} />
    <LedgerWorkspace returnHref={returnHref} key={[matterId,from,tab,procedure,action].join(":")} fromMatter={from==="matter"} initialTab={tab==="contracts"?"contracts":tab==="invoices"?"invoices":"overview"} data={data} canConfirm={canConfirmReceipt(session.user)} canCorrect={canExecuteFinance(session.user,"finance.correct")} canSettle={canExecuteFinance(session.user,"finance.settle")} canWrite={hasCustomPermission(session.user,"finance.write")} selectedMatterId={matterId} />
  </div>;
}
