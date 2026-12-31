import type { Prisma } from "@prisma/client";
import { canApproveItem, type ApprovalDb } from "@/lib/approvals/service";
import { canUserActOnApprovalRequest } from "@/lib/approvals/engine";
import { hasUserDecidedApprovalRequest } from "@/server/approvals/runtime";
import { matterFinanceVisibilityFilter } from "@/lib/permissions";
import { scopeFor, type RoleUser } from "@/lib/roles/catalog";
import { resolveRoleUser } from "@/lib/roles/service";
import { ActionError } from "@/lib/action-error";

export type Viewer = RoleUser & { id: string };
export function canPost(user: RoleUser) {
  return user.role === "FINANCE" || (user.role === "CUSTOM"
    && scopeFor(user,"finance.read") === "ALL" && scopeFor(user,"finance.write") === "ALL");
}

export async function currentUser(db: ApprovalDb, id: string) {
  const user = await db.user.findUniqueOrThrow({ where: {id}, select: {role:true} });
  const current = await resolveRoleUser(id,user.role,db);
  if (!current.enabled) throw new ActionError("账号或岗位已停用");
  return { ...current, id };
}

// 与财务流水共用范围，独立于案件正文。待审授权单独实时校验，不给审批组永久阅读权。
export function financialScope(user: Viewer): Prisma.ReimbursementWhereInput {
  const paths: Prisma.ReimbursementWhereInput[] = [
    { matter: { deletedAt:null, ...matterFinanceVisibilityFilter(user.id,user.role,user.rolePermissions) } }
  ];
  if (canPost(user)) paths.push({matterId:null,status:{in:["APPROVED","POSTED","RETURNED","TERMINATED","REVERSED"]}});
  return {OR:paths};
}

export function participantScope(user: Viewer): Prisma.ReimbursementWhereInput {
  return { OR: [financialScope(user), {applicantId:user.id}, {reviewerId:user.id},
    {clerkId:user.id}, {reversedById:user.id}] };
}

export async function viewExpense(db: ApprovalDb, user: Viewer, id: string) {
  const row = await db.reimbursement.findUnique({ where:{id}, include:{
    applicant:{select:{name:true}}, matter:{select:{title:true}}, reviewer:{select:{name:true}},
    clerk:{select:{name:true}}, reversedBy:{select:{name:true}}
  }});
  if (!row) return null;
  const review = row.status === "PENDING"
    ? (row.approvalRequestId
        ? await canUserActOnApprovalRequest(user.id, row.approvalRequestId, db)
        : await canApproveItem(user.id,"REIMBURSE_APPROVE",id,db))
    : false;
  const decided = row.approvalRequestId
    ? await hasUserDecidedApprovalRequest(user.id, row.approvalRequestId, db)
    : false;
  if (!review && !decided && !await db.reimbursement.count({where:{ id,...participantScope(user) }})) return null;
  return { row, review };
}

export async function cashiers(db: ApprovalDb, matterId: string | null) {
  const users = await db.user.findMany({ where:{active:true,role:{in:["FINANCE","CUSTOM"]}}, select:{id:true,role:true} });
  const archived = matterId && await db.matter.findFirst({where:{id:matterId,status:"ARCHIVED"},select:{closurePlan:{select:{financeOwnerId:true}}}});
  const ids: string[] = [];
  for (const user of users) {
    const actor = await resolveRoleUser(user.id,user.role,db);
    if (!actor.enabled || !canPost(actor)) continue;
    if (archived && (archived.closurePlan?.financeOwnerId !== user.id
      || (actor.role !== "FINANCE" && scopeFor(actor,"finance.tail") !== "ALL"))) continue;
    ids.push(user.id);
  }
  if (!ids.length) throw new ActionError("请先配置可记账的财务人员，归档案件须指定财务收尾人");
  return ids;
}
