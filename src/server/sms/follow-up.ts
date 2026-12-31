import {prisma} from "@/lib/prisma";
import {shDayKey} from "@/lib/ui/sh-time";
import {enabledUserWhere} from "@/lib/permissions";

/** 仅发通用入口提示。每日每人一次，不把案情、短信或任何附件链接放进通知。 */
export async function scanPendingNotices(now:Date){
  const rows=await prisma.smsMessage.groupBy({by:["receivedById"],where:{processed:false,receivedBy:enabledUserWhere,
    receivedAt:{lte:new Date(+now-24*60*60*1000)}},_count:true});
  if(!rows.length)return 0;
  const res=await prisma.notification.createMany({skipDuplicates:true,data:rows.map(r=>({
    id:"sms_pending_"+shDayKey(now)+"_"+r.receivedById,userId:r.receivedById,type:"SYSTEM" as const,
    priority:"HIGH" as const,title:"有法院来件超过一天未处理",content:"请进入法院短信核对归属、附件和待办去向。",href:"/inbox"
  }))});
  return res.count;
}
