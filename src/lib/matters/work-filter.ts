import type { WorkRow } from "@/server/reminders/responsibility";

type Work = Pick<WorkRow,"state"|"assigneeId"|"proposedAssigneeId"|"acceptedAt"|"active">;
export const workFilters = ["全部", "待我承接", "我负责", "待对方承接", "责任人停用"] as const;
export type WorkFilter = typeof workFilters[number];

export function inWorkFilter(item: Work, user: string, filter: WorkFilter) {
  if (filter === "全部") return true;
  if (item.state !== "OPEN") return false;
  switch (filter) {
    case "待我承接": return item.proposedAssigneeId === user ||
      (!item.proposedAssigneeId && item.assigneeId === user && !item.acceptedAt);
    case "我负责": return item.assigneeId === user;
    case "待对方承接": return item.assigneeId === user && !!item.proposedAssigneeId;
    case "责任人停用": return !item.active;
  }
}
