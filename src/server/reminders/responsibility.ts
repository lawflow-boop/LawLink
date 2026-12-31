import {assertDeadlineAction} from "@/lib/service-events/review";
/** 事项责任与生命周期；创建触发器覆盖人工、导入与规则生成入口。 */
import { inWorkFilter } from "@/lib/matters/work-filter";
import { flagCompanions,lockCompanionSource, syncCompanionDates } from "@/server/tasks/companion-dates";
import {Prisma} from '@prisma/client';
import {z} from 'zod';
import {resolveRoleUser} from '@/lib/roles/service';
import {hasCustomPermission} from '@/lib/roles/catalog';
import {matterAssociationFilter} from '@/lib/permissions';
import {currentActor,assertLiveAssignees} from '@/server/intakes/workflow';
import {retireScheduleReminders} from './schedule';
import {auditTx} from '@/server/audit';
import { ActionError } from "@/lib/action-error";
import { parseCompanionMarker } from "@/lib/service-events/companion-checklist";
import { shDayKey } from "@/lib/ui/sh-time";
export async function responsibilityReady(db:Prisma.TransactionClient){const [r]=await db.$queryRaw<{ready:boolean}[]>`SELECT to_regclass('public."WorkResponsibility"') IS NOT NULL AS ready`;return r?.ready===true;}
export type WorkRow={id:string;targetId:string;kind:'Task'|'Deadline'|'Hearing'|'Urgent';matterId:string|null;intakeId:string|null;title:string;dueAt:Date|null;assigneeId:string;name:string;active:boolean;proposedAssigneeId:string|null;proposedName:string|null;acceptedAt:Date|null;state:'OPEN'|'DONE'|'CANCELLED';revision:number;reason:string|null};
/** 已有对象权限由调用方进一步按 matterId/intakeId/assignee 限定。 */
export async function readWorkRows(db:Prisma.TransactionClient, scope?: { matters: string[]; intakes: string[]; openOnly?: boolean }){
 if(!await responsibilityReady(db))return [] as WorkRow[];
 return db.$queryRaw<WorkRow[]>`SELECT * FROM (SELECT w.id,COALESCE(w."taskId",w."deadlineId",w."hearingId") AS "targetId",CASE WHEN w."taskId" IS NOT NULL THEN 'Task' WHEN w."deadlineId" IS NOT NULL THEN 'Deadline' ELSE 'Hearing' END AS kind,COALESCE(t."matterId",p."matterId") AS "matterId",NULL::text AS "intakeId",COALESCE(t.title,d.title,h.title) AS title,COALESCE(t."dueAt",d."dueAt",h."startsAt") AS "dueAt",w."assigneeId",u.name,(u.active AND (u.role<>'CUSTOM' OR (r.active IS TRUE AND EXISTS(SELECT 1 FROM "RolePermission" rp WHERE rp."roleId"=r.id AND rp."permissionKey"='matters.write')))) AS active,w."proposedAssigneeId",v.name AS "proposedName",w."acceptedAt",w.state::text,w.revision,w.reason FROM "WorkResponsibility" w LEFT JOIN "Task" t ON t.id=w."taskId" LEFT JOIN "Deadline" d ON d.id=w."deadlineId" LEFT JOIN "Hearing" h ON h.id=w."hearingId" LEFT JOIN "MatterProcedure" p ON p.id=COALESCE(d."procedureId",h."procedureId") JOIN "User" u ON u.id=w."assigneeId" LEFT JOIN "RoleDefinition" r ON r.id=u."roleDefinitionId" LEFT JOIN "User" v ON v.id=w."proposedAssigneeId"
 UNION ALL SELECT i.id,i.id,'Urgent',i."matterId",i."intakeId",i.title,i."dueAt",i."assigneeId",u.name,(u.active AND (u.role<>'CUSTOM' OR (r.active IS TRUE AND EXISTS(SELECT 1 FROM "RolePermission" rp WHERE rp."roleId"=r.id AND rp."permissionKey"='matters.write')))),i."proposedAssigneeId",v.name,i."acceptedAt",i.state::text,i.revision,i.reason FROM "IntakeUrgentItem" i JOIN "User" u ON u.id=i."assigneeId" LEFT JOIN "RoleDefinition" r ON r.id=u."roleDefinitionId" LEFT JOIN "User" v ON v.id=i."proposedAssigneeId") work
 ${scope ? Prisma.sql`WHERE (work."matterId" = ANY(${scope.matters}::text[]) OR (work."matterId" IS NULL AND work."intakeId" = ANY(${scope.intakes}::text[]))) ${scope.openOnly ? Prisma.sql`AND work.state='OPEN'` : Prisma.empty}` : Prisma.empty}`;
}
export const workChangeInput=z.object({id:z.string().min(1),revision:z.number().int().nonnegative(),action:z.enum(['ACCEPT','PROPOSE','DECLINE','RESCHEDULE','COMPLETE','CANCEL','REOPEN']),reason:z.string().trim().max(1000).default(''),assigneeId:z.string().min(1).optional(),dueAt:z.coerce.date().optional()}).superRefine((v,c)=>{if(v.action!=='ACCEPT'&&!v.reason)c.addIssue({code:'custom',message:'请填写变更或处理原因'});if(v.action==='PROPOSE'&&!v.assigneeId)c.addIssue({code:'custom',message:'请选择接收人'});if(v.action==='RESCHEDULE'&&!v.dueAt)c.addIssue({code:'custom',message:'请填写新日期'});});
export async function changeWorkTx(db:Prisma.TransactionClient,userId:string,input:z.input<typeof workChangeInput>,opts?:{allowCompanionComplete?:boolean}){
 const d=workChangeInput.parse(input);await currentActor(db,userId,'schedule.write');
 if(!await responsibilityReady(db))throw new ActionError('事项责任功能尚未启用');
 const row=(await readWorkRows(db)).find(r=>r.id===d.id);if(!row)throw new ActionError('事项不存在');
 return applyWorkChange(db,userId,row,d,opts);
}

