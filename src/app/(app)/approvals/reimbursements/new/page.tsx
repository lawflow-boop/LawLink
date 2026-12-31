import { notFound } from "next/navigation";
import { PageHeader } from "@/components/patterns/moan";
import { requireSession } from "@/lib/auth/session";
import { expenseCategories, refileStatuses } from "@/lib/approvals/reimbursements";
import { resolveReimbursementRoute } from "@/lib/approvals/service";
import { isUnifiedApprovalEnabled } from "@/lib/approvals/engine";
import { matterAssociationFilter } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { shDayKey } from "@/lib/ui/sh-time";
import { ExpenseDetailFields, ExpenseForm, type ExpenseRouteHint } from "./expense-form";

export default async function NewExpense({searchParams}:{searchParams:Promise<{matterId?:string;prior?:string}>}) {
  const {user} = await requireSession("approval");
  const {matterId,prior} = await searchParams;
  const matters = await prisma.matter.findMany({where:{deletedAt:null,...matterAssociationFilter(user.id)},
    select:{id:true,title:true,internalCode:true,category:true},orderBy:{updatedAt:"desc"}});
  const old = prior ? await prisma.reimbursement.findFirst({where:{id:prior,applicantId:user.id,status:{in:refileStatuses}}}) : null;
  const selected = old ? old.matterId ?? "" : matterId ?? "";
  if ((prior && !old) || (selected && !matters.some(m=>m.id===selected))) notFound();

  const unified = await isUnifiedApprovalEnabled("REIMBURSE_APPROVE");
  const routeHints: Record<string, ExpenseRouteHint> = {};
  if (!unified) {
    const distinctCategories = [...new Set(matters.map(m => m.category))];
    const [publicRoute, ...categoryRoutes] = await Promise.all([
      resolveReimbursementRoute(user.id, null),
      ...distinctCategories.map(async category => [category, await resolveReimbursementRoute(user.id, category)] as const)
    ]);
    const byCategory = new Map(categoryRoutes);
    const toHint = (info: Awaited<ReturnType<typeof resolveReimbursementRoute>>): ExpenseRouteHint => ({
      route: info.route,
      reason: info.reason,
      approverNames: info.approvers.map(a => a.name),
      blockMessage: info.blockMessage
    });
    routeHints.public = toHint(publicRoute);
    for (const m of matters) {
      const info = byCategory.get(m.category);
      if (info) routeHints[m.id] = toHint(info);
    }
  }
  const initialSelection = selected || (old ? "public" : "");

  return <div className="oa-expense space-y-4">
    <PageHeader title={old?"重新申请报销":"报销申请"} sub={user.name+" · 每单一张主票，审批通过后由财务核票付款"} back={{href:"/approvals?tab=mine&type=REIMBURSE_APPROVE",label:"我的报销"}}/>
    {old && <div className="rounded-lg bg-muted px-4 py-3 text-sm">
      <p className="font-medium">已带入原单的费用信息，请核对后重新上传票据。</p>
      <p className="mt-1 break-words text-xs text-muted-foreground">
        {old.status === "REJECTED" ? old.opinion : old.reversalReason || old.financeNote || old.opinion}
      </p>
    </div>}
    <ExpenseForm
      matters={matters.map(m => ({ id: m.id, internalCode: m.internalCode, title: m.title }))}
      initialSelection={initialSelection}
      routeHints={routeHints}
      unified={unified}
    >
      <ExpenseDetailFields
        categories={expenseCategories}
        priorId={old?.id ?? ""}
        defaultCategory={old?.category ?? expenseCategories[0]}
        defaultAmount={old?.amount.toFixed(2)}
        defaultSpent={old ? shDayKey(old.spentAt) : undefined}
        defaultVoucher={old?.voucher ?? ""}
        defaultNote={old?.note}
        maxDate={shDayKey(new Date())}
      />
    </ExpenseForm>
  </div>;
}
