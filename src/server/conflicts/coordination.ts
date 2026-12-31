import { PENDING_INTAKE } from "./submitted-intakes";
import type { Prisma } from "@prisma/client";
import { isMatterBeyondLookback, isActiveLegalCounsel } from "@/lib/conflicts/lookback";
import { ActionError } from "@/lib/action-error";
import { isConflictReviewer, readDesignatedReviewerIds } from "./waiver-authority";
import { readWaiverGate } from "./waiver-core";
import { digest, hitRef, type CoordinationMatch } from "./coordination-matches";

type Db = Prisma.TransactionClient;
export type Decision = {
  scope: string;
  action: "AGREE" | "DISPUTE" | "ALLOW" | "DENY";
  actor: string;
  at: string;
  note: string;
};
export type Snapshot = { matches: CoordinationMatch[]; decisions: Decision[] };
type Hit = Parameters<typeof hitRef>[0] & { id?: string };
type Person = { id: string; role: string; name: string; active: boolean; teamMemberships: { teamId: string; team?: {leaderId:string} }[] };
const person = { id:true, name:true, active:true, role:true,
  teamMemberships:{where:{active:true,team:{active:true}},select:{teamId:true,team:{select:{leaderId:true}}}}
} as const;
export function snapshot(payload: unknown): Snapshot {
  const state = (payload as { coordination?: Snapshot } | null)?.coordination;
  return state && Array.isArray(state.matches) && Array.isArray(state.decisions) ? state : {matches:[],decisions:[]};
}

export function sameSideTeam(a: Person, b: Person, m: CoordinationMatch) {
  if (!a.active || !b.active || m.proposed !== m.previous) return false;
  if (a.id === b.id) return true;
  // 独立律师按一人一队。兼任负责人时，仅认本人实际负责的团队。
  const teams = (p: Person) => p.teamMemberships.filter(m =>
    p.role !== "INDEPENDENT_LAWYER" || m.team?.leaderId === p.id);
  return teams(a).some(x => teams(b).some(y => y.teamId === x.teamId));
}

const side = (role: string) => role === "CLIENT_PARTY" ? "委托方" : role === "OPPOSING_PARTY" ? "对方" : "其他相关方";
const labels = {
  TEAM: "同团队同一方，免所内协调", OWNER: "待原主办确认", REVIEW: "待律所裁决",
  AGREED: "原主办已同意", ALLOWED: "律所已同意", DENIED: "律所不同意承接"
};
export async function coordinationRows(db: Db, ownerId: string, hits: Hit[], state: Snapshot, checkId?: string, precheck=false) {
  if (!state.matches.length) return [];
  const byRef = new Map(hits.map(h => [hitRef(h),h]));
  const ids = (kind: string) => [...new Set(hits.filter(h => h.targetType === kind).map(h => h.targetId))];
  const intakeIds=ids("Intake");
  const checkedAt=checkId && intakeIds.length
    ? (await db.conflictCheck.findUniqueOrThrow({where:{id:checkId},select:{checkedAt:true}})).checkedAt : null;
  const [applicant, matters, intakes, distinct] = await Promise.all([
    db.user.findUniqueOrThrow({where:{id:ownerId},select:person}),
    db.matter.findMany({where:{id:{in:ids("Matter")},deletedAt:null},select:{id:true,internalCode:true,status:true,category:true,closedAt:true,archivedAt:true,serviceEnd:true,owner:{select:person}}}),
    db.intake.findMany({where:{id:{in:intakeIds},status:PENDING_INTAKE,...(checkedAt?{revisions:{none:{submittedAt:{gt:checkedAt}}}}:{})},
      select:{id:true,title:true,ownerUser:{select:person},createdBy:{select:person}}}),
    checkId ? readWaiverGate(db,checkId).then(g=>new Set(g.distinctSubjectIds)) : new Set<string>()
  ]);
  const sourceNames=new Map<string,string>();
  for(const m of matters) sourceNames.set("Matter:"+m.id,m.internalCode);
  for(const i of intakes) sourceNames.set("Intake:"+i.id,i.title);
  const original = new Map<string,Person>();
  // 旧检索也按今天的状态计时。同案反向代理的高风险复核独立执行。
  const now = new Date();
  for (const m of matters) {
    if (isMatterBeyondLookback(m, now) && !isActiveLegalCounsel(m, now)) continue;
    original.set("Matter:"+m.id,m.owner);
  }
  for (const i of intakes) original.set("Intake:"+i.id,i.ownerUser ?? i.createdBy);
  const rows = [];
  for (const match of state.matches) {
    const candidates = match.refs.map(ref=>byRef.get(ref));
    if (candidates.some(h=>!h)) throw new ActionError("命中记录已变化，请重新检索");
    const hit = candidates.find(h=>h && (!h.id || !distinct.has(h.id)));
    if (!hit) continue;
    const previous = original.get(hit.targetType+":"+hit.targetId);
    if (!previous) continue;
    const sourceName=sourceNames.get(hit.targetType+":"+hit.targetId) ?? "";
    const scope = digest(match.key,ownerId,previous.id);
    const decision = state.decisions.findLast(d=>d.scope===scope);
    const same = sameSideTeam(applicant,previous,match);
    const escalate = !previous.active || previous.id===ownerId || decision?.action==="DISPUTE";
    let status: keyof typeof labels = same ? "TEAM" : escalate ? "REVIEW" : "OWNER";
    if (!same && decision) {
      if (decision.action==="AGREE" && previous.active && decision.actor===previous.id && previous.id!==ownerId) status="AGREED";
      if (decision.action==="DENY") status="DENIED";
      if (decision.action==="ALLOW") status=await isConflictReviewer(db,decision.actor) ? "ALLOWED" : "REVIEW";
    }
    const pending = status==="OWNER" || status==="REVIEW" || status==="DENIED";
    const label = same && applicant.id===previous.id ? "本人同一方，免所内协调" : labels[status];
    const relation = "本次"+side(match.proposed)+"，原"+side(match.previous);
    const note = (pending ? "所内业务冲突预警" : "所内协调") + " · " + hit.matchedName +
      (match.approximate ? "（名称相似，主体待核）" : "") + " · " + relation + " · " + sourceName + " · 原主办" + previous.name +
      " · " + (precheck && pending ? "正式收案时须协调" : label);
    rows.push({sourceName,refs:match.refs,scope, status, pending, relation, label, applicant:applicant.name, previousId:previous.id,
      originalName:previous.name, field:hit.matchedField, name:hit.matchedName, approximate:match.approximate, note,
      feedback: decision?.action==="DISPUTE" ? decision.note : ""});
  }
  return rows;
}

