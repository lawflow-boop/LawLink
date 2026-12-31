/**
 * 冲突检索回溯窗口（2026-12-24 叶森决定）：结案或归档满一年的案件，不再限制其他律师代理。
 *
 * 这是律所政策窗口，不是法定期限：命中原案件仍会展示为提示，但不触发放行门禁。
 * 同一案件的后续程序（上诉、再审、执行）不受时间影响，系统识别不了，由复核人判断。
 */

/** 回溯窗口：结案日或归档日距今超过 365 天即不受原案件限制。 */
export const CONFLICT_LOOKBACK_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

export type LookbackMatter = {
  status: string;
  closedAt?: Date | null;
  archivedAt?: Date | null;
};

/** 该案件是否已结案或归档满一年（仅 CLOSED / ARCHIVED 状态生效；日期缺失视为未满）。 */
export function isMatterBeyondLookback(matter: LookbackMatter, now: Date = new Date()): boolean {
  if (matter.status !== "CLOSED" && matter.status !== "ARCHIVED") return false;
  const cutoff = now.getTime() - CONFLICT_LOOKBACK_DAYS * DAY_MS;
  const closed = matter.closedAt ? new Date(matter.closedAt).getTime() : null;
  const archived = matter.archivedAt ? new Date(matter.archivedAt).getTime() : null;
  return (closed !== null && closed <= cutoff) || (archived !== null && archived <= cutoff);
}

/** 是否为在期常年法律顾问案件（聘期内不受一年回溯降级，也不在归一同名时降级放过）。 */
export function isActiveLegalCounsel(
  matter: { category?: string | null; status?: string | null; serviceEnd?: Date | string | null },
  now: Date = new Date()
): boolean {
  if (matter.category !== "LEGAL_COUNSEL") return false;
  if (matter.serviceEnd && new Date(matter.serviceEnd).getTime() >= now.getTime()) return true;
  return ["IN_PROGRESS", "PENDING_ACCEPTANCE", "ON_HOLD", "ACTIVE"].includes(String(matter.status));
}
