import { prisma } from "@/lib/prisma";
import { matterAssociationFilter, scheduleMatterFilter } from "@/lib/permissions";
import { hasCustomPermission, type RoleUser } from "@/lib/roles/catalog";
import { serviceEventMetaSchema } from "@/lib/service-events/vocab";
import { shDayKey,shTime } from "@/lib/ui/sh-time";
import type { Prisma } from "@prisma/client";

const fields = {
  id:true, title:true, dueAt:true, completed:true, confirmStatus:true, calc:true,
  responsibility:{select:{state:true,assignee:{select:{name:true,active:true}}}}
} satisfies Prisma.DeadlineSelect;

function summary(d: Prisma.DeadlineGetPayload<{ select: typeof fields }>) {
  const owner = d.responsibility?.assignee;
  const recheck = d.calc && typeof d.calc === "object" && "recheck" in d.calc && d.calc.recheck;
  const status = d.responsibility?.state === "CANCELLED" ? "已取消" : d.completed ? "已办结" :
    recheck ? "待复核" : d.confirmStatus === "PENDING" ? "待确认" : d.confirmStatus === "ADJUSTED" ? "已调整" : "已确认";
  const timed=(d.calc as {explicitTime?:string}|null)?.explicitTime;
  return { title:d.title, due:shDayKey(d.dueAt)+(timed?" "+shTime(d.dueAt):""), status,
    owner:owner ? owner.name + (owner.active ? "" : "（已停用）") : "责任人待核对" };
}
export type SourceProgress = { registered:number; review:boolean; deadlines:ReturnType<typeof summary>[] };

// 来件分诊或快递管理本身不授予案件日程读取权。批量查询，只投影来源对应的进度。
export async function sourceProgress(user: RoleUser & {id:string}, type:"SMS"|"EXPRESS",
  sources: {id:string; matterId:string|null; generatedDeadlineId?:string|null}[]) {
  const result = new Map<string,SourceProgress>();
  if (!hasCustomPermission(user,"schedule.read") || !sources.length) return result;
  const matterIds = [...new Set(sources.flatMap(s=>s.matterId ? [s.matterId] : []))];
  if (!matterIds.length) return result;
  const matters = await prisma.matter.findMany({
    where:{ id:{in:matterIds}, AND:[scheduleMatterFilter(user),matterAssociationFilter(user.id)] },
    select:{id:true}
  });
  const allowed = new Set(matters.map(m=>m.id));
  const direct = new Map<string,string>();
  const byId = new Map(sources.map(s=>[s.id,s]));
  for (const s of sources) {
    if (!s.matterId || !allowed.has(s.matterId)) continue;
    result.set(s.id,{registered:0,review:false,deadlines:[]});
    if (s.generatedDeadlineId) direct.set(s.generatedDeadlineId,s.id);
  }
  if (!result.size) return result;
  // generatedDeadlineId 只保留首条，后续已采纳建议通过关联目标逐条纳入。
  if (type === "SMS") {
    const accepted = await prisma.smsSuggestion.findMany({
      where: { smsId: { in: [...result.keys()] }, status: "ACCEPTED", targetType: "Deadline", targetId: { not: null } },
      select: { smsId: true, targetId: true }
    });
    for (const { smsId, targetId } of accepted) {
      if (targetId) direct.set(targetId, smsId);
    }
  }
  const events = await prisma.serviceEvent.findMany({
    where:{procedure:{matterId:{in:[...allowed]}},sourceKey:{startsWith:type === "SMS" ? "sms:" : "express:"}},
    select:{meta:true,procedure:{select:{matterId:true}},deadlines:{select:fields,orderBy:{dueAt:"asc"}}}
  });
  const linked=events.flatMap(row=>{
    const meta=serviceEventMetaSchema.safeParse(row.meta);
    return meta.success&&meta.data.linkedEventId?[meta.data.linkedEventId]:[];
  });
  const origins=linked.length?await prisma.serviceEvent.findMany({
    where:{id:{in:linked},procedure:{matterId:{in:[...allowed]}}},
    select:{id:true,meta:true,procedure:{select:{matterId:true}},deadlines:{select:fields}}
  }):[];
  for (const e of events) {
    const parsed = serviceEventMetaSchema.safeParse(e.meta);
    if (!parsed.success || parsed.data.voided || parsed.data.source.type !== type) continue;
    const id = type === "SMS" ? parsed.data.source.smsId : parsed.data.source.expressId;
    if (!id || byId.get(id)?.matterId !== e.procedure.matterId) continue;
    const progress = result.get(id);
    if (!progress) continue;
    progress.registered++;
    const parent=origins.find(r=>r.id===parsed.data.linkedEventId&&r.procedure.matterId===e.procedure.matterId);
    const parentMeta=parent?serviceEventMetaSchema.safeParse(parent.meta):null;
    progress.review ||= parsed.data.verification.status === "NEEDS_CHECK"||
      (!!parsed.data.linkedEventId && (!parentMeta?.success||!!parentMeta.data.voided||parentMeta.data.verification.status==="NEEDS_CHECK"));
    for (const d of parent?.deadlines??e.deadlines) {
      progress.deadlines.push(summary(d));
      direct.delete(d.id);
    }
  }
  if (direct.size) {
    const deadlines = await prisma.deadline.findMany({
      where:{id:{in:[...direct.keys()]},procedure:{matterId:{in:[...allowed]}}},
      select:{...fields,procedure:{select:{matterId:true}}}
    });
    for (const d of deadlines) {
      const id = direct.get(d.id);
      if (id && byId.get(id)?.matterId === d.procedure.matterId) result.get(id)?.deadlines.push(summary(d));
    }
  }
  for (const entry of result.values()) entry.deadlines.sort((a, b) => a.due.localeCompare(b.due));
  return result;
}