export const acceptMatterWorkInput = z.object({
  matterId: z.string().min(1),
  items: z.array(z.object({ id: z.string().min(1), revision: z.number().int().nonnegative() })).min(1)
});

// 客户端只提供核对过的版本。事务内重查整案，清单有增减或变更时整批退回。
export async function acceptMatterWorkTx(db: Prisma.TransactionClient, userId: string, input: z.input<typeof acceptMatterWorkInput>) {
  const { matterId, items } = acceptMatterWorkInput.parse(input);
  await currentActor(db, userId, "schedule.write");
  if (!await db.matter.count({ where: { id: matterId, deletedAt: null, status: { not: "ARCHIVED" }, ...matterAssociationFilter(userId) } })) {
    throw new ActionError("无权承接本案事项");
  }
  const rows = (await readWorkRows(db, { matters: [matterId], intakes: [], openOnly: true }))
    .filter(row => row.matterId === matterId && inWorkFilter(row, userId, "待我承接"))
    .sort((a, b) => a.id.localeCompare(b.id));
  const expected = new Map(items.map(item => [item.id, item.revision]));
  if (expected.size !== items.length || rows.length !== items.length || rows.some(row => expected.get(row.id) !== row.revision)) {
    throw new ActionError("待承接清单已变化，请刷新后重新核对");
  }
  for (const row of rows) {
    await applyWorkChange(db, userId, row, { id: row.id, revision: row.revision, action: "ACCEPT", reason: "" });
  }
  return rows.map(({ kind, targetId }) => ({ kind, targetId }));
}

