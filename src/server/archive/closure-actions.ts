'use server';
import { activeTailOwners, candidatesForMatter, tailMatterFields } from './tail-owners';
import {z} from 'zod';import {prisma} from '@/lib/prisma';import {requireSession} from '@/lib/auth/session';import {scopeFor,hasCustomPermission} from '@/lib/roles/catalog';import {ActionError} from "@/lib/action-error";import {matterAssociationFilter,matterSummaryFilter} from '@/lib/permissions';import {approvalTransaction} from '@/lib/approvals/service';import {revalidatePath} from 'next/cache';import {closureReady,closureFacts,closureInput,saveClosureTx} from './closure';
export async function getClosureBoard(matterId:string){
 const session=await requireSession('archive.read');
 if(!await closureReady(prisma))return null;
 const matter=await prisma.matter.findFirst({where:{id:matterId,deletedAt:null,...matterAssociationFilter(session.user.id)},select:{status:true,...tailMatterFields,members:{select:{userId:true,role:true}}}});if(!matter)return null;
 const facts=await closureFacts(prisma,matterId);
 const [plan]=await prisma.$queryRaw<{financeOwnerId:string|null;name:string|null;serviceCompletedAt:Date;reason:string;revision:number;fingerprint:string}[]>`SELECT p.*,u.name FROM "ArchiveClosurePlan" p LEFT JOIN "User" u ON u.id=p."financeOwnerId" WHERE p."matterId"=${matterId}`;
 const people=candidatesForMatter(await activeTailOwners(prisma),matter);
 const archives=await prisma.archiveRecord.findMany({where:{matterId},orderBy:{archivedAt:'asc'},select:{id:true,archiveNo:true,status:true,summary:true}});
 const { procedures, work, preservations, handovers } = facts.snapshot;
 const closeIssues = [
   procedures.length && `${procedures.length} 个程序未结束，请切换至对应程序，在案件信息中登记结案时间`,
   work.length && `${work.length} 项任务、期限或开庭未处置，请在时限或日程中办理`,
   preservations.length && `${preservations.length} 项保全仍生效`,
   handovers.length && `${handovers.length} 项交接待承接，请在日程中处理`
 ].filter((issue): issue is string => typeof issue === "string");
 return {status:matter.status,closeIssues,blockers:facts.blockers,financeOpen:facts.financeOpen,finance:hasCustomPermission(session.user,'finance.read')?facts.financeSnapshot:null,plan:plan?{financeOwnerId:plan.financeOwnerId,name:plan.name,serviceCompletedAt:plan.serviceCompletedAt,reason:plan.reason,revision:plan.revision,current:plan.fingerprint===facts.fingerprint}:null,people,archives,canSave:matter.status!=="ARCHIVED"&&hasCustomPermission(session.user,'archive.submit'),canSupplement:(matter.ownerId===session.user.id||matter.members.some(m=>m.userId===session.user.id&&(m.role==='LEAD'||m.role==='CO_LEAD')))&&scopeFor(session.user,'archive.supplement')==='OWN'&&hasCustomPermission(session.user,'archive.submit')};
}
export async function saveClosure(input:z.input<typeof closureInput>){const session=await requireSession('archive.submit');const result=await approvalTransaction(db=>saveClosureTx(db,session.user.id,input));revalidatePath('/matters/[id]','page');revalidatePath('/approvals');return result;}

// 仅展示案件概要和收尾责任，不下发案卷、财务快照或归档说明。
export async function getTailQueue() {
 const { user } = await requireSession("personal");
 const emergency = scopeFor(user,"matters.transfer")==="ALL";
 if (!emergency && user.role!=="FINANCE" && scopeFor(user,"finance.tail")!=="ALL") return null;
 const plans = await prisma.archiveClosurePlan.findMany({
  where: {
   ...(!emergency ? { financeOwnerId:user.id } : {}),
   matter: { status:"ARCHIVED", ...matterSummaryFilter(user.id) },
   OR: [{financeOwnerId:{not:null}}, {matter:{reimbursements:{some:{status:{in:["APPROVED","PENDING"]}}}}}]
  },
  select: { matterId:true,revision:true,financeOwnerId:true,financeOwner:{select:{name:true,active:true}},
    matter:{select:{title:true,internalCode:true,...tailMatterFields}} },
  orderBy:{updatedAt:"desc"}
 });
 if(!plans.length)return null;
 const owners=await activeTailOwners(prisma);
 return {plans:plans.map(({matter,...plan})=>({
   ...plan, matter:{title:matter.title,internalCode:matter.internalCode},
   people:candidatesForMatter(owners,matter).filter(person=>person.id!==plan.financeOwnerId)
 }))};
}

export async function transferTail(input:{matterId:string;revision:number;financeOwnerId:string;reason:string}) {
 const {user}=await requireSession("personal");
 const data=closureInput.omit({serviceCompletedAt:true}).parse(input);
 await approvalTransaction(async db=>{
  const plan=await db.archiveClosurePlan.findFirst({
   where:{matterId:data.matterId,matter:{status:"ARCHIVED",...matterSummaryFilter(user.id)}},
   select:{serviceCompletedAt:true}
  });
  if(!plan)throw new ActionError("该案没有可交接的收尾安排");
  await saveClosureTx(db,user.id,{...data,serviceCompletedAt:plan.serviceCompletedAt});
 });
 revalidatePath("/finance");
 revalidatePath("/schedule");
 revalidatePath("/matters/[id]","page");
}
