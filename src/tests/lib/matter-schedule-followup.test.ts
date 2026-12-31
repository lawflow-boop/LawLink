import { describe, expect, it } from "vitest";
import { matchingNumber, numberKey } from "@/lib/matters/number-search";
import { scheduleMatches, inScheduleList, warningGroups } from "@/lib/matters/schedule-filter";
import { inWorkFilter } from "@/lib/matters/work-filter";
import type { ScheduleItem } from "@/server/schedule/query";

const first = "（2026）粤0106 民初１２３号";
const second = "（2026）粤01民终987号";
const item: ScheduleItem = {
  type: "deadline", id: "d-test", title: "模拟举证", occurredAt: new Date("2026-12-26T04:00:00Z"),
  matter: { id: "m", title: "模拟案件", internalCode: "LL-008", firmCaseNo: "（2026）律字98号" },
  caseNumber: first, clientName: "模拟客户", procedureLabel: "FIRST_INSTANCE"
};

describe("多程序查询和日程范围", () => {
  it("命中早期程序，案号仍用登记原文", () => {
    expect(matchingNumber([second, first], "(2026)粤0106民初123号")).toBe(first);
    expect(matchingNumber([second, first], "2026粤0106民初123号")).toBe(first);
    expect(matchingNumber([second, first], " () ")).toBeUndefined();
    expect(numberKey(" ＬＬ-００８")).toBe("ll-008");
  });
  it("可用所案号、客户和程序查找，不串入另一程序", () => {
    for (const key of ["2026律字98", "模拟客户", "一审", "粤0106民初123", "ll-008", "举证"]) {
      expect(scheduleMatches(item, key)).toBe(true);
    }
    expect(scheduleMatches(item, second)).toBe(false);
  });
  it("七天前未办期限和任务仍可定位，历史开庭按近期展示", () => {
    expect(inScheduleList(item, -22, null)).toBe(true);
    expect(inScheduleList({ ...item, type: "task" }, -10, null)).toBe(true);
    expect(inScheduleList({ ...item, type: "hearing" }, -10, null)).toBe(false);
    expect(inScheduleList({ ...item, completed: true }, -10, null)).toBe(false);
  });
  it("工作台七天含今天，不混入保全或收案提醒", () => {
    expect(inScheduleList(item, 6, "deadlines")).toBe(true);
    expect(inScheduleList(item, 7, "deadlines")).toBe(false);
    expect(inScheduleList({ ...item, id: "p-test" }, 2, "deadlines")).toBe(false);
    expect(inScheduleList({ ...item, id: "u-test" }, 2, "deadlines")).toBe(false);
  });
  it("预警档位没有重叠和遗漏", () => {
    for (let days = -10; days <= 31; days++) {
      expect(warningGroups.filter(g => g.test(days))).toHaveLength(days <= 30 ? 1 : 0);
    }
  });
});

describe("交接前后责任", () => {
  const pending = { state: "OPEN" as const, assigneeId: "old", proposedAssigneeId: "new", active: true, acceptedAt: null };
  it("发起后只让接收人承接，仍计入原责任人名下", () => {
    expect(inWorkFilter(pending, "old", "我负责")).toBe(true);
    expect(inWorkFilter(pending, "old", "待对方承接")).toBe(true);
    expect(inWorkFilter(pending, "old", "待我承接")).toBe(false);
    expect(inWorkFilter(pending, "new", "待我承接")).toBe(true);
    expect(inWorkFilter(pending, "new", "我负责")).toBe(false);
  });
  it("退回、已承接、停用和已办结各按实际状态显示", () => {
    const returned = { ...pending, proposedAssigneeId: null };
    expect(inWorkFilter(returned, "new", "待我承接")).toBe(false);
    expect(inWorkFilter(returned, "old", "待我承接")).toBe(true);
    expect(inWorkFilter({ ...returned, acceptedAt: new Date() }, "old", "待我承接")).toBe(false);
    expect(inWorkFilter({ ...pending, active: false }, "old", "责任人停用")).toBe(true);
    expect(inWorkFilter({ ...pending, state: "DONE" }, "new", "待我承接")).toBe(false);
  });
});
