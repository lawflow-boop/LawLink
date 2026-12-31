import { prisma } from "@/lib/prisma";
import { financeRoleAssociatesAnyMatter, matterAssociationFilter, matterSummaryFilter, scheduleMatterFilter, teamMatterFilter } from "@/lib/permissions";
import { hasCustomPermission, type RoleUser } from "@/lib/roles/catalog";
import { shDayKey, isPastTaskDue, shTime } from "@/lib/ui/sh-time";
import { matterHref } from "@/lib/matters/route";
import { companionItemByCode, parseCompanionMarker } from "@/lib/service-events/companion-checklist";
import { resolveDirectorApprovers } from "@/lib/approvals/engine";
import { readWorkRows, type WorkRow } from "@/server/reminders/responsibility";

type Actor = RoleUser & { id: string };
const kinds = { Task:"任务", Deadline:"期限", Hearing:"开庭", Urgent:"收案紧急事项" };
export type DeskItem = {
  key: string; title: string; context: string; href: string; label: string;
  date: string; overdue: boolean; today: boolean; invitation: boolean;
};
export type DeskData = { mine: DeskItem[]; procedures: DeskItem[]; exceptions: DeskItem[]; oversight: string };

export function workTiming(kind: WorkRow["kind"], due: Date | null, now: Date) {
  if (!due) return { date: "", overdue: false, today: false };
  const day = shDayKey(due);
  const today = day === shDayKey(now);
  const time = shTime(due);
  const timed = kind === "Hearing" || time !== "00:00";
  // 开庭时间已过只提示核对处置情况，不认定漏庭。期限按上海日历日判断。
  const overdue = kind === "Deadline" || kind === "Hearing" ? day < shDayKey(now) : isPastTaskDue(due,+now);
  return { date: (today ? "今天" : day) + (timed ? " " + time : ""), overdue, today };
}

export function exceptionLabel(w: WorkRow, overdue: boolean, today: boolean, tomorrow: boolean) {
  if (w.state !== "OPEN") return "";
  if (!w.active) return "责任人失效";
  if (overdue) return w.kind === "Hearing" ? "庭后待核" : "逾期未办";
  if (w.proposedAssigneeId) return "交接未接";
  if (!w.acceptedAt && (today || tomorrow)) return "临期未接";
  return "";
}

const brief = { id:true, title:true, internalCode:true, firmCaseNo:true } as const;
const caption = (m: {title:string; internalCode:string; firmCaseNo:string|null}) => (m.firmCaseNo || m.internalCode) + " · " + m.title;

