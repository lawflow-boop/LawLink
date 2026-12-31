'use server';
import {clientTypeToPartyType, intakeClientParty, partyTypeToClientType} from "@/lib/clients/intake-party";
import {z} from 'zod';
import {hasCustomPermission} from '@/lib/roles/catalog';
import {decryptIdNumber} from '@/lib/clients/id-number-crypto';
import {readWorkRows} from '@/server/reminders/responsibility';
import {Prisma} from '@prisma/client';
import {revalidatePath} from 'next/cache';
import {requireSession} from '@/lib/auth/session';
import {approvalTransaction} from '@/lib/approvals/service';
import {clientVisibilityFilter} from '@/lib/permissions';
import {normalizeIdNumber,duplicateWhereInput,suggestIdType} from '@/lib/clients/identity';
import {sealIdNumber} from '@/lib/clients/id-number-crypto';
import {assertAgencyAllowedForProcedure,normalizeJurisdictionForAgency} from '@/lib/china-regions';
import {assertCauseAllowedForSelection} from '@/server/causes/validation';
import {auditTx} from '@/server/audit';
import {intakeCreateSchema,intakeScopeFields,type IntakeCreateInput} from './schemas';
import {intakeWorkflowReady,assertIntakeEditor,assertLiveAssignees,intakeFields,withdrawIntakeTx,intakeState} from './workflow';
import { ActionError } from "@/lib/action-error";
export async function getIntakeEditForm(id:string){
 const session=await requireSession('matters.write');
 return approvalTransaction(async db=>{
  if(!await intakeWorkflowReady(db))throw new ActionError('补正表单尚未启用');
  await assertIntakeEditor(db,session.user.id,id);
  const {intake:i}=await intakeState(db,id);
  const [revision]=await db.$queryRaw<{revision:number}[]>`SELECT "workflowRevision" AS revision FROM "Intake" WHERE id=${id}`;
  const plain=JSON.parse(JSON.stringify(i)) as Record<string,unknown>;
  const values=Object.fromEntries(intakeFields.map(k=>[k,plain[k]??undefined]));
  const canFinance=hasCustomPermission(session.user,'finance.read')&&hasCustomPermission(session.user,'finance.write');
  if(!canFinance)for(const k of ['feeType','feeAmount','contingencyTerms','feeSchedule','feeNote'])values[k]=undefined;
  const rows = i.parties.map(p => Object.fromEntries(Object.entries(p).map(([k,v]) => [k, v ?? undefined])));
  const savedIndex = i.parties.findIndex(p => p.role === "CLIENT_PARTY");
  const saved = rows[savedIndex];
  const type = i.client?.type ?? i.clientType ?? "INDIVIDUAL";
  const base = !saved && i.client && !i.client.deletedAt && hasCustomPermission(session.user, "clients.read") &&
    await db.client.count({ where: { id: i.client.id, AND: [clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized)] } })
    ? intakeClientParty(i.client, decryptIdNumber(i.client.idNumber)) : null;
  // 早期收案可能只关联了客户。委托方始终排在第一位，避免补正覆盖第一名对方当事人。
  const client = saved ?? { role: "CLIENT_PARTY", ordinal: 1, name: i.client?.name ?? "", partyType: clientTypeToPartyType(type),
    ...base, phone: i.contactPhone ?? base?.phone, contactName: i.contactName ?? "" };
  if (saved && i.client && partyTypeToClientType(i.parties[savedIndex].partyType) !== type) client.partyType = clientTypeToPartyType(type);
  const parties = [client, ...rows.filter(p => p !== saved)];
  return {revision:revision.revision,values:({...values,claimAmount:i.claimAmount?.toNumber(),feeAmount:canFinance?i.feeAmount?.toNumber():undefined,clientName:client.name,clientType:type,parties}) as Partial<IntakeCreateInput>};
 });
}
export async function saveIntakeRevision(id:string,revision:number,input:IntakeCreateInput){
 const session=await requireSession('matters.write'),data=intakeCreateSchema.parse(input);z.number().int().nonnegative().parse(revision);
 assertAgencyAllowedForProcedure(data.firstAgency,data.firstProcedureType);
 await assertCauseAllowedForSelection({causeId:data.causeId,category:data.category,procedureType:data.firstProcedureType});
 await approvalTransaction(async db=>{
  if(!await intakeWorkflowReady(db))throw new ActionError('补正表单尚未启用');
  await assertIntakeEditor(db,session.user.id,id);
  const [version]=await db.$queryRaw<{revision:number}[]>`SELECT "workflowRevision" AS revision FROM "Intake" WHERE id=${id}`;
  if(version.revision!==revision)throw new ActionError('收案已被修改，请刷新后重试');
  await assertLiveAssignees(db,[data.ownerUserId||session.user.id,...data.coUserIds]);
  const current=await db.intake.findUniqueOrThrow({where:{id}});
  // 补正表单不得更换主办：换主办走「收案交接」（含接收人确认与留痕），
  // 且未显式传 ownerUserId 时保持现主办——此前默认回填提交人会让协办静默接管（2026-09-19 审计）。
  const nextOwnerUserId=data.ownerUserId||current.ownerUserId;
  if(nextOwnerUserId!==current.ownerUserId)throw new ActionError('更换收案主办请使用「收案交接」流程办理');
  const team=[current.createdById,nextOwnerUserId,...data.coUserIds];
  if((await readWorkRows(db)).some(w=>w.intakeId===id&&w.state==='OPEN'&&(!team.includes(w.assigneeId)||(w.proposedAssigneeId&&!team.includes(w.proposedAssigneeId)))))throw new ActionError('移除经办前请完成其紧急事项交接');
  if(!hasCustomPermission(session.user,'finance.write')||!hasCustomPermission(session.user,'finance.read'))Object.assign(data,{feeType:current.feeType??undefined,feeAmount:current.feeAmount?.toNumber(),contingencyTerms:current.contingencyTerms??undefined,feeSchedule:current.feeSchedule??undefined,feeNote:current.feeNote??undefined});
  let clientId=data.clientId||null;
  if (clientId) {
    const c = await db.client.findFirst({
      where: { id: clientId, deletedAt: null, AND: [clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized)] },
      select: { type: true, name: true, idType: true, idNumber: true }
    });
    if (!c) throw new ActionError("客户不存在或无权关联");
    const number = normalizeIdNumber(decryptIdNumber(c.idNumber));
    if (c.type !== data.clientType || (data.clientName?.trim() && data.clientName.trim() !== c.name.trim()) ||
        (number && (number !== normalizeIdNumber(data.clientIdNumber) || (c.idType && c.idType !== data.clientIdType)))) {
      throw new ActionError("委托方身份与所选客户不一致，请重新选择客户并核对证件信息");
    }
    data.clientName = c.name;
  } else {
   if(!data.clientName?.trim())throw new ActionError('请填写委托方');
   const number=normalizeIdNumber(data.clientIdNumber),idType=data.clientIdType||suggestIdType(data.clientType??'INDIVIDUAL');
   if(number&&idType&&await db.client.count({where:duplicateWhereInput({idType,idNumber:number})}))throw new ActionError('客户身份已存在，请选择已有客户');
   const cleanClientFormer=data.clientType!=='INDIVIDUAL'?[...new Set((data.clientFormerNames??[]).map(s=>s.trim()).filter(s=>s.length>0&&s!==(data.clientName??'').trim()))]:[];
   const c=await db.client.create({data:{name:data.clientName,type:data.clientType??'INDIVIDUAL',formerNames:cleanClientFormer,idType, ...(number?sealIdNumber(number):{}),address:data.clientAddress||null,legalRep:data.clientLegalRep||null,phone:data.contactPhone||null}});clientId=c.id;
  }
  const update=Object.fromEntries(intakeFields.map(k=>[k,k==='title'?(data.title?.trim()||data.clientName||'待完善收案'):k==='clientId'?clientId:k==='ownerUserId'?nextOwnerUserId:k==='jurisdiction'?normalizeJurisdictionForAgency(data.firstAgency,data.jurisdiction):data[k]??null]));
  Object.assign(update, intakeScopeFields(data, current));
  update.causeId=data.causeId||null;
  update.receivedAt=data.receivedAt??current.receivedAt;
  update.coUserIds=[...new Set(data.coUserIds)];update.counterclaim=data.counterclaim;
  await db.intake.update({where:{id},data:update as Prisma.IntakeUncheckedUpdateInput});
  const clientPartyName = data.clientName.trim();
  const clientParty={role:'CLIENT_PARTY' as const,standing:data.ourStanding,ordinal:1,name:clientPartyName,partyType:clientTypeToPartyType(data.clientType ?? 'INDIVIDUAL'),idType:data.clientIdType||undefined,idNumber:data.clientType==='INDIVIDUAL'?data.clientIdNumber:undefined,enterpriseSocialCode:data.clientType!=='INDIVIDUAL'?data.clientIdNumber:undefined,formerNames:data.clientType&&data.clientType!=='INDIVIDUAL'?[...new Set((data.clientFormerNames??[]).map(s=>s.trim()).filter(s=>s.length>0&&s!==clientPartyName))]:[],phone:data.contactPhone,address:data.clientAddress,legalRep:data.clientLegalRep,contactName:data.contactName};
  await db.party.deleteMany({where:{intakeId:id}});
  const normCode=<T extends string|null|undefined>(v:T):T=>typeof v==='string'&&v?v.trim().toUpperCase() as T:v;
  for(const p of [clientParty,...data.parties.filter(p=>p.role!=='CLIENT_PARTY')]){
   const cleanFormer=p.partyType==='NATURAL_PERSON'?[]:[...new Set((p.formerNames??[]).map(s=>s.trim()).filter(s=>s.length>0&&s!==p.name.trim()))];
   await db.party.create({data:{...p,formerNames:cleanFormer,idNumber:normCode(p.idNumber),enterpriseSocialCode:normCode(p.enterpriseSocialCode),idType:p.partyType==='NATURAL_PERSON'?p.idType||'ID_CARD':null,intakeId:id} as Prisma.PartyUncheckedCreateInput});
  }
  await db.$executeRaw`UPDATE "Intake" SET "workflowRevision"="workflowRevision"+1 WHERE id=${id}`;
  await auditTx(db,{userId:session.user.id,action:'INTAKE_REVISION_SAVE',targetType:'Intake',targetId:id,detail:{previousRevision:revision}});
 });
 revalidatePath(`/intakes/${id}`);revalidatePath('/approvals');revalidatePath('/matters');return {ok:true,id,workflowEnabled:true};
}
export async function withdrawIntake(id:string,reason:string){const session=await requireSession('matters.write');await approvalTransaction(async db=>{if(!await intakeWorkflowReady(db))throw new ActionError('撤回补正功能尚未启用');return withdrawIntakeTx(db,session.user.id,id,z.string().trim().min(1).max(1000).parse(reason));});revalidatePath(`/intakes/${id}`);revalidatePath('/approvals');return {ok:true};}
