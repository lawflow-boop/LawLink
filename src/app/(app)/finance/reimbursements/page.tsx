import Link from "next/link";
import { Prisma } from "@prisma/client";
import { MetricCard, PageHeader, Panel } from "@/components/patterns/moan";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { APPROVAL_STATUS_LABELS } from "@/lib/approvals/workspace";
import { financialScope, canPost } from "@/server/reimbursements/access";

export default async function ExpenseLedger() {
  const {user} = await requireSession("finance.read");
  const rows = await prisma.reimbursement.findMany({where:financialScope(user),orderBy:{submittedAt:"desc"},
    select:{id:true,status:true,category:true,spentAt:true,paidAt:true,amount:true,applicant:{select:{name:true}},matter:{select:{title:true}}}});
  const firm = rows.filter(r=>!r.matter && r.paidAt);
  const total = firm.reduce((sum,r)=>r.status==="POSTED"?sum.add(r.amount):sum,new Prisma.Decimal(0));
  function list(items:typeof rows) {
    return items.length?items.map(r=><Link key={r.id} href={"/approvals/reimbursements/"+r.id} className="mo-list-row flex gap-3">
      <div className="min-w-0 flex-1"><div className="rt truncate">{r.applicant.name} · {r.category} · {r.matter?.title??"所级公共费用"}</div>
      <div className="rm">{r.paidAt?"付款 "+formatDate(r.paidAt):"发生 "+formatDate(r.spentAt)}</div></div>
      <b>¥{r.amount.toFixed(2)}</b><span className="badge b-slate">{r.status==="APPROVED"?"待付款":APPROVAL_STATUS_LABELS[r.status]}</span>
    </Link>):<p className="p-4 text-sm text-muted-foreground">暂无记录</p>;
  }
  return <div className="space-y-4">
    <PageHeader title="报销台账" back={{href:"/finance",label:"收付流水"}} sub="案件报销实付后计入案件支出，公共费用单列，冲销保留原记录。"/>
    <div className="card oa-kpis">
      {([["PENDING","待审批"],["APPROVED","已批准待付款"],["POSTED","已入账"],["REVERSED","已冲销"]] as const).map(([state,label])=>{
        const group = rows.filter(r => r.status === state && (canPost(user) || r.matter || !r.paidAt));
        const amount = group.reduce((s,r)=>s.plus(r.amount),new Prisma.Decimal(0));
        return <MetricCard key={state} label={label} value={"¥"+amount.toFixed(2)} sub={group.length+" 笔"} />;
      })}
    </div>
    <Panel title="待付款" flush>{list(rows.filter(r=>r.status==="APPROVED"))}</Panel>
    {canPost(user) && <Panel title={"所级支出 · 净额 ¥"+total.toFixed(2)} flush>{list(firm)}</Panel>}
    <Panel title="其他报销记录" flush>{list(rows.filter(r=>r.status!=="APPROVED" && (r.matter || !r.paidAt)))}</Panel>
  </div>;
}
