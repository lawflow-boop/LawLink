import type { Prisma, Reimbursement } from "@prisma/client";
import { approvalAudit, assertApprovalItem, resolveReimbursementRoute, type ApprovalDb } from "@/lib/approvals/service";
import { isUnifiedApprovalEnabled } from "@/lib/approvals/engine";
import { cancelApprovalRequestTx, createApprovalRequestTx, decideApprovalStepTx } from "@/server/approvals/runtime";
import { approvalHref } from "@/lib/approvals/workspace";
import { earliestPaymentDay, liveStatuses, refileStatuses, reimbursementInput, reimbursementDecision, type Decision } from "@/lib/approvals/reimbursements";
import { matterAssociationFilter } from "@/lib/permissions";
import { canExecuteFinance } from "@/lib/roles/catalog";
import { ActionError } from "@/lib/action-error";
import { shDayKey } from "@/lib/ui/sh-time";
import { registerExpenseTx } from "@/server/finance/ledger-registration";
import { cashiers, currentUser, canPost } from "./access";
import type { Attachment } from "./files";

async function notify(db: ApprovalDb, ids: string[], id: string, title: string, priority: "HIGH"|"NORMAL" = "NORMAL") {
  if (ids.length) await db.notification.createMany({ data: [...new Set(ids)].map(userId => ({
    userId, type:"SYSTEM" as const, priority, title, refType:"Reimbursement", refId:id, href:approvalHref("REIMBURSE_APPROVE",id)
  })) });
}

export async function submitTx(db: ApprovalDb, applicantId: string, input: unknown, files: Attachment[]) {
  await currentUser(db,applicantId);
  const { spent, ...data } = reimbursementInput.parse(input);
  const { matterId, priorId, voucher } = data;
  const matter = matterId ? await db.matter.findFirst({
    where:{id:matterId,deletedAt:null,...matterAssociationFilter(applicantId)},select:{category:true,title:true}
  }) : null;
  if (matterId && !matter) throw new ActionError("只能申请本人经办案件的报销");
  const prior = priorId
    ? await db.reimbursement.findFirst({ where:{id:priorId,applicantId,status:{in:refileStatuses}}, select:{id:true,approvalRequestId:true} })
    : null;
  if (priorId && !prior) throw new ActionError("原申请不可重新申报");
  const unified = await isUnifiedApprovalEnabled("REIMBURSE_APPROVE", db);
  let legacyRecipients: string[] = [];
  if (!unified) {
    const route = await resolveReimbursementRoute(applicantId, matter?.category ?? null, db);
    if (!route.approvers.length) throw new ActionError(route.blockMessage ?? "暂无其他合格审批人，请联系管理员配置报销审批权限");
    legacyRecipients = route.approvers.map(u => u.id);
  }
  await cashiers(db,matterId);
  const primaryHash = files[0].hash;
  if (await db.reimbursement.count({where:{status:{in:liveStatuses},OR:[{primaryHash},...(voucher?[{voucher}]:[])]}}))
    throw new ActionError("该票号或主票已提交报销，请勿重复提交");
  const row = await db.reimbursement.create({data:{
    ...data, applicantId, files, primaryHash, spentAt:new Date(spent)
  }});
  let recipients = legacyRecipients;
  if (unified) {
    const created = await createApprovalRequestTx(db, {
      title: `${data.category}报销 · ¥${Number(data.amount).toFixed(2)}`,
      requesterId: applicantId,
      matterId,
      priorRequestId: prior?.approvalRequestId ?? null,
      bizType: "REIMBURSEMENT",
      bizId: row.id,
      items: [{
        key: "reimburse",
        action: "REIMBURSE_APPROVE",
        label: "报销审批",
        matterCategory: matter?.category ?? null
      }]
    });
    await db.reimbursement.update({ where: { id: row.id }, data: { approvalRequestId: created.requestId } });
    recipients = created.activeAssigneeIds;
  }
  await approvalAudit(db,applicantId,"REIMBURSE_SUBMIT",row.id,{priorId});
  await notify(db,recipients,row.id,"有报销申请待审批");
  return row.id;
}

export async function possibleDuplicate(db: ApprovalDb, row: Pick<Reimbursement,"id"|"applicantId"|"amount"|"spentAt"|"matterId">, name: string) {
  const same = await db.reimbursement.count({where:{
    matterId:row.matterId,id:{not:row.id},applicantId:row.applicantId,amount:row.amount,spentAt:row.spentAt,status:{in:liveStatuses}
  }});
  if (same || !row.matterId) return !!same;
  const day = new Date(shDayKey(row.spentAt)+"T00:00:00+08:00");
  return !!await db.feeEntry.count({where:{
    matterId:row.matterId,type:"COST",amount:row.amount,payerOrPayee:name,expenseEffects:{none:{}},
    occurredAt:{gte:day,lt:new Date(day.getTime()+86400000)}
  }});
}

export async function reverseExpense(db: ApprovalDb, id: string, userId: string, reason: string) {
  const row = await db.reimbursement.update({where:{id,status:"POSTED"},data:{
    status:"REVERSED",reversalReason:reason,reversedAt:new Date(),reversedById:userId
  }});
  await approvalAudit(db,userId,"REIMBURSE_REVERSE",id,{feeEntryId:row.feeEntryId});
  await notify(db,[row.applicantId],id,"报销已全额冲销");
}

