// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { intakeCreateSchema } from "@/server/intakes/schemas";
import { assertIntakeAttributionAssignees } from "@/server/intakes/attribution";

const ADVISOR_ID = "cmcrmuser0000000000000001";
const CONSULTANT_ID = "cmcrmuser0000000000000002";

const baseInput = {
  category: "NON_LITIGATION" as const,
  clientName: "测试客户",
  clientType: "INDIVIDUAL" as const,
};

describe("收案业绩归属字段", () => {
  it("允许接案顾问和谈案助理为空", () => {
    const result = intakeCreateSchema.safeParse(baseInput);
    expect(result.success).toBe(true);
  });

  it("允许同一人同时作为接案顾问和谈案助理", () => {
    const result = intakeCreateSchema.safeParse({
      ...baseInput,
      intakeAdvisorId: CONSULTANT_ID,
      caseConsultantId: CONSULTANT_ID,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.intakeAdvisorId).toBe(CONSULTANT_ID);
      expect(result.data.caseConsultantId).toBe(CONSULTANT_ID);
    }
  });

  it("接案顾问接受客户顾问或谈案助理，谈案助理只接受谈案助理", async () => {
    const db = {
      user: {
        findMany: vi.fn(async () => [
          { id: ADVISOR_ID, active: true, role: "CLIENT_ADVISOR" },
          { id: CONSULTANT_ID, active: true, role: "CASE_CONSULTANT" },
        ]),
      },
    };

    await expect(
      assertIntakeAttributionAssignees(
        db as never,
        ADVISOR_ID,
        CONSULTANT_ID,
      ),
    ).resolves.toBeUndefined();
  });

  it("律师岗位不能被登记为谈案助理", async () => {
    const db = {
      user: {
        findMany: vi.fn(async () => [
          { id: ADVISOR_ID, active: true, role: "LAWYER" },
        ]),
      },
    };

    await expect(
      assertIntakeAttributionAssignees(db as never, "", ADVISOR_ID),
    ).rejects.toThrow("谈案助理");
  });

  it("停用或不存在的人员不能作为业绩归属", async () => {
    const db = {
      user: {
        findMany: vi.fn(async () => []),
      },
    };

    await expect(
      assertIntakeAttributionAssignees(db as never, ADVISOR_ID, ""),
    ).rejects.toThrow("接案顾问");
  });
});