async function applyWorkChange(db: Prisma.TransactionClient, userId: string, row: WorkRow,
  d: z.output<typeof workChangeInput>, opts?: { allowCompanionComplete?: boolean }) {
 const table=row.kind==='Urgent'?'IntakeUrgentItem':'WorkResponsibility';
 const [locked]=await db.$queryRaw<{revision:number}[]>(Prisma.sql`SELECT revision FROM ${Prisma.raw(`"${table}"`)} WHERE id=${row.id} FOR UPDATE`);
 if(locked?.revision!==row.revision||row.revision!==d.revision)throw new ActionError('事项已变化，请刷新');
 // 归档案件：正常变更通道关闭，但保留 CANCEL 兜底——否则混合迁移状态下遗留的
 // OPEN 事项既不能办结也不能作废，提醒永不停（2026-09-19 审计）。
 if(row.matterId&&await db.matter.count({where:{id:row.matterId,status:'ARCHIVED'}})&&d.action!=='CANCEL')throw new ActionError('归档案件的办案事项不可变更，仅可作废');
 // 发起后经办范围可能变化，承接和退回也必须按当前权限复核。
 {
  if(row.matterId){if(!await db.matter.count({where:{id:row.matterId,deletedAt:null,...matterAssociationFilter(userId)}}))throw new ActionError('无权处理此案件事项');}
  else {const intake=row.intakeId?await db.intake.findUnique({where:{id:row.intakeId},select:{createdById:true,ownerUserId:true,coUserIds:true}}):null;if(!intake||![intake.createdById,intake.ownerUserId,...intake.coUserIds].includes(userId))throw new ActionError('无权处理此收案事项');}
 }
 if(d.action==='REOPEN'){if(row.state==='OPEN')throw new ActionError('事项仍在办理');}
 else if(row.state!=='OPEN')throw new ActionError('事项已结束，请先重开');
 if(d.action==='ACCEPT'&&userId!==(row.proposedAssigneeId??row.assigneeId))throw new ActionError('只有指定责任人可以承接');
 if(d.action==='DECLINE'&&userId!==row.proposedAssigneeId)throw new ActionError('只有待接收人可以退回交接');
 if(d.action==='PROPOSE'){
  await assertLiveAssignees(db,[d.assigneeId!]);
  const next = await db.user.findUniqueOrThrow({where:{id:d.assigneeId!},select:{role:true}});
  const role = await resolveRoleUser(d.assigneeId!,next.role,db);
  if(!hasCustomPermission(role,"schedule.read") || !hasCustomPermission(role,"schedule.write"))
    throw new ActionError("接收人没有查看和办理日程的权限，请重新指定");
  if(d.assigneeId===row.assigneeId)throw new ActionError('接收人与原责任人相同');
  if(row.matterId&&!await db.matter.count({where:{id:row.matterId,...matterAssociationFilter(d.assigneeId!)}}))throw new ActionError('请先将接收人加入本案团队');
  if(!row.matterId){const intake=await db.intake.findUniqueOrThrow({where:{id:row.intakeId!}});if(![intake.createdById,intake.ownerUserId,...intake.coUserIds].includes(d.assigneeId!))throw new ActionError('接收人须为本收案经办');}
 }
 if(row.kind==="Task" && d.action==="REOPEN" && row.matterId){
  const task=await db.task.findUniqueOrThrow({where:{id:row.targetId},select:{description:true}});
  const marker=parseCompanionMarker(task.description);
  if(marker){
   await lockCompanionSource(db,marker.sourceType,marker.sourceId);
   const others=await db.task.findMany({where:{matterId:row.matterId,completed:false},select:{description:true}});
   if(others.some(other=>{
    const key=parseCompanionMarker(other.description);
    return key?.previousRound===marker.previousRound && key?.code===marker.code && key.sourceType===marker.sourceType && key.sourceId===marker.sourceId;
   }))throw new ActionError("该节点已有同类手续正在办理，不能重复重开");
  }
 }
 if(row.kind==='Task'&&d.action==='COMPLETE'&&!opts?.allowCompanionComplete){
  const taskRow=await db.task.findUnique({where:{id:row.targetId},select:{description:true}});
  if(parseCompanionMarker(taskRow?.description)){
   throw new ActionError('该待办为节点行政配套事项，须由对应责任岗位（用章回填 / 财务核付款 / 经办核回执）核验凭证后关闭');
  }
 }
 if(row.kind==="Deadline" && (d.action==="COMPLETE"||d.action==="RESCHEDULE")){
   const current=await db.deadline.findUniqueOrThrow({where:{id:row.targetId},include:{origin:{select:{meta:true}}}});
   assertDeadlineAction(current,d.action==="COMPLETE"?"complete":"adjust");
 }
 const nextOwner=d.action==='ACCEPT'?(row.proposedAssigneeId??row.assigneeId):row.assigneeId;
 if(d.action==='ACCEPT'||d.action==='REOPEN')await assertLiveAssignees(db,[nextOwner]);
 const nextState=d.action==='COMPLETE'?'DONE':d.action==='CANCEL'?'CANCELLED':d.action==='REOPEN'?'OPEN':row.state;
 const proposed=d.action==='PROPOSE'?d.assigneeId!:['ACCEPT','DECLINE','CANCEL','COMPLETE'].includes(d.action)?null:row.proposedAssigneeId;
 const accepted=d.action==='ACCEPT'?new Date():['RESCHEDULE','REOPEN'].includes(d.action)?null:row.acceptedAt;
 await db.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET "assigneeId"=${nextOwner},"proposedAssigneeId"=${proposed},"acceptedAt"=${accepted},state=${nextState}::"WorkItemState",reason=${d.reason||row.reason},"closedAt"=${nextState==='OPEN'?null:new Date()},revision=revision+1 WHERE id=${row.id}`);
 if(row.kind==='Task')await db.task.update({where:{id:row.targetId},data:{assigneeId:nextOwner,completed:nextState!=='OPEN',completedAt:nextState==='OPEN'?null:new Date(),...(d.action==='RESCHEDULE'?{dueAt:d.dueAt}: {})}});
 if(row.kind==='Deadline'){
  let nextCalc: Prisma.InputJsonValue | undefined = undefined;
  if(d.action==='RESCHEDULE'&&d.dueAt){
   const cur=await db.deadline.findUnique({where:{id:row.targetId},select:{dueAt:true,calc:true}});
   if(cur?.calc&&typeof cur.calc==='object'&&!Array.isArray(cur.calc)){
    const c=cur.calc as Record<string,unknown>;
    nextCalc={...c,corrections:[...(Array.isArray(c.corrections)?c.corrections:[]),{at:new Date().toISOString(),by:userId,from:shDayKey(cur.dueAt),to:shDayKey(d.dueAt),reason:d.reason}],recheck:null} as Prisma.InputJsonValue;
   }
  }
  await db.deadline.update({where:{id:row.targetId},data:{completed:nextState!=='OPEN',completedAt:nextState==='OPEN'?null:new Date(),...(d.action==='RESCHEDULE'?{dueAt:d.dueAt,confirmStatus:'ADJUSTED',adjustedAt:new Date(),adjustedById:userId,...(nextCalc?{calc:nextCalc}:{})}: {})}});
 }
 if(row.kind==="Deadline"&&d.action==="CANCEL"&&row.matterId)await flagCompanions(db,userId,row.matterId,"DEADLINE",row.targetId,"来源期限已取消");
 if(row.kind==='Deadline'&&d.action==='RESCHEDULE' &&row.dueAt&&row.matterId&&d.dueAt)
  await syncCompanionDates(db,userId,row.matterId,"DEADLINE",row.targetId,row.dueAt,d.dueAt);
 if(row.kind==='Hearing'&&d.action==='RESCHEDULE'){const h=await db.hearing.findUniqueOrThrow({where:{id:row.targetId}});await db.hearing.update({where:{id:row.targetId},data:{startsAt:d.dueAt,endsAt:h.endsAt?new Date(d.dueAt!.getTime()+h.endsAt.getTime()-h.startsAt.getTime()):null}});}
 if(row.kind==='Urgent'&&d.action==='RESCHEDULE')await db.$executeRaw`UPDATE "IntakeUrgentItem" SET "dueAt"=${d.dueAt!} WHERE id=${row.id}`;
 if(row.kind==='Deadline'||row.kind==='Hearing'){
  const retireStatus=['CANCEL','COMPLETE'].includes(d.action)?'CANCELLED':'SUPERSEDED';
  await retireScheduleReminders(db,row.kind,row.targetId,new Date(),retireStatus);
  if(row.kind==='Deadline'&&retireStatus==='CANCELLED'){
   await db.notification.updateMany({where:{refType:'DeadlineDraft',refId:row.targetId,read:false},data:{read:true,readAt:new Date()}});
  }
 }
 const refType = row.kind==="Urgent" ? "IntakeUrgentItem" : "WorkResponsibility";
 const link = {href:"/schedule#work-"+row.id,refType,refId:row.id};
 // 仅在移交生效、改期或关闭时停掉旧到期提醒。提出交接或退回不改变原责任。
 if(row.kind==="Urgent" || row.kind==="Task"){
  const reminders = {refType,refId:row.id,read:false,id:{startsWith:"workreminder_"}};
  if(nextOwner!==row.assigneeId || nextState!=="OPEN" ||
     (d.action==="RESCHEDULE" && d.dueAt?.getTime()!==row.dueAt?.getTime())){
   await db.notification.updateMany({where:reminders,data:{
    read:true,readAt:new Date(),title:"事项到期提醒已失效",content:"责任人、时间或办理状态已变化，请以当前记录为准"
   }});
  } else if(d.action==="ACCEPT"){
   // 本人确认后仍应收到原到期提醒，只去掉「待承接」。
   await db.$executeRaw`UPDATE "Notification" SET title=replace(title, ' · 待承接', '')
     WHERE "refType"=${refType} AND "refId"=${row.id} AND NOT read
       AND starts_with(id,'workreminder_') AND title LIKE '% · 待承接'`;
  }
 }
 if(row.kind==="Urgent" && !["PROPOSE","DECLINE"].includes(d.action))
  await db.notification.updateMany({where:{refType,refId:row.id,title:"收案紧急事项",read:false},data:{read:true,readAt:new Date(),content:"事项已调整，请以当前记录为准"}});
 if(row.kind!=="Urgent" && (d.action==="ACCEPT" || nextState!=="OPEN")){
  await db.notification.updateMany({
   where:{refType,refId:row.id,title:"新事项待承接",read:false},
   data:{read:true,readAt:new Date(),title:"事项责任已更新",content:"请以当前责任记录为准"}
  });
 }
 if(row.proposedAssigneeId && proposed!==row.proposedAssigneeId) {
  await db.notification.updateMany({
   where:{userId:row.proposedAssigneeId,refType,refId:row.id,title:"事项待承接",read:false},
   data:{read:true,readAt:new Date(),title:"事项交接已有结果",content:"请以当前责任记录为准"}
  });
 }
 if(["CANCEL","COMPLETE","RESCHEDULE"].includes(d.action)&&row.assigneeId!==userId)
  await db.notification.create({data:{userId:row.assigneeId,type:"SYSTEM",priority:"HIGH",title:"负责事项已调整",content:row.title+"；"+d.reason,...link}});
 if(d.action==="PROPOSE")
  await db.notification.create({data:{userId:d.assigneeId!,type:"SYSTEM",priority:"HIGH",title:"事项待承接",content:row.title,...link}});
 if(row.proposedAssigneeId && (d.action==="ACCEPT" || d.action==="DECLINE")){
  const declined = d.action==="DECLINE";
  await db.notification.create({data:{
   userId:row.assigneeId,type:"SYSTEM",priority:declined?"HIGH":"NORMAL",...link,
   title:declined?"事项交接已退回，仍由你负责":"事项交接已确认",
   content:[row.title,row.proposedName,declined?d.reason:null].filter(Boolean).join(" · ")
  }});
 }
 await auditTx(db,{userId,action:`WORK_ITEM_${d.action}`,targetType:row.kind,targetId:row.targetId,detail:{reason:d.reason,previousRevision:row.revision,previousAssigneeId:row.assigneeId,assigneeId:nextOwner,proposedAssigneeId:proposed,previousDate:row.dueAt?.toISOString(),newDate:d.dueAt?.toISOString()}});
 return row;
}
/** 供旧入口、日历及通知统一排除已经取消/完成的开庭。 */
export async function closedHearingIds(db:Prisma.TransactionClient){if(!await responsibilityReady(db))return [] as string[];const rows=await db.$queryRaw<{id:string}[]>`SELECT "hearingId" AS id FROM "WorkResponsibility" WHERE "hearingId" IS NOT NULL AND state<>'OPEN'`;return rows.map(r=>r.id);}
