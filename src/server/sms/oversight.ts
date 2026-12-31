import {prisma} from "@/lib/prisma";
import {matterAssociationFilter,scheduleMatterFilter} from "@/lib/permissions";
import {hasCustomPermission,type RoleUser} from "@/lib/roles/catalog";
import {reviewReason} from "@/lib/service-events/review";
import {shDayKey,shTime} from "@/lib/ui/sh-time";
import {matterHref} from "@/lib/matters/route";
import {noticeTime} from "@/lib/sms/event-time";

type Flag={reason:string;title:string;owner:string;href:string;delivery:string;history:boolean};
const statusText={SENT:"已发送",PENDING:"待投递",FAILED:"投递失败",SKIPPED:"跳过",CANCELLED:"已取消",SUPERSEDED:"已失效"};

/** 仅限当前经办且可读日程的案件；不从时间默认值倒推历史错误。 */
export async function noticeOversight(user:RoleUser&{id:string}){
  const flags:Flag[]=[];
  if(!hasCustomPermission(user,"schedule.read")||!hasCustomPermission(user,"matters.write"))return flags;
  const matter={AND:[matterAssociationFilter(user.id),scheduleMatterFilter(user)]};
  const sources=await prisma.smsSuggestion.findMany({
    where:{status:"ACCEPTED",targetType:{in:["Hearing","Deadline"]},sms:{receivedById:user.id,matchedMatter:matter}},
    select:{smsId:true,targetId:true,targetType:true,payload:true,sms:{select:{matchedMatterId:true}}}
  });
  const ids=[...new Set(sources.flatMap(r=>r.targetId?[r.targetId]:[]))];
  const select={procedure:{select:{matter:{select:{id:true,internalCode:true}}}},
    responsibility:{select:{state:true,assignee:{select:{name:true,active:true}}}}};
  const byTarget=new Map<string,typeof sources>();
  for(const record of sources)if(record.targetId){
    const list=byTarget.get(record.targetId)??[];list.push(record);byTarget.set(record.targetId,list);
  }
  const [ds,hs]=await Promise.all([
    prisma.deadline.findMany({where:{procedure:{matter},OR:[{id:{in:ids}},{originId:{not:null}},{basis:{startsWith:"法院短信"}},{basis:{startsWith:"法院来件"}}]},
      select:{...select,id:true,title:true,originId:true,origin:{select:{meta:true}},confirmStatus:true,calc:true,dueAt:true,completed:true}}),
    prisma.hearing.findMany({where:{id:{in:ids},procedure:{matter}},select:{...select,id:true,title:true,startsAt:true}})
  ]);
  const all=[...ds,...hs];
  if(!all.length)return flags;
  const reminders=await prisma.reminderDelivery.findMany({where:{objectId:{in:all.map(x=>x.id)},objectType:{in:["HEARING","DEADLINE"]},userId:user.id},
    orderBy:{registeredAt:"desc"},distinct:["objectId"],select:{objectId:true,dayKey:true,status:true,attempts:true}});
  const logs=new Map(reminders.map(r=>[r.objectId,r]));
  for(const row of all){
    const m=row.procedure.matter;
    const refs=byTarget.get(row.id)?.filter(r=>r.sms.matchedMatterId===m.id)??[];
    const open=row.responsibility?.state==="OPEN";
    const problems=new Set<string>();
    const add=(s:string)=>problems.add(s);
    if("dueAt" in row){
      const issue=reviewReason(row);
      if(issue)add(issue);
      if(!row.completed && row.confirmStatus==="PENDING")add("期限待核");
    }
    if(open&&!row.responsibility?.assignee.active)add("责任人已停用");
    if(refs.filter(r=>!(r.payload as {review?:unknown}|null)?.review).length>1)add("多条建议指向同一事项，请核对是否同一义务");
    for(const ref of refs){
      const data=(ref.payload??{}) as Record<string,unknown>;
      if(data.review)continue;
      const hearing="startsAt" in row;
      if(hearing&&!data.timeText)add("原建议未载明开庭时刻");
      else try{
        const original=noticeTime(hearing?"HEARING":"DEADLINE",data);
        const actual=hearing?row.startsAt:row.dueAt;
        if(original.day!==shDayKey(actual)||(original.time&&shTime(original.at)!==shTime(actual)))add("原建议与目前日程不符，核对是否已改期");
      }catch{add("原建议时间需核对");}
    }
    const log=logs.get(row.id);
    if(log?.status==="FAILED" || (log?.status==="PENDING" && log.attempts>0))add("本人提醒待重试");
    if(!problems.size&&!open)continue;
    flags.push({reason:[...problems].join("、")||"办理中",title:row.title,
      owner:row.responsibility?.assignee.name??"待指定",href:matterHref(m),
      delivery:log?`${log.dayKey} ${statusText[log.status]}（尝试 ${log.attempts} 次）`:"暂无本人投递记录",history:!open});
  }
  return flags.sort((a,b)=>Number(a.reason==="办理中")-Number(b.reason==="办理中"));
}
