import { numberKey } from "./number-search";
import { procedureTypeLabel } from "@/lib/enums";
import type { ScheduleItem } from "@/server/schedule/query";

export function scheduleMatches(item: ScheduleItem, query: string) {
  const key = numberKey(query);
  if (!key) return true;
  const procedure = item.procedureLabel;
  return [
    item.title, item.matter.title, item.matter.internalCode, item.matter.firmCaseNo,
    item.caseNumber, item.clientName, item.location,
    procedure && (procedureTypeLabel[procedure as keyof typeof procedureTypeLabel] ?? procedure)
  ].some(value => value && numberKey(value).includes(key));
}

export function inScheduleList(item: ScheduleItem, days: number, focus: string | null) {
  if (focus === "hearings" || focus === "deadlines") {
    // 与工作台的正式案件开庭、期限统计一致，不混入收案事项或保全。
    return item.id.startsWith(focus === "hearings" ? "h-" : "d-") && days >= 0 && days < 7 && !item.completed;
  }
  return days >= -7 || (!item.completed && item.type !== "hearing");
}

export const warningGroups = [
  { label: "已逾期", test: (days: number) => days < 0, tone: "red", level: 4 },
  { label: "今天至 3 天后", test: (days: number) => days >= 0 && days <= 3, tone: "red", level: 3 },
  { label: "4 至 7 天后", test: (days: number) => days > 3 && days <= 7, tone: "amber", level: 3 },
  { label: "8 至 30 天后", test: (days: number) => days > 7 && days <= 30, tone: "blue", level: 2 }
] as const;
