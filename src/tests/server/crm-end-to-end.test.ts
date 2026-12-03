// @vitest-environment node
import { describe, expect, it } from "vitest";
import { evaluateLeadPool } from "@/lib/crm/pool-policy";
import { assertClaimableLead } from "@/server/crm/claims";
import {
  assertCanCreateIntakeFromSalesLead,
  assertSalesLeadReadyForIntake,
} from "@/server/crm/conversion";

const base = {
  warningDays: 7,
  graceDays: 3,
  firstFollowUpHours: 24,
  ownerAssignedAt: new Date("2026-12-01T09:00:00+08:00"),
  lastEffectiveFollowUpAt: null,
  nextFollowUpAt: null,
  protectionUntil: null,
  poolStatus: "OWNED",
  hasOpenIntake: false,
  hasMatter: false,
  closedAt: null,
};

describe("CRM 端到端业务契约", () => {
  it("第 7 天预警、第 10 天进入公海并可被另一名顾问领取", () => {
    const warning = evaluateLeadPool({
      ...base,
      now: new Date("2026-12-08T09:00:00+08:00"),
    });
    expect(warning.status).toBe("WARNING");

    const pooled = evaluateLeadPool({
      ...base,
      now: new Date("2026-12-11T09:00:00+08:00"),
      poolStatus: "WARNING",
    });
    expect(pooled.status).toBe("POOL");
    expect(() =>
      assertClaimableLead({
        poolStatus: "POOL",
        ownerId: null,
        closedAt: null,
      }),
    ).not.toThrow();
  });

  it("保护期和未来跟进计划都会暂停回收", () => {
    const now = new Date("2026-12-20T09:00:00+08:00");
    expect(
      evaluateLeadPool({
        ...base,
        now,
        protectionUntil: new Date("2026-12-21T09:00:00+08:00"),
      }).status,
    ).toBe("PROTECTED");
    expect(
      evaluateLeadPool({
        ...base,
        now,
        nextFollowUpAt: new Date("2026-12-22T09:00:00+08:00"),
      }).status,
    ).toBe("SCHEDULED");
  });

  it("律师承接后创建收案，最终关闭时必须保留销售机会关联", () => {
    expect(() =>
      assertCanCreateIntakeFromSalesLead({ role: "LAWYER" }),
    ).not.toThrow();
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "HANDED_TO_LAWYER",
        closedAt: null,
        intakeId: null,
      }),
    ).not.toThrow();
    expect(() =>
      assertSalesLeadReadyForIntake({
        stage: "CONVERTED",
        closedAt: new Date("2026-12-20T09:00:00+08:00"),
        intakeId: "intake-1",
      }),
    ).toThrow("销售机会已关闭");
  });
});
