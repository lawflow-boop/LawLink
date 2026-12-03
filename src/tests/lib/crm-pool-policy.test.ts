import { describe, expect, it } from "vitest";
import { evaluateLeadPool } from "@/lib/crm/pool-policy";

const now = new Date("2026-12-20T09:00:00+08:00");
const base = {
  now,
  warningDays: 7,
  graceDays: 3,
  firstFollowUpHours: 24,
  ownerAssignedAt: new Date("2026-12-01T09:00:00+08:00"),
  lastEffectiveFollowUpAt: null,
  nextFollowUpAt: null,
  protectionUntil: null,
  poolStatus: "OWNED",
  firstFollowUpDueAt: null,
  hasOpenIntake: false,
  hasMatter: false,
  closedAt: null,
};

describe("公海规则", () => {
  it("第 6 天仍为 OWNED", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-14T09:00:00+08:00"),
        poolStatus: "OWNED",
      }).status,
    ).toBe("OWNED");
  });

  it("第 7 天进入 WARNING 并给出进公海时间", () => {
    const anchor = new Date("2026-12-13T09:00:00+08:00");
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: anchor,
        poolStatus: "OWNED",
      }),
    ).toEqual({
      status: "WARNING",
      anchor,
      idleDays: 7,
      dueAt: new Date("2026-12-23T09:00:00+08:00"),
    });
  });

  it("第 10 天进入 POOL", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-10T09:00:00+08:00"),
        poolStatus: "WARNING",
      }).status,
    ).toBe("POOL");
  });

  it("保护期内不回收", () => {
    expect(
      evaluateLeadPool({
        ...base,
        protectionUntil: new Date("2026-12-21T09:00:00+08:00"),
      }).status,
    ).toBe("PROTECTED");
  });

  it("保护期恰好在当前时刻到期时恢复规则判断", () => {
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: new Date("2026-12-14T09:00:00+08:00"),
        protectionUntil: now,
      }).status,
    ).toBe("OWNED");
  });

  it("未来跟进计划暂停计时", () => {
    expect(
      evaluateLeadPool({
        ...base,
        nextFollowUpAt: new Date("2026-12-22T09:00:00+08:00"),
      }).status,
    ).toBe("SCHEDULED");
  });

  it("首次跟进逾期直接进入公海", () => {
    const anchor = new Date("2026-12-18T09:00:00+08:00");
    expect(
      evaluateLeadPool({
        ...base,
        ownerAssignedAt: anchor,
        firstFollowUpDueAt: new Date("2026-12-19T09:00:00+08:00"),
      }),
    ).toEqual({
      status: "POOL",
      anchor,
      idleDays: 10,
      reason: "FOLLOW_UP_MISSED",
    });
  });

  it("正式收案或案件存在时不进入公海", () => {
    expect(
      evaluateLeadPool({
        ...base,
        hasOpenIntake: true,
      }),
    ).toEqual({ status: "EXCLUDED", reason: "OPEN_INTAKE" });
    expect(
      evaluateLeadPool({
        ...base,
        hasMatter: true,
      }),
    ).toEqual({ status: "EXCLUDED", reason: "MATTER" });
  });

  it("已关闭销售机会优先判定为 CLOSED", () => {
    expect(
      evaluateLeadPool({
        ...base,
        protectionUntil: new Date("2027-01-01T09:00:00+08:00"),
        closedAt: new Date("2026-12-19T09:00:00+08:00"),
      }),
    ).toEqual({ status: "CLOSED", reason: "CLOSED" });
  });

  it("有有效跟进时以最近有效跟进作为计时锚点", () => {
    const lastEffectiveFollowUpAt = new Date(
      "2026-12-15T09:00:00+08:00",
    );
    expect(
      evaluateLeadPool({
        ...base,
        lastEffectiveFollowUpAt,
      }),
    ).toEqual({
      status: "OWNED",
      anchor: lastEffectiveFollowUpAt,
      idleDays: 5,
    });
  });

  it("首次跟进小时数作为配置输入保留在契约中", () => {
    expect(
      evaluateLeadPool({
        ...base,
        firstFollowUpHours: 12,
        ownerAssignedAt: new Date("2026-12-14T09:00:00+08:00"),
      }).status,
    ).toBe("OWNED");
  });
});
