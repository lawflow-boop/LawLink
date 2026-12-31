import { createHash } from "node:crypto";
import type { ConflictHitDraft } from "./algorithm";

export const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
type Hit = Pick<ConflictHitDraft,"matchedName"|"matchedValue"|"targetId"> & {targetType:string;matchedField:string;queryIndex?:number};
export const hitRef = (h: Hit) => digest(h.targetType,h.targetId,h.matchedName,h.matchedField,h.matchedValue,...(h.queryIndex===undefined?[]:[h.queryIndex]));
export type CoordinationMatch = {
  key: string;
  refs: string[];
  proposed: string;
  previous: string;
  approximate: boolean;
};

// 在风险去重前提取角色。证件及姓名指向同一业务和主体时，只发起一次协调。
export function collectMatches(hits: ConflictHitDraft[]) {
  const items = new Map<string, CoordinationMatch>();
  for (const h of hits) {
    const q = h.businessQuery;
    const previous = h.matterInfo?.partyRole ?? h.intakeInfo?.partyRole;
    if (!q || !previous || h.matterInfo?.beyondLookback) continue;
    if (previous !== "CLIENT_PARTY" && previous !== "OPPOSING_PARTY") continue;
    const key = digest(h.targetType,h.targetId,h.matchedName,previous,q.role,q.name,q.idNumber || "",...(h.queryIndex===undefined?[]:[h.queryIndex]),...(h.intakeInfo?.round ? [h.intakeInfo.round] : []));
    const item = items.get(key) ?? { key, refs: [] as string[], proposed:q.role, previous, approximate:true };
    const ref = hitRef(h);
    if (!item.refs.includes(ref)) item.refs.push(ref);
    if (h.matchedField === "idNumber" || h.matchedRatio === 1) item.approximate = false;
    items.set(key,item);
  }
  return [...items.values()];
}
