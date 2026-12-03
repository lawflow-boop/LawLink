import {
  shDayKey,
  shDaysFromToday,
} from "@/lib/ui/sh-time";

export const SALES_LEAD_STAGE_LABELS: Record<string, string> = {
  NEW: "新机会",
  CONTACTED: "已联系",
  NEED_CONFIRMED: "需求确认",
  VISIT_BOOKED: "已约到所",
  VISITED: "已到所",
  HANDED_TO_LAWYER: "已交律师",
  CONVERTED: "已转案",
  NURTURING: "培育中",
  LOST: "暂无意向",
};

export const FOLLOW_UP_TYPE_LABELS: Record<string, string> = {
  CALL: "电话",
  WECHAT: "微信",
  MEETING: "会议",
  OFFICE_VISIT: "到所",
  MATERIAL: "材料",
  OTHER: "其他",
};

export const ACTIVITY_OUTCOME_LABELS: Record<string, string> = {
  NO_ANSWER: "未接通",
  CONNECTED: "已接通",
  VISIT_BOOKED: "已约到所",
  DEFERRED: "暂缓",
  NO_INTENT: "无意向",
  OTHER: "其他",
};

export const SOURCE_CATEGORY_LABELS: Record<string, string> = {
  REFERRAL: "转介绍",
  EXISTING_CLIENT: "老客户",
  ONLINE: "官网",
  SOCIAL: "社交平台",
  EVENT: "活动",
  PARTNER: "合作机构",
  OTHER: "其他",
};

export function formatCrmDateTime(
  value: Date | string | null | undefined,
  options: Intl.DateTimeFormatOptions = {},
) {
  if (!value) return "未安排";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...options,
  }).format(new Date(value));
}

export function dueDateLabel(value: Date | string | null | undefined) {
  if (!value) return "未安排";
  const date = new Date(value);
  const days = shDaysFromToday(date);
  if (days < 0) return `逾期 ${Math.abs(days)} 天`;
  if (days === 0) return "今天";
  if (days === 1) return "明天";
  return formatCrmDateTime(date, { year: undefined });
}

export function shanghaiDayBounds(now = new Date()) {
  const day = shDayKey(now);
  return {
    start: new Date(`${day}T00:00:00+08:00`),
    end: new Date(`${day}T23:59:59.999+08:00`),
  };
}

export function canReadFullLeadRecord(
  scope: string,
  lead: { ownerId: string | null; poolStatus: string },
) {
  return (
    scope === "ALL" ||
    (lead.poolStatus !== "POOL" && Boolean(lead.ownerId))
  );
}

export function maskPhone(phone: string | null | undefined) {
  const value = phone?.trim();
  if (!value) return "未留电话";
  if (value.length <= 4) return "****";
  if (value.length <= 7) return `${value.slice(0, 2)}****`;
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}
