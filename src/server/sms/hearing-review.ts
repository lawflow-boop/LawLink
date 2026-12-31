import type {Prisma} from "@prisma/client";
import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import { changeWorkTx } from "@/server/reminders/responsibility";
import { recordTimelineEvent } from "@/server/timeline/record";
import { formatDateTime } from "@/lib/utils";
import { noticeTime } from "@/lib/sms/event-time";

export const reviewInstruction=z.object({
  mode:z.enum(["NEW","MOVE","CANCEL","ROOM","REUSE"]),
  hearingId:z.string().cuid().optional(),revision:z.number().int().optional(),
  expectedAt:z.string().optional(),room:z.string().trim().max(200).optional(),
  title:z.string().trim().min(1).max(200),dateText:z.string().max(10),timeText:z.string().max(5).optional(),
  reason:z.string().trim().max(500).optional()
});
export type ReviewInstruction=z.infer<typeof reviewInstruction>;

export async function updateExistingHearing(tx:Prisma.TransactionClient,input:{
  review:ReviewInstruction; userId:string; matterId:string; procedureId:string;smsId:string;
}){
  const {review:r,userId,matterId,procedureId}=input;
  if(!r.hearingId||!r.reason) throw new ActionError("请选择原场次并注明变更或关联依据");
  const target=await tx.hearing.findFirst({
    where:{id:r.hearingId,procedureId,procedure:{matterId,engagement:"ENGAGED",status:{not:"CONCLUDED"}}},
    include:{responsibility:true}
  });
  const work=target?.responsibility;
  if(!target || !work || work.state!=="OPEN" || work.revision!==r.revision || r.expectedAt!==target.updatedAt.toISOString())
    throw new ActionError("原场次已变化或不在本程序，请刷新后重新核对");
  if(r.mode==="REUSE")return {matterId,hearingId:target.id,reused:true};
  const next=r.mode==="MOVE"?noticeTime("HEARING",r).at:target.startsAt;
  if(r.mode==="ROOM" && !r.room)throw new ActionError("请填写新的开庭地点");
  if(r.mode==="MOVE" && +next===+target.startsAt)throw new ActionError("时间未变，请核对是否仅变更地点");
  if(r.mode==="ROOM" && r.room===target.room)throw new ActionError("地点未变化");
  const cancelled=r.mode==="CANCEL";
  await changeWorkTx(tx,userId,{id:work.id,revision:work.revision,action:cancelled?"CANCEL":"RESCHEDULE",
    dueAt:cancelled?undefined:next,reason:r.reason});
  if(!cancelled && r.room)await tx.hearing.update({where:{id:target.id},data:{room:r.room}});
  const label=cancelled?"取消开庭":r.mode==="ROOM"?"变更开庭地点":"开庭改期";
  await recordTimelineEvent(tx,{matterId,eventType:"PROCEDURE_UPDATED",title:label+" · "+target.title,
    content:`原安排 ${formatDateTime(target.startsAt)} ${target.room??""}。${cancelled?"已取消":`现安排 ${formatDateTime(next)} ${r.room||target.room||""}`}。依据：${r.reason}`,
    occurredAt:new Date(),refType:"SmsMessage",refId:input.smsId});
  return {matterId,hearingId:target.id,reused:cancelled};
}