// 本模块只由服务端传入实时会话。绝不向工作台传递交接快照、事由、凭证或财务金额。
export async function loadOperations(user: Actor, now = new Date()): Promise<DeskData> {
  const id = user.id;
  const canRead = hasCustomPermission(user,"schedule.read");
  const canPay = financeRoleAssociatesAnyMatter(user) && hasCustomPermission(user,"finance.read");
  const summary = { ...matterSummaryFilter(id), status:{not:"ARCHIVED" as const} };
  const [director, teams, stamps] = await Promise.all([
    resolveDirectorApprovers(),
    prisma.team.findMany({ where: { active:true, members:{some:{userId:id,active:true}},
      ...(user.role==="PRINCIPAL_LAWYER" ? {} : {leaderId:id}) }, select:{id:true} }),
    prisma.sealRequest.findMany({ where:{stampedById:id, status:"STAMPED", stampedDocId:{not:null}, matter:summary},
      distinct:["matterId"], select:{matterId:true} })
  ]);
  const manager = user.managerAuthorized || (director.source === "DESIGNATED" && director.configuredUserId === id);
  const oversight = !canRead ? "" : manager ? "可见案件" : teams.length ? "本团队可见案件" : "";
  const stamped = new Set(stamps.flatMap(s=>s.matterId ? [s.matterId] : []));
  const visible = { ...scheduleMatterFilter(user), status:{not:"ARCHIVED" as const} };
  const [matters, intakes, invitations, special] = await Promise.all([
    canRead ? prisma.matter.findMany({ where:{ AND:[visible,...(manager ? [] : [{OR:[
      matterAssociationFilter(id), ...teams.map(t=>teamMatterFilter(id,t.id))
    ]}])] }, select:{...brief, owner:{select:{name:true,active:true,role:true,
      roleDefinition:{select:{active:true,permissions:{where:{permissionKey:"matters.write"},select:{permissionKey:true}}}}}}} }) : [],
    canRead ? prisma.intake.findMany({ where:{OR:[{ownerUserId:id},{createdById:id},{coUserIds:{has:id}}]},select:{id:true,title:true} }) : [],
    prisma.matterHandover.findMany({where:{OR:[{toUserId:id},{fromUserId:id},{initiatedById:id}],status:"PENDING",matter:summary},
      select:{id:true,emergency:true,toUserId:true,toUser:{select:{name:true}},fromUser:{select:{name:true}},matter:{select:brief}}}),
    canPay || stamped.size ? prisma.task.findMany({where:{completed:false,matter:summary,OR:[
      ...(canPay ? [{description:{contains:"|gate=FINANCE_PAYMENT|"}}] : []),
      {matterId:{in:[...stamped]},description:{contains:"|gate=SEAL_BACKFILL|"}}
    ]},select:{id:true,description:true,matter:{select:brief}}}) : []
  ]);
  const byId = new Map(matters.map(m=>[m.id,m]));
  const intakeNames = new Map(intakes.map(i=>[i.id,i.title]));
  const [work, intakeInvites, managed] = await Promise.all([
    canRead ? readWorkRows(prisma,{matters:[...byId.keys()],intakes:[...intakeNames.keys()],openOnly:true}) : [],
    prisma.intakeHandover.findMany({where:{status:"PENDING",toUserId:id,intakeId:{in:[...intakeNames.keys()]}},
      select:{id:true,intakeId:true,fromUser:{select:{name:true}}}}),
    !manager && oversight ? prisma.matter.findMany({where:{id:{in:[...byId.keys()]},OR:teams.map(t=>teamMatterFilter(id,t.id))},select:{id:true}}) : []
  ]);
  const teamMatters = new Set(managed.map(m=>m.id));
  const supervising = (mid:string) => !!oversight && (manager || teamMatters.has(mid));
  const mine: DeskItem[] = [], exceptions: DeskItem[] = [];
  const procedures = new Map<string,DeskItem>();
  const undated = workTiming("Task",null,now);
  for (const h of invitations) {
    if (h.toUserId!==id) {
      if (byId.has(h.matter.id)) {
        const outgoing={key:"handover-"+h.id,href:"/schedule#transfer-"+h.id,title:caption(h.matter),
          context:"待 "+h.toUser.name+" 确认",label:"交接未接",invitation:false,...undated};
        mine.push(outgoing);
        if (supervising(h.matter.id)) exceptions.push(outgoing);
      }
      continue;
    }
    if (h.emergency && !byId.has(h.matter.id)) continue;
    mine.push({key:"handover-"+h.id,href:"/schedule#transfer-"+h.id,title:caption(h.matter),
      context:"原主办 " + h.fromUser.name,label:"主办待接",invitation:true,...undated});
  }
  for (const h of intakeInvites) mine.push({key:"intake-"+h.id,href:"/schedule#intake-transfer-"+h.id,
    title:intakeNames.get(h.intakeId)!,context:"原主办 "+h.fromUser.name,label:"收案待接",invitation:true,...undated});
  for (const m of matters) {
    if (!supervising(m.id)) continue;
    const owner=m.owner;
    if (!owner.active || (owner.role==="CUSTOM" && (!owner.roleDefinition?.active || !owner.roleDefinition.permissions.length))) {
      exceptions.push({key:"inactive-"+m.id,href:"/schedule#inactive-"+m.id,title:caption(m),
        context:"原主办 "+owner.name,label:"主办失效",invitation:false,...undated});
    }
  }
  const assigned = work.filter(w=>w.kind==="Task" && w.assigneeId===id).map(w=>w.targetId);
  const tasks = assigned.length ? await prisma.task.findMany({where:{id:{in:assigned},completed:false,matter:visible},
    select:{id:true,description:true,priority:true}}) : [];
  const meta = new Map(tasks.map(t=>[t.id,t]));
  const tomorrow = shDayKey(+now+86400000);
  work.sort((a,b)=>(a.dueAt?.getTime()??Infinity)-(b.dueAt?.getTime()??Infinity) || a.id.localeCompare(b.id));
  for (const w of work) {
    if (w.state!=="OPEN") continue;
    const m = w.matterId ? byId.get(w.matterId) : undefined;
    const context = m ? caption(m) : intakeNames.get(w.intakeId ?? "");
    if (!context) continue;
    const timing = workTiming(w.kind,w.dueAt,now);
    const base = {key:w.id, href:"/schedule#work-"+w.id, title:w.title, context, ...timing};
    if (m && supervising(m.id)) {
      const label = exceptionLabel(w,timing.overdue,timing.today,!!w.dueAt && shDayKey(w.dueAt)===tomorrow);
      if (label) exceptions.push({...base,label,context:w.name+" · "+context,invitation:false});
    }
    if (w.assigneeId!==id && w.proposedAssigneeId!==id) continue;
    const invitation = w.proposedAssigneeId===id || (!w.proposedAssigneeId && !w.acceptedAt);
    const task = meta.get(w.targetId);
    const label = w.proposedAssigneeId===id ? "待我承接" : w.proposedAssigneeId ? "仍由我负责" :
      timing.overdue ? w.kind==="Hearing" ? "庭后待核" : "已逾期" : task?.priority===2 ? "紧急" : invitation ? "待确认" : kinds[w.kind];
    mine.push({...base,label,invitation,context:kinds[w.kind]+" · "+context});
    const marker=parseCompanionMarker(task?.description);
    if (marker && m) procedures.set(w.targetId,{...base,key:w.targetId,invitation:false,
      label:marker.gate==="HANDLER_RECEIPT" ? "核对回执" : marker.gate==="FINANCE_PAYMENT" ? "跟进缴费" : "跟进用章",
      href:matterHref(m,"#procedure-task-"+w.targetId)});
  }
  for (const t of special) {
    const marker = parseCompanionMarker(t.description);
    if (!marker) continue;
    const payment=marker.gate==="FINANCE_PAYMENT" && canPay;
    if (!payment && !(marker.gate==="SEAL_BACKFILL" && stamped.has(t.matter.id))) continue;
    const original=procedures.get(t.id);
    procedures.set(t.id,{...undated,...original,key:t.id,invitation:false,
      title:original?.title ?? companionItemByCode(marker.code)!.label,context:caption(t.matter),
      label:payment?"核验缴费":"核验盖章",href:payment?"/finance#payment-"+t.id:"/approvals?stamp="+t.id+"#stamp-"+t.id});
  }
  const rank=(r:DeskItem)=>r.overdue?0:r.today?1:r.invitation?2:3;
  mine.sort((a,b)=>rank(a)-rank(b));
  exceptions.sort((a,b)=>rank(a)-rank(b));
  return {mine,procedures:[...procedures.values()],exceptions,oversight};
}
