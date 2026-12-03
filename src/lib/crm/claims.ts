import { ActionError } from "@/lib/action-error";

export function assertClaimableLead(lead: {
  poolStatus: "POOL" | "OWNED" | "WARNING" | "CLOSED";
  ownerId: string | null;
  closedAt: Date | null;
}) {
  if (lead.closedAt) throw new ActionError("客户已关闭，不能领取");
  if (lead.poolStatus !== "POOL" || lead.ownerId) {
    throw new ActionError("该客户已被领取或已分配");
  }
}
