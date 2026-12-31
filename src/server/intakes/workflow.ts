import { currentHits } from "@/server/conflicts/submitted-intakes";
import {assertCoordination} from "@/server/conflicts/coordination";
import { intakeGaps } from "./schemas";
import {assertNoPendingIntakeHandover} from "./handover";
/** 收案补正与送审轮次。所有写入在共用授权锁和 Serializable 事务中执行。 */
import {createHash,randomUUID} from 'node:crypto';
import {Prisma} from '@prisma/client';
import {resolveRoleUser} from '@/lib/roles/service';
import {scopeFor} from '@/lib/roles/catalog';
import {requireApprovalRoute} from '@/lib/approvals/service';
import {isUnifiedApprovalEnabled} from '@/lib/approvals/engine';
import {cancelApprovalRequestTx,createApprovalRequestTx,notifyApprovalUsersTx} from '@/server/approvals/runtime';
import {buildIntakeConflictQueries} from '@/lib/approvals/intake-detail';
import {enrichOrgLegalReps} from '@/lib/conflicts/name-normalize';
import {decryptIdNumber} from '@/lib/clients/id-number-crypto';
import {runConflictCheck,hasNewOrEscalatedHits} from '@/server/conflicts/algorithm';
import {matchFirmMembers} from '@/server/conflicts/firm-members';
import {assertHighRiskWaiverTx} from '@/server/conflicts/waiver-core';
import {auditTx} from '@/server/audit';
import { ActionError } from "@/lib/action-error";
export async function intakeWorkflowReady(db:Prisma.TransactionClient){const [r]=await db.$queryRaw<{ready:boolean}[]>`SELECT to_regclass('public."IntakeRevision"') IS NOT NULL AS ready`;return r?.ready===true;}
export async function currentActor(db:Prisma.TransactionClient,userId:string,key:'matters.write'|'intakes.create'|'documents.write'|'schedule.write'){
 await db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(72606101)`;
 const user=await db.user.findUnique({where:{id:userId},select:{id:true,active:true,role:true}});if(!user?.active)throw new ActionError('账号已停用');
 const current=await resolveRoleUser(user.id,user.role,db);if(!current.enabled||(user.role==='CUSTOM'&&!scopeFor(current,key)))throw new ActionError('当前岗位无权处理');return current;
}
export async function assertIntakeEditor(db:Prisma.TransactionClient,userId:string,id:string,states=['INTAKE','NEEDS_REVISION'],key:'matters.write'|'intakes.create'|'documents.write'|'schedule.write'='matters.write'){
 await currentActor(db,userId,key);await db.$queryRaw`SELECT id FROM "Intake" WHERE id=${id} FOR UPDATE`;
 const intake=await db.intake.findUnique({where:{id}});if(!intake||(intake.createdById!==userId&&intake.ownerUserId!==userId))throw new ActionError('仅申请人或当前主办可以修改收案');
 if(!states.includes(intake.status))throw new ActionError('当前收案不可修改；待审批申请请先撤回');return intake;
}
export async function assertLiveAssignees(db:Prisma.TransactionClient,ids:string[]){
 for(const id of new Set(ids)){const u=await db.user.findUnique({where:{id},select:{active:true,role:true}});if(!u?.active)throw new ActionError('承办人员已停用或不存在，请重新指定');const role=await resolveRoleUser(id,u.role,db);if(!role.enabled||(u.role==='CUSTOM'&&!scopeFor(role,'matters.write')))throw new ActionError('承办人员已无办案权限，请重新指定');}
}
export const intakeFields=['title','category','causeId','causeFreeText','description','receivedAt','clientId','clientType','contactName','contactPhone','firstProcedureType','firstAgency','jurisdiction','ourStanding','claimAmount','claimDescription','barFiling','counterclaim','businessType','serviceScope','deliverables','counselType','serviceStart','serviceEnd','feeType','feeAmount','contingencyTerms','feeSchedule','feeNote','ownerUserId','coUserIds'] as const;
function ordered(value:unknown):unknown{if(Array.isArray(value))return value.map(ordered);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,ordered(v)]));return value;}
export function fingerprint(value:unknown){return createHash('sha256').update(JSON.stringify(ordered(JSON.parse(JSON.stringify(value))))).digest('hex');}
export function intakeSubjectFingerprint(
  i: Pick<import("@prisma/client").Intake, "category" | "serviceScope" | "firstProcedureType" | "ourStanding" | "businessType">,
  queries: ReturnType<typeof buildIntakeConflictQueries>
) {
  return fingerprint({ queries, category: i.category, serviceScope: i.serviceScope, firstProcedureType: i.firstProcedureType, ourStanding: i.ourStanding, businessType: i.businessType });
}
export async function intakeState(db:Prisma.TransactionClient,id:string){
 const i=await db.intake.findUniqueOrThrow({where:{id},include:{client:true,parties:{orderBy:[{role:'asc'},{ordinal:'asc'},{id:'asc'}]},documents:{where:{deletedAt:null},orderBy:{id:'asc'},select:{id:true,name:true,size:true,sha256:true,category:true}}}});
 const fields=Object.fromEntries(intakeFields.map(k=>[k,i[k]]));
 const parties=i.parties.map(({id:_id,intakeId:_intakeId,matterId:_matterId,createdAt:_createdAt,updatedAt:_updatedAt,...p})=>{void [_id,_intakeId,_matterId,_createdAt,_updatedAt];return p;});
 const queries=buildIntakeConflictQueries(i,decryptIdNumber);
 const snapshot={fields,parties,documents:i.documents,client:i.parties.some(p=>p.role==='CLIENT_PARTY')?null:i.client?{name:i.client.name,type:i.client.type,idType:i.client.idType,idNumber:i.client.idNumber}:null};
 const subjectFingerprint=intakeSubjectFingerprint(i, queries);
 return {intake:i,snapshot,queries,subjectFingerprint,fingerprint:fingerprint(snapshot)};
}
export class EarlierIntakeError extends ActionError {
 constructor(readonly queries: ReturnType<typeof buildIntakeConflictQueries>){
  super("已有相关收案先行送审，请重新检索并完成冲突复核");
 }
}
export async function assertFreshIntakeCheck(db:Prisma.TransactionClient,id:string,requireConclusion=false){
 const state=await intakeState(db,id),check=await db.conflictCheck.findFirst({where:{intakeId:id},orderBy:[{checkedAt:'desc'},{id:'desc'}],include:{hits:true}});
 if(!check)throw new ActionError('请先运行本收案正式冲突检索');
 const [meta]=await db.$queryRaw<{subjectFingerprint:string|null}[]>`SELECT "subjectFingerprint" FROM "ConflictCheck" WHERE id=${check.id}`;
 if(meta.subjectFingerprint!==state.subjectFingerprint)throw new ActionError('主体、角色或服务范围已变化，请重新检索');
 if(requireConclusion&&check.conclusion!=='DIFFERENT')throw new ActionError('冲突核查尚未确认可承接，请先完成利益冲突结论确认');
 const activeHits=await currentHits(db,check.hits,check.checkedAt);
 if(requireConclusion&&activeHits.length&&!check.note?.trim())throw new ActionError('有命中时必须填写排除冲突的复核理由');
 const execQueries=enrichOrgLegalReps(state.queries,state.intake);
 const current=await runConflictCheck(execQueries,{excludeIntakeId:id,preserveSubmissionOrder:state.intake.status==="PENDING_CONFIRMATION",category:state.intake.category,db});
 const memberRes=(db as unknown as {user?:{findMany?:unknown}}).user?.findMany ? await matchFirmMembers(execQueries,db) : {hits:[]};
 const combined=[...(current.hits??[]),...(memberRes.hits??[])];
 // 与案件动态复核同一口径：同时合并本所成员命中，新增命中或风险上升才要求重新检索
 if(hasNewOrEscalatedHits(activeHits,combined)){
  const pending=combined.filter(h=>h.targetType==="Intake");
  if(pending.length && hasNewOrEscalatedHits(activeHits,pending))throw new EarlierIntakeError(state.queries);
  throw new ActionError('出现新的冲突命中或风险上升，请重新检索并复核');
 }
 if(requireConclusion)await assertCoordination(db,check,state.intake.ownerUserId??state.intake.createdById,current.coordination);
 return {...state,check:{...check,hits:activeHits}};
}
export async function latestIntakeApprovalRequestId(db:Prisma.TransactionClient,intakeId:string):Promise<string|null>{
 if(!(db as unknown as {intakeRevision?:{findFirst?:unknown}}).intakeRevision?.findFirst)return null;
 const latest=await db.intakeRevision.findFirst({where:{intakeId},orderBy:{round:'desc'},select:{approvalRequestId:true}});
 return latest?.approvalRequestId??null;
}
export async function submitIntakeTx(db:Prisma.TransactionClient,userId:string,id:string,submittedNumber?:string){
 await assertNoPendingIntakeHandover(db,id);
 if(!await intakeWorkflowReady(db))throw new ActionError('收案轮次功能尚未启用');
 const i=await assertIntakeEditor(db,userId,id);
 const firmCaseNo = typeof submittedNumber === "string" ? submittedNumber.trim() : "";
 if (firmCaseNo.length > 100) throw new ActionError("所案号不能超过100字");
 const subject = await db.intake.findUniqueOrThrow({
   where: { id }, select: {
     client: { select: { name: true, deletedAt: true } },
     parties: { select: { role: true, name: true } }
   }
 });
 const gaps = intakeGaps({
   ...i, firmCaseNo, parties: subject.parties,
   clientId: null, clientName: subject.client?.deletedAt ? null : subject.client?.name
 });
 if (Object.keys(gaps).length) throw new ActionError(Object.values(gaps).join("，"));
 if (await db.matter.findUnique({ where: { firmCaseNo }, select: { id: true } })) {
   throw new ActionError("所案号已使用，请核对后重新提交");
 }
 await assertLiveAssignees(db,[i.ownerUserId??i.createdById,...i.coUserIds]);
 const unified=await isUnifiedApprovalEnabled('INTAKE_APPROVE',db);
 if(!unified)await requireApprovalRoute({action:'INTAKE_APPROVE',category:i.category,requesterId:i.createdById},db);
 const state=await assertFreshIntakeCheck(db,id,true);
 if(state.check.hits.some(h=>h.severity==='HIGH'||h.severity==='BLOCKING')){
  await assertHighRiskWaiverTx(db,state.check.id);
 }
 const [count]=await db.$queryRaw<{round:number}[]>`SELECT COALESCE(MAX(round),0)+1 AS round FROM "IntakeRevision" WHERE "intakeId"=${id}`;
 const priorRequestId=await latestIntakeApprovalRequestId(db,id);
 const people=await db.user.findMany({where:{id:{in:[i.ownerUserId??i.createdById,...i.coUserIds]}},select:{id:true,name:true}});
 const cause=i.causeId?await db.causeOfAction.findUnique({where:{id:i.causeId},select:{name:true}}):null;
 const frozen={...state.snapshot,fields:{...state.snapshot.fields,firmCaseNo}};
 const snapshot={...frozen,display:{people,cause: cause?.name??null},conflict:{id:state.check.id,queries:state.queries,hits:state.check.hits,conclusion:state.check.conclusion,note:state.check.note}};
 const revisionId=randomUUID();
 await db.$executeRaw`INSERT INTO "IntakeRevision" (id,"intakeId",round,snapshot,fingerprint,"checkId","submittedById","submittedAt") VALUES (${revisionId},${id},${count.round},${JSON.stringify(snapshot)}::jsonb,${fingerprint(frozen)},${state.check.id},${userId},clock_timestamp())`;
 let approvalRequestId:string|null=null;
 let activeAssigneeIds:string[]=[];
 if(unified){
  const created=await createApprovalRequestTx(db,{
   title:`收案审批 · ${i.title}`,
   requesterId:userId,
   intakeId:id,
   priorRequestId,
   bizType:'INTAKE_REVISION',
   bizId:revisionId,
   items:[{key:'intake',action:'INTAKE_APPROVE',label:'收案审批',matterCategory:i.category}]
  });
  approvalRequestId=created.requestId;
  activeAssigneeIds=created.activeAssigneeIds;
  await db.$executeRaw`UPDATE "IntakeRevision" SET "approvalRequestId"=${approvalRequestId} WHERE id=${revisionId}`;
 }
 await db.intake.update({where:{id},data:{status:'PENDING_CONFIRMATION',declinedReason:null}});
 await db.$executeRaw`UPDATE "Intake" SET "workflowRevision"="workflowRevision"+1 WHERE id=${id}`;
 await auditTx(db,{userId,action:'INTAKE_SUBMIT_ROUND',targetType:'Intake',targetId:id,detail:{round:count.round,checkId:state.check.id,approvalRequestId,attachmentIds:state.intake.documents.map(d=>d.id)}});
 return {id,round:count.round,unified,approvalRequestId,activeAssigneeIds};
}
export async function assertIntakeConvertible(db:Prisma.TransactionClient,id:string){
 await assertNoPendingIntakeHandover(db,id);
 if(!await intakeWorkflowReady(db))return;
 const state=await assertFreshIntakeCheck(db,id,true);
 await assertLiveAssignees(db,[state.intake.ownerUserId??state.intake.createdById,...state.intake.coUserIds]);
 const [round]=await db.$queryRaw<{fingerprint:string;checkId:string;firmCaseNo:string|null}[]>`SELECT fingerprint,"checkId",snapshot->'fields'->>'firmCaseNo' AS "firmCaseNo" FROM "IntakeRevision" WHERE "intakeId"=${id} ORDER BY round DESC LIMIT 1`;
 // 旧轮次没有所案号，保留原有指纹与自动编号路径。
 const firmCaseNo = round?.firmCaseNo;
 const expected = firmCaseNo ? fingerprint({...state.snapshot,fields:{...state.snapshot.fields,firmCaseNo}}) : state.fingerprint;
 if(!round||round.fingerprint!==expected||round.checkId!==state.check.id)throw new ActionError('送审内容已变化，请撤回并重新提交');
 if (firmCaseNo && await db.matter.findUnique({ where: { firmCaseNo }, select: { id: true } })) {
   throw new ActionError("所案号已使用，请退回补正");
 }
 return firmCaseNo;
}
export async function withdrawIntakeTx(db:Prisma.TransactionClient,userId:string,id:string,reason:string){
 if(!reason.trim())throw new ActionError('请填写撤回原因');await assertIntakeEditor(db,userId,id,['PENDING_CONFIRMATION']);
 const approvalRequestId=await latestIntakeApprovalRequestId(db,id);
 if(approvalRequestId){
  const cancelled=await cancelApprovalRequestTx(db,{approvalRequestId,userId,reason:reason.trim()});
  await notifyApprovalUsersTx(db,{
   userIds:cancelled.cancelledAssigneeIds,excludeUserId:userId,
   title:'收案审批待办已撤回',content:`${cancelled.title} 已由申请人撤回补正`,
   href:`/approvals?type=INTAKE_APPROVE&id=${id}`,refType:'Intake',refId:id,priority:'NORMAL'
  });
 }
 await db.intake.update({where:{id},data:{status:'NEEDS_REVISION',declinedReason:reason.trim()}});
 await db.$executeRaw`UPDATE "Intake" SET "workflowRevision"="workflowRevision"+1 WHERE id=${id}`;
 await auditTx(db,{userId,action:'INTAKE_WITHDRAW',targetType:'Intake',targetId:id,detail:{reason:reason.trim()}});return {id};
}
export async function assertIntakeDocumentChange(db:Prisma.TransactionClient,userId:string,intakeId:string,documentId?:string){
 if(!await intakeWorkflowReady(db))return;
 await assertIntakeEditor(db,userId,intakeId,undefined,'documents.write');
 if(documentId){const [used]=await db.$queryRaw<{count:bigint}[]>`SELECT COUNT(*) AS count FROM "IntakeRevision" WHERE "intakeId"=${intakeId} AND snapshot->'documents' @> ${JSON.stringify([{id:documentId}])}::jsonb`;if(Number(used.count))throw new ActionError('该材料已固定于送审轮次，请保留原件并上传补正材料');}
}
