// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createIntake } from "@/server/intakes/actions";
import { intakeCreateSchema } from "@/server/intakes/schemas";

const { db, plan, legacy } = vi.hoisted(() => ({
  db: { intake: { create: vi.fn(async () => ({ id: "draft" })) }, matter: { findUnique: vi.fn(async () => null) } },
  plan: vi.fn(async () => { throw new Error("暂无审批人"); }),
  legacy: vi.fn(async () => { throw new Error("暂无审批组"); })
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({user:{id:"registrar"}}) }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/intakes/workflow", () => ({
  intakeWorkflowReady: async () => true, currentActor: vi.fn(), assertLiveAssignees: vi.fn()
}));
vi.mock("@/lib/approvals/service", () => ({
  approvalTransaction: async (fn: (tx: typeof db) => unknown) => fn(db), requireApprovalRoute: legacy
}));
vi.mock("@/lib/approvals/engine", () => ({ resolveApprovalPlan: plan, isUnifiedApprovalEnabled: async () => true }));
vi.mock("@/lib/teams/validate-colleagues", () => ({ assertAssignableColleagues: vi.fn() }));
vi.mock("@/server/causes/validation", () => ({ assertCauseAllowedForSelection: vi.fn() }));

it("登记人代拟主办保存草稿，不先按登记人判断审批资格", async () => {
  const ownerUserId = "cowner000000000000000001";
  const data = intakeCreateSchema.parse({
    category: "NON_LITIGATION", receivedAt: new Date(), title: "待核资料",
    causeFreeText: "专项服务", firmCaseNo: "专项测试001", ownerUserId
  });
  await expect(createIntake(data)).resolves.toMatchObject({id:"draft"});
  expect(plan).not.toHaveBeenCalled();
  expect(legacy).not.toHaveBeenCalled();
  expect(db.intake.create).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({status:"INTAKE",ownerUserId,createdById:"registrar"})
  }));
});
