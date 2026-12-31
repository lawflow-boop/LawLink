import { currentHits } from "./submitted-intakes";
import {readHandlerIds} from "./waiver-authority";
import {notifyCoordination,assertCoordination,coordinationNotes,coordinationRows,snapshot} from "./coordination";
/** 案件动态冲突复核：保留事实记录，以当前主体及服务范围计算是否需要复核。 */
import {Prisma} from '@prisma/client';
import {matterAssociationFilter} from '@/lib/permissions';
import {buildIntakeConflictQueries} from '@/lib/approvals/intake-detail';
import {enrichOrgLegalReps} from '@/lib/conflicts/name-normalize';
import {decryptIdNumber} from '@/lib/clients/id-number-crypto';
import {currentActor,fingerprint,intakeWorkflowReady} from '@/server/intakes/workflow';
import {runConflictCheck,hasNewOrEscalatedHits,dedupAndSortHits} from './algorithm';
import {matchFirmMembers} from './firm-members';
import {assertHighRiskWaiverTx,inheritWaiversTx,readWaiverGate,readWaiverViews,waiverHitView} from './waiver-core';
import {readConflictPayload} from '@/lib/approvals/intake-detail';
import {auditTx} from '@/server/audit';
import { ActionError } from "@/lib/action-error";
export async function matterReviewState(db:Prisma.TransactionClient,id:string){
 const m=await db.matter.findUniqueOrThrow({where:{id},include:{parties:{orderBy:{id:'asc'}},primaryClient:true,clientLinks:{orderBy:{clientId:'asc'},select:{client:{select:{id:true,name:true,formerNames:true,legalRep:true,idNumber:true,deletedAt:true}}}},procedures:{orderBy:{id:'asc'},select:{id:true,type:true,engagement:true,isExternalLead:true,caseNumber:true,procedureParties:{orderBy:{id:'asc'},select:{partyId:true,standing:true,ordinal:true}}}}}});
 // 老案可能只在客户关联中登记共同委托人。补齐遗漏身份，避免重复触发同一主体。
 const parties = [...m.parties];
 const queries=buildIntakeConflictQueries({client:m.primaryClient,parties},decryptIdNumber);
 const linked = [m.primaryClient,...(m.clientLinks ?? []).map(l=>l.client)];
 for(const client of linked){
  if(!client || client.deletedAt) continue;
  const name=client.name.trim(), idNumber=client.idNumber ? decryptIdNumber(client.idNumber).trim() : "";
  const formerNames=(client.formerNames ?? []).map(x=>x.trim()).filter(x=>x&&x!==name);
  const legalRep=client.legalRep?.trim() || "";
  if(!name && !idNumber) continue;
  const same = queries.filter(q=>q.role==="CLIENT_PARTY" && q.name===name);
  if(formerNames.length){
   for(const q of same){
    const merged=[...new Set([...(q.formerNames??[]),...formerNames])].filter((n)=>n&&n!==name);
    if(merged.length&&JSON.stringify(merged)!==JSON.stringify(q.formerNames??[]))q.formerNames=merged;
   }
  }
  if(same.some(q=>!idNumber || q.idNumber===idNumber)) continue;
  const missing=same.find(q=>!q.idNumber);
  if(missing) missing.idNumber=idNumber;
  else queries.push({role:"CLIENT_PARTY",name,idNumber,...(formerNames.length?{formerNames}:{}),...(legalRep?{legalRep}:{})});
 }
 const fingerprintProcedures=(m.procedures ?? []).map(({caseNumber:_cn,...rest})=>{void _cn;return rest;});
 const caseNumbers=(m.procedures ?? []).map(p=>p.caseNumber?.trim()||"").filter(Boolean);
 const scopes=await db.$queryRaw`SELECT s.* FROM "BillingProcedureScope" s JOIN "Billing" b ON b.id=s."billingId" WHERE b."matterId"=${id} AND b.status='ACTIVE' ORDER BY s."billingId",s."procedureId"`;
 const subjectFingerprint=fingerprint({queries,category:m.category,serviceScope:m.serviceScope,procedures:fingerprintProcedures,scopes});return {m,queries,caseNumbers,subjectFingerprint};
}
async function riskIncreased(db:Prisma.TransactionClient,matterId:string,
 state:Awaited<ReturnType<typeof matterReviewState>>, hits:Parameters<typeof hasNewOrEscalatedHits>[0],check?:Parameters<typeof assertCoordination>[1],storedPayload?:unknown){
 const execQueries=enrichOrgLegalReps(state.queries,{client:state.m.primaryClient,parties:state.m.parties});
 const fresh=await runConflictCheck(execQueries,{excludeMatterId:matterId,preserveSubmissionOrder:true,excludeIntakeId:state.m.intakeId??undefined,category:state.m.category,caseNumbers:state.caseNumbers,db});
 const members=await matchFirmMembers(execQueries,db);
 if(hasNewOrEscalatedHits(hits,dedupAndSortHits([...fresh.hits,...members.hits])))return true;
 const stored=snapshot(check?.queryPayload??storedPayload);
 if(fresh.coordination?.some(m=>!stored.matches.some(old=>old.key===m.key)))return true;
 if(check)await assertCoordination(db,check,state.m.ownerId,fresh.coordination);
 return false;
}
async function assertReviewer(db:Prisma.TransactionClient,userId:string,matterId:string){
 await currentActor(db,userId,'matters.write');
 if(!await db.matter.count({where:{id:matterId,deletedAt:null,status:{not:'ARCHIVED'},...matterAssociationFilter(userId)}}))throw new ActionError('仅本案经办可以复核在办案件');
 if(!await intakeWorkflowReady(db))throw new ActionError('动态冲突复核尚未启用');
}
/** inheritWaiversFromCheckId：承接收案时带入收案检索上已签核的豁免（否则案件承接门禁会因新检索记录无豁免而锁死）。 */
export async function recordMatterReviewTx(db:Prisma.TransactionClient,userId:string,matterId:string,inheritedNote?:string,inheritWaiversFromCheckId?:string){
 const state=await matterReviewState(db,matterId);
 if(!state.queries.length)throw new ActionError('请先登记本案当事人');
 const execQueries=enrichOrgLegalReps(state.queries,{client:state.m.primaryClient,parties:state.m.parties});
 const result=await runConflictCheck(execQueries,{excludeMatterId:matterId,preserveSubmissionOrder:true,excludeIntakeId:state.m.intakeId??undefined,category:state.m.category,caseNumbers:state.caseNumbers,db});
 const {hits:memberHits,notes:firmMemberNotes}=await matchFirmMembers(execQueries,db);
 result.hits=dedupAndSortHits([...result.hits,...memberHits]);
 const matches=result.coordination??[];
 const prior=inheritWaiversFromCheckId && matches.length
   ? await db.conflictCheck.findUnique({where:{id:inheritWaiversFromCheckId},select:{queryPayload:true}}) : null;
 const coordination={matches,decisions:snapshot(prior?.queryPayload).decisions};
 const currentRows=await coordinationRows(db,state.m.ownerId,result.hits,coordination);
 coordination.decisions=coordination.decisions.filter(d=>currentRows.some(r=>r.scope===d.scope));
 const decided=Boolean(inheritedNote)||result.hits.length===0;
 const check=await db.conflictCheck.create({data:{queryPayload:{coordination,queries:state.queries,clientOwnershipNotes:coordinationNotes(currentRows),firmMemberNotes},conclusion:decided?'DIFFERENT':'PENDING',note:inheritedNote??(decided?'系统检索未命中，仍须结合实际业务判断':null),decidedById:decided?userId:null,decidedAt:decided?new Date():null,hits:{create:result.hits.map(({hitType,targetType,targetId,matchedName,matchedField,matchedValue,matchedRatio,severity,reason})=>({hitType,targetType,targetId,matchedName,matchedField,matchedValue,matchedRatio,severity,reason}))}}});
 await db.$executeRaw`UPDATE "ConflictCheck" SET "matterId"=${matterId},"subjectFingerprint"=${state.subjectFingerprint} WHERE id=${check.id}`;
 const inheritedWaiverCount=inheritWaiversFromCheckId?await inheritWaiversTx(db,inheritWaiversFromCheckId,check.id):0;
 if(inheritedWaiverCount>0 && (db as unknown as {matter?:{updateMany?:unknown}}).matter?.updateMany){
  const inherited=await db.conflictWaiver.findMany({where:{checkId:check.id},select:{kind:true}});
  if(inherited.some(w=>(w.kind??'WAIVER')==='WAIVER')){
   const restrictIds=[...new Set([matterId,...result.hits.filter(h=>h.targetType==='Matter'&&(h.severity==='HIGH'||h.severity==='BLOCKING')).map(h=>h.targetId)])];
   await db.matter.updateMany({where:{id:{in:restrictIds},deletedAt:null,teamAccessRestricted:false},data:{teamAccessRestricted:true}});
  }
 }
 if(currentRows.some(r=>r.pending)){
  const liveRows=inheritedWaiverCount?await coordinationRows(db,state.m.ownerId,await db.conflictHit.findMany({where:{checkId:check.id}}),coordination,check.id):currentRows;
  await notifyCoordination(db,liveRows,await readHandlerIds(db,{matterId}));
 }
 await auditTx(db,{userId,action:'MATTER_CONFLICT_RUN',targetType:'ConflictCheck',targetId:check.id,detail:{matterId,hitCount:result.hits.length,inherited:Boolean(inheritedNote),inheritedWaiverCount}});return {id:check.id};
}
export async function runMatterReviewTx(db:Prisma.TransactionClient,userId:string,matterId:string){await assertReviewer(db,userId,matterId);return recordMatterReviewTx(db,userId,matterId);}
export async function decideMatterReviewTx(db:Prisma.TransactionClient,userId:string,matterId:string,checkId:string,conclusion:'DIFFERENT'|'SAME_SUBJECT'|'NEED_INFO',note:string){
 await assertReviewer(db,userId,matterId);if(!note.trim())throw new ActionError('请填写复核理由及处理措施');
 const state=await matterReviewState(db,matterId);
 const [row]=await db.$queryRaw<{id:string;subjectFingerprint:string}[]>`SELECT id,"subjectFingerprint" FROM "ConflictCheck" WHERE "matterId"=${matterId} ORDER BY "checkedAt" DESC,id DESC LIMIT 1`;
 if(!row||row.id!==checkId||row.subjectFingerprint!==state.subjectFingerprint)throw new ActionError('主体或范围已变化，请重新检索');
 const check=await db.conflictCheck.findUniqueOrThrow({where:{id:checkId},include:{hits:true}});
 if(await riskIncreased(db,matterId,state,check.hits,undefined,check.queryPayload))throw new ActionError('新增冲突命中或风险上升，请重新检索');
 if(conclusion==='DIFFERENT'){await assertHighRiskWaiverTx(db,checkId);await assertCoordination(db,check,state.m.ownerId);}
 await db.conflictCheck.update({where:{id:checkId},data:{conclusion,note:note.trim(),decidedById:userId,decidedAt:new Date()}});
 await auditTx(db,{userId,action:'MATTER_CONFLICT_DECISION',targetType:'ConflictCheck',targetId:checkId,detail:{matterId,conclusion,note:note.trim()}});return {id:checkId};
}
/** 调用者已限定案件正文权限；不返回命中案件ID或全文。 */
export async function readMatterReview(db:Prisma.TransactionClient,matterId:string){
 if(!await intakeWorkflowReady(db))return null;
 const state=await matterReviewState(db,matterId);
 const ids=await db.$queryRaw<{id:string;subjectFingerprint:string}[]>`SELECT id,"subjectFingerprint" FROM "ConflictCheck" WHERE "matterId"=${matterId} ORDER BY "checkedAt" DESC,id DESC LIMIT 1`;
 const rows=ids.length?await db.conflictCheck.findMany({where:{id:{in:ids.map(r=>r.id)}},orderBy:[{checkedAt:'desc'},{id:'desc'}],include:{hits:true,decidedBy:{select:{name:true}}}}):[];
 const targets = rows.flatMap(r => r.hits.filter(h => h.targetType === "Matter").map(h => h.targetId));
 const restricted = new Map(targets.length ? (await db.matter.findMany({
   where: { id: { in: targets }, deletedAt: null, teamAccessRestricted: true },
   select: { id: true, title: true, internalCode: true }
 })).map(m => [m.id, m]) : []);
 function hitReason(h: { targetId: string; reason: string }) {
   const m = restricted.get(h.targetId);
   return m ? `【受限】${m.internalCode} ${m.title} · ${h.reason}` : h.reason;
 }
 const checks = await Promise.all(rows.map(async r => {
   const payload = readConflictPayload(r.queryPayload);
   const activeHits = await currentHits(db,r.hits,r.checkedAt);
   const gate = await readWaiverGate(db, r.id);
   const coordination=await coordinationRows(db,state.m.ownerId,r.hits,snapshot(r.queryPayload),r.id);
   return {
     id: r.id, checkedAt: r.checkedAt, conclusion: r.conclusion, note: r.note,
     decidedBy: r.decidedBy?.name, decidedAt: r.decidedAt,
     current: ids.find(x => x.id === r.id)?.subjectFingerprint === state.subjectFingerprint,
     coordinationPending:coordination.some(r=>r.pending),clientOwnershipNotes: coordinationNotes(coordination), firmMemberNotes: payload.firmMemberNotes,
     hasHighRisk: gate.hits.length > 0, waiverSatisfied: gate.satisfied,
     pendingHits: gate.pending.map(waiverHitView), waivers: await readWaiverViews(db, r.id),
     hits: activeHits.map(h => ({
       id: h.id, reason: hitReason(h), matchedName: h.matchedName, matchedValue: h.matchedValue, severity: h.severity
     }))
   };
 }));
 const latestCurrent=!!ids.length&&ids[0].subjectFingerprint===state.subjectFingerprint;
 // 结论已通过但仍有未处理的高风险命中（复核人停用/撤权、附件被删、尚无有效豁免或非同一主体认定）：承接门禁会拦，须重新处理——卡片须可见才处理得了
 // 读路径只比较，不生成核查记录。与正式承接门禁共用同一套风险比较。
 const changedRisk=Boolean(latestCurrent && rows[0] && state.m.status!=="ARCHIVED" &&
   await riskIncreased(db,matterId,state,rows[0].hits,undefined,rows[0].queryPayload));
 const waiverGate=Boolean(!changedRisk&&latestCurrent&&checks[0]?.hasHighRisk&&!checks[0].waiverSatisfied);
 return {changedRisk,subjectNames:[...new Set(state.queries.map(q=>q.name).filter(Boolean))],needsReview:changedRisk||!!checks[0]?.coordinationPending||!ids.length||!latestCurrent||rows[0]?.conclusion!=='DIFFERENT',waiverGate,checks};
}

/** 新范围正式进入办理前复核；事实登记和待办记录不受此门禁阻断。 */
export async function assertMatterReviewCurrent(db:Prisma.TransactionClient,matterId:string){
 const state=await matterReviewState(db,matterId);
 const [row]=await db.$queryRaw<{id:string;subjectFingerprint:string}[]>`SELECT id,"subjectFingerprint" FROM "ConflictCheck" WHERE "matterId"=${matterId} ORDER BY "checkedAt" DESC,id DESC LIMIT 1`;
 if(!row||row.subjectFingerprint!==state.subjectFingerprint)throw new ActionError('主体或代理范围已变化，请从案件的「更多操作」进入冲突复核');
 const check=await db.conflictCheck.findUniqueOrThrow({where:{id:row.id},include:{hits:true}});if(check.conclusion!=='DIFFERENT')throw new ActionError('本案当前冲突复核尚未通过');
 if(await riskIncreased(db,matterId,state,check.hits,check))throw new ActionError('检索后新增相关命中或风险上升，请重新复核再承接');
 // P2 分级审批：承接前实时复核 HIGH/BLOCKING 命中的书面豁免仍有效（复核人在职且仍持资格）
 await assertHighRiskWaiverTx(db,row.id);
}
