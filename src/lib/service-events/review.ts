import { ActionError } from "@/lib/action-error";

type Reviewable = {originId?:string|null;origin?:{meta:unknown}|null;calc?:unknown;confirmStatus?:string;completed?:boolean};

export function sourceRisk(row:Reviewable) {
  const meta=row.origin?.meta as {voided?:unknown;verification?:{status?:string}}|undefined;
  if(meta?.voided)return "原送达已作废";
  if(meta?.verification?.status==="NEEDS_CHECK")return "退签或送达事实有争议";
  if((row.originId||row.origin)&&meta?.verification?.status!=="VERIFIED")return "起算事实尚未核验";
  return null;
}

export function reviewReason(row:Reviewable) {
  return sourceRisk(row) || ((row.calc as {recheck?:unknown}|null)?.recheck ? "期限变动尚待复核" : null);
}

export function assertDeadlineAction(row:Reviewable, action:"confirm"|"complete"|"adjust"|"review") {
  const issue=action==="review"?sourceRisk(row):reviewReason(row);
  if(issue)throw new ActionError(issue+"，请先在案件送达记录核对原件、更正并完成复核");
  if(action==="complete" && row.confirmStatus==="PENDING")throw new ActionError("期限尚未确认，请先核对起算事实");
  if(row.completed)throw new ActionError("期限已处置，请先重新办理");
}