export type CoordinationRow = Awaited<ReturnType<typeof coordinationRows>>[number];
export function coordinationNotes(rows: CoordinationRow[]) {
  return rows.map(r=>({pending:r.pending,clientName:r.name,ownerNames:[r.originalName],matchedField:r.field==="idNumber"?"idNumber" as const:"name" as const,note:r.note}));
}
export async function assertCoordination(db: Db, check: { id:string; hits:Hit[]; queryPayload:unknown },
  ownerId:string, fresh?: CoordinationMatch[]) {
  const state = snapshot(check.queryPayload);
  const matches = fresh ?? state.matches;
  if (!matches.length) return;
  const rows = await coordinationRows(db,ownerId,check.hits,{...state,matches},check.id);
  if (!rows.some(r=>r.pending)) return;
  if (matches.some(m=>!state.matches.some(s=>s.key===m.key))) throw new ActionError("所内业务关系已变化，请重新检索并协调");
  throw new ActionError("所内业务冲突尚未放行，请在冲突预检页查看原主办确认或律所裁决结果");
}

// 站内提醒只指向协调入口，不携带当事人、案号或受限案件链接。
export async function notifyCoordination(db: Db, rows: CoordinationRow[], handlers: string[]) {
  const owners = new Set(rows.filter(r=>r.status==="OWNER").map(r=>r.previousId));
  const recipients = [...owners].map(userId=>({userId,title:"有新的所内业务冲突，请确认承办关系"}));
  const disputes=rows.filter(r=>r.status==="REVIEW");
  if(disputes.length) {
    const assigned=await readDesignatedReviewerIds(db);
    const reviewers=await db.user.findMany({where:{active:true,id:{notIn:handlers},
      OR:[{systemRole:"SUPER_ADMIN"},{id:{in:assigned}}]},select:{id:true}});
    for(const r of reviewers) {
      if(disputes.some(d=>d.previousId!==r.id)) recipients.push({userId:r.id,title:"所内业务冲突待裁决"});
    }
  }
  if(recipients.length) await db.notification.createMany({data:recipients.map(r=>({...r,type:"SYSTEM",href:"/conflicts"}))});
}
