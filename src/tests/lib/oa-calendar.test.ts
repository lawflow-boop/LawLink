import { expect, it } from "vitest";
import { holidayImport } from "@/lib/calendar/holiday-import";
import { isPastTaskDue } from "@/lib/ui/sh-time";

it("仅有日期的任务到上海次日才逾期，指定时刻仍按时刻判断",()=>{
  const due=new Date("2026-12-26T00:00:00+08:00");
  expect(isPastTaskDue(due,+due+86399999)).toBe(false);
  expect(isPastTaskDue(due,+due+86400000)).toBe(true);
  expect(isPastTaskDue(new Date(+due+3600000),+due+3600001)).toBe(true);
});

it.each([[2026,33,6],[2027,29,5]])("%i 年通知录入底稿的放假、补班互不重叠",(year,rest,work)=>{
  const entries=holidayImport(year)!.entries;
  expect(entries.filter(e=>e.kind==="HOLIDAY")).toHaveLength(rest);
  expect(entries.filter(e=>e.kind==="WORKDAY")).toHaveLength(work);
  expect(new Set(entries.map(e=>e.date)).size).toBe(rest+work);
  expect(holidayImport(2028)).toBeNull();
});
