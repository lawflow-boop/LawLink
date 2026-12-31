import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { auditTx } from "@/server/audit";
import { intakeState } from "@/server/intakes/workflow";
import { matterReviewState } from "./matter-review";
import { notifyCoordination, coordinationRows, snapshot, type CoordinationRow, type Decision } from "./coordination";
import { isConflictReviewer, readHandlerIds } from "./waiver-authority";

type Db = Prisma.TransactionClient;
export type CoordinationItem = {
  checkId:string; scope:string; subject:string; relation:string; label:string; applicant:string;
  originalName:string; feedback:string; approximate:boolean; review:boolean; reference:string;
};

// 仅最新正式检索可办理。预检、已转换或已归档的来源不会出现在待办中。
async function loadCurrent(db:Db, id:string) {
  const check=await db.conflictCheck.findUnique({where:{id},include:{hits:true}});
  if (!check || (!check.intakeId && !check.matterId) || check.conclusion==="SAME_SUBJECT") return null;
  const where=check.intakeId ? {intakeId:check.intakeId} : {matterId:check.matterId};
  const latest=await db.conflictCheck.findFirst({where,orderBy:[{checkedAt:"desc"},{id:"desc"}],select:{id:true}});
  if(latest?.id!==id) return null;
  let ownerId:string;
  if(check.intakeId) {
    const {intake,subjectFingerprint}=await intakeState(db,check.intakeId);
    if(!["INTAKE","NEEDS_REVISION","PENDING_CONFIRMATION"].includes(intake.status)||check.subjectFingerprint!==subjectFingerprint) return null;
    ownerId=intake.ownerUserId??intake.createdById;
  } else {
    const {m,subjectFingerprint}=await matterReviewState(db,check.matterId!);
    if(m.deletedAt || m.status==="ARCHIVED" || check.subjectFingerprint!==subjectFingerprint) return null;
    ownerId=m.ownerId;
  }
  const state=snapshot(check.queryPayload);
  const rows=await coordinationRows(db,ownerId,check.hits,state,id);
  return {check,state,rows,ownerId};
}

export function allowedAction(row:CoordinationRow,userId:string,reviewer:boolean,handlers:string[]) {
  if(row.status==="OWNER" && row.previousId===userId) return "OWNER";
  if(row.status==="REVIEW" && reviewer && row.previousId!==userId && !handlers.includes(userId)) return "REVIEW";
  return null;
}

export async function coordinationQueue(db:Db,userId:string) {
  const reviewer=await isConflictReviewer(db,userId);
  const checks=await db.$queryRaw<{id:string}[]>`
    SELECT c.id FROM "ConflictCheck" c
    LEFT JOIN "Intake" i ON i.id=c."intakeId"
    LEFT JOIN "Matter" m ON m.id=c."matterId"
    WHERE c."queryPayload"->'coordination'->'matches'->0 IS NOT NULL
      AND (i.status::text IN ('INTAKE','NEEDS_REVISION','PENDING_CONFIRMATION')
        OR (m.id IS NOT NULL AND m."deletedAt" IS NULL AND m.status::text<>'ARCHIVED'))
      AND NOT EXISTS (SELECT 1 FROM "ConflictCheck" n
        WHERE (n."intakeId"=c."intakeId" OR n."matterId"=c."matterId")
        AND (n."checkedAt",n.id)>(c."checkedAt",c.id))
      AND (${reviewer} OR EXISTS (
        SELECT 1 FROM "ConflictHit" h
        LEFT JOIN "Matter" t ON h."targetType"='Matter' AND t.id=h."targetId"
        LEFT JOIN "Intake" j ON h."targetType"='Intake' AND j.id=h."targetId"
        WHERE h."checkId"=c.id AND COALESCE(t."ownerId",j."ownerUserId",j."createdById")=${userId}))
    ORDER BY c."checkedAt" DESC`;
  const items:CoordinationItem[]=[];
  for(const {id} of checks) {
    const current=await loadCurrent(db,id);
    if(!current) continue;
    const handlers=reviewer?await readHandlerIds(db,current.check):[];
    for(const row of current.rows) {
      const role=allowedAction(row,userId,reviewer,handlers);
      if(!role) continue;
      items.push({checkId:id,scope:row.scope,subject:row.name,relation:row.relation,label:row.label,
        applicant:row.applicant,originalName:row.originalName,feedback:row.feedback,approximate:row.approximate,
        review:role==="REVIEW", reference:row.sourceName+" · "+id.slice(-6)});
    }
  }
  return items;
}

export async function decideCoordinationTx(db: Db,userId:string,input:{
  checkId:string;scope:string;action:Decision["action"];note:string
}) {
  const current=await loadCurrent(db,input.checkId);
  if(!current) throw new ActionError("检索已失效，请刷新待办");
  const {check,state,rows}=current;
  const row=rows.find(r=>r.scope===input.scope);
  if(!row) throw new ActionError("承办关系已变化，请刷新待办");
  const handlers=await readHandlerIds(db,check);
  const role=allowedAction(row,userId,await isConflictReviewer(db,userId),handlers);
  if(!role || (role==="REVIEW")!==(input.action==="ALLOW"||input.action==="DENY"))
    throw new ActionError("无权处理或该项已处理，请刷新待办");
  const note=input.note.trim();
  if(!note) throw new ActionError("请填写核对意见");
  const decision={scope:row.scope,action:input.action,actor:userId,at:new Date().toISOString(),note};
  await db.conflictCheck.update({where:{id:check.id},data:{queryPayload:{
    ...(check.queryPayload as Prisma.JsonObject),coordination:{matches:state.matches,decisions:[...state.decisions,decision]}
  }}});
  if(input.action==="DISPUTE") await notifyCoordination(db,[{...row,status:"REVIEW"}],handlers);
  else await db.notification.create({data:{userId:current.ownerId,type:"SYSTEM",
    title:input.action==="DENY"?"所内业务冲突裁决未通过":"所内协调意见已更新，请核对冲突复核进度",
    href:check.intakeId?"/intakes/"+check.intakeId:"/conflicts?matterId="+check.matterId}});
  await auditTx(db,{userId,action:"CONFLICT_COORDINATION",targetType:"ConflictCheck",targetId:check.id,
    detail:{scope:row.scope,action:input.action,note}});
  return {intakeId:check.intakeId,matterId:check.matterId};
}