export async function decideTx(db: ApprovalDb, userId: string, input: Decision) {
  const {id,action,note,receipt,paid,taskId} = reimbursementDecision.parse(input);
  const user = await currentUser(db,userId);
  await db.$queryRaw`SELECT id FROM "Reimbursement" WHERE id=${id} FOR UPDATE`;
  const row = await db.reimbursement.findUniqueOrThrow({ where:{id},include:{applicant:{select:{name:true}}} });
  const data: Prisma.ReimbursementUncheckedUpdateInput = {};
  const notifyIds = [row.applicantId];
  if (action === "REVERSE") {
    if (!canPost(user) || !canExecuteFinance(user,"finance.correct") || row.matterId || row.status !== "POSTED")
      throw new ActionError("仅可由获授权财务冲销所级已记账报销");
    await reverseExpense(db,id,userId,note+" · "+receipt);
    return;
  }
  if (action === "APPROVE" || action === "REJECT" || action === "CANCELLED") {
    if (row.status !== "PENDING") throw new ActionError("报销已处理，请刷新");
    if (action === "CANCELLED") {
      if (row.applicantId !== userId) throw new ActionError("仅申请人可以撤回");
      if (row.approvalRequestId) {
        const cancelled = await cancelApprovalRequestTx(db, {
          approvalRequestId: row.approvalRequestId,
          userId,
          reason: note
        });
        notifyIds.push(...cancelled.cancelledAssigneeIds);
      }
      data.status = "CANCELLED";
      data.opinion = note;
    } else if (row.approvalRequestId) {
      if (action === "APPROVE" && row.matterId && !await db.matter.count({
        where:{id:row.matterId,deletedAt:null,...matterAssociationFilter(row.applicantId)}
      })) throw new ActionError("申请人已不再经办该案，请退回核实");
      const res = await decideApprovalStepTx(db, {
        approvalRequestId: row.approvalRequestId,
        userId,
        decision: action,
        note
      });
      if (res.outcome === "STEP_PARTIAL" || res.outcome === "STEP_ADVANCED") {
        await approvalAudit(db, userId, "REIMBURSE_APPROVE", id, {
          status: "PENDING", stepOrder: res.stepOrder, stepCompleted: res.outcome === "STEP_ADVANCED", note
        });
        if (res.nextAssigneeIds.length) {
          await notify(db, res.nextAssigneeIds, id, "有报销申请待审批");
        }
        return;
      }
      data.status = res.outcome === "REQUEST_APPROVED" ? "APPROVED" : "REJECTED";
      data.opinion = note;
      data.reviewerId = userId;
      data.decidedAt = new Date();
      if (res.outcome === "REQUEST_APPROVED") notifyIds.push(...await cashiers(db,row.matterId));
      else notifyIds.push(...res.cancelledAssigneeIds);
    } else {
      await assertApprovalItem(userId,"REIMBURSE_APPROVE",id,db);
      if (action === "APPROVE" && row.matterId && !await db.matter.count({
        where:{id:row.matterId,deletedAt:null,...matterAssociationFilter(row.applicantId)}
      })) throw new ActionError("申请人已不再经办该案，请退回核实");
      data.status = action === "APPROVE" ? "APPROVED" : "REJECTED";
      data.opinion = note;
      data.reviewerId = userId;
      data.decidedAt = new Date();
      if (action === "APPROVE") notifyIds.push(...await cashiers(db,row.matterId));
    }
  } else {
    if (!canPost(user) || row.status !== "APPROVED") throw new ActionError("无财务执行权或该单已处理");
    // 案件实付由 registerExpenseTx 在同一事务内复验财务与归档收尾权限。
    data.clerkId = userId;
    data.processedAt = new Date();
    data.financeNote = note;
    if (action === "POST") {
      const earliest = earliestPaymentDay(row);
      if (!paid || !earliest || paid < earliest)
        throw new ActionError("付款日不得早于费用发生日或批准日");
      data.status = "POSTED";
      data.paidAt = new Date(paid);
      data.receipt = receipt;
      if (row.matterId) {
        const entry = await registerExpenseTx(db,userId,{
          matterId:row.matterId, amount:row.amount.toFixed(2), moneyKind:"OTHER",
          occurredAt:new Date(paid+"T00:00:00+08:00"), payerOrPayee:row.applicant.name,
          note:"报销 · "+row.category+" · "+receipt
        });
        data.feeEntryId = entry.id;
      }
    } else {
      data.status = action === "RETURN" ? "RETURNED" : "TERMINATED";
    }
  }
  await db.reimbursement.update({ where:{id,status:row.status},data });
  if(action==="POST"&&row.matterId&&taskId){
    await (await import("@/server/tasks/companion-core")).closeCompanionTaskTx(db,user,{taskId,expectedMatterId:row.matterId,reimbursementId:id});
  }
  await approvalAudit(db,userId,"REIMBURSE_"+action,id,{
    status:String(data.status), feeEntryId:typeof data.feeEntryId === "string" ? data.feeEntryId : null
  });
  const title = {
    APPROVE:"报销已批准，待财务付款", REJECT:"报销已驳回，请查看审批意见",
    RETURN:"财务已退回报销，请查看原因", CANCELLED:"报销申请已撤回",
    POST:"报销已付款并记账", TERMINATE:"报销已终止付款"
  }[action];
  await notify(db, notifyIds.filter(uid=>uid!==userId), id, title,
    action==="REJECT" || action==="RETURN" ? "HIGH" : "NORMAL");
}
