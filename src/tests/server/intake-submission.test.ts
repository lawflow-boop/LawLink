import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { assertIntakeConvertible, intakeState, submitIntakeTx } from "@/server/intakes/workflow";

vi.mock("@/lib/roles/service", () => ({ resolveRoleUser: async () => ({ enabled: true }) }));
vi.mock("@/lib/approvals/service", () => ({ requireApprovalRoute: vi.fn() }));
vi.mock("@/server/intakes/handover", () => ({ assertNoPendingIntakeHandover: vi.fn() }));
vi.mock("@/server/conflicts/algorithm", () => ({
  runConflictCheck: async () => ({ hits: [] }),
  hasNewOrEscalatedHits: () => false
}));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn() }));

function fixture() {
  const intake = {
    id: "i", title: "测试", category: "CIVIL_COMMERCIAL", status: "INTAKE",
    createdById: "u", ownerUserId: "u", coUserIds: [], documents: [],
    receivedAt: new Date("2026-12-22"), causeFreeText: "合同纠纷",
    clientId: "c", client: { name: "甲", type: "COMPANY", deletedAt: null, idNumber: null },
    parties: [{ name: "乙", role: "OPPOSING_PARTY", ordinal: 1 }]
  };
  const round = { fingerprint: "", checkId: "check", firmCaseNo: null as string | null };
  const update = vi.fn();
  const execute = vi.fn(async (sql: TemplateStringsArray, ...values: string[]) => {
    if (sql.join("").includes('INSERT INTO "IntakeRevision"')) {
      round.firmCaseNo = JSON.parse(values[3]).fields.firmCaseNo;
      round.fingerprint = values[4];
      round.checkId = values[5];
    }
  });
  const db = {
    intake: { findUnique: async () => intake, findUniqueOrThrow: async () => intake, update },
    matter: { findUnique: async () => null },
    user: { findUnique: async () => ({ id: "u", active: true, role: "LAWYER" }), findMany: async () => [] },
    conflictCheck: { findFirst: async () => ({ id: "check", conclusion: "DIFFERENT", hits: [] }) },
    $executeRaw: execute,
    $queryRaw: async (sql: TemplateStringsArray) => {
      const query = sql.join("");
      if (query.includes("to_regclass")) return [{ ready: true }];
      if (query.includes("subjectFingerprint")) return [{ subjectFingerprint: (await intakeState(db, "i")).subjectFingerprint }];
      if (query.includes("MAX(round)")) return [{ round: 1 }];
      if (query.includes("SELECT fingerprint")) return [round];
      return [];
    }
  } as unknown as Prisma.TransactionClient;
  return { db, intake, round, update, execute };
}

describe("收案送审事务", () => {
  it("锁定后按实际客户、对方和案由校验，拒绝时不写入", async () => {
    const { db, intake, update, execute } = fixture();
    intake.client.name = " ";
    intake.parties[0].role = "THIRD_PARTY";
    intake.causeFreeText = "";
    await expect(submitIntakeTx(db, "u", "i", " ")).rejects.toThrow(/所案号.*案由.*客户.*对方当事人/);
    expect(update).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("固定送审所案号，转案时复核号码和快照指纹", async () => {
    const { db, round, update } = fixture();
    await submitIntakeTx(db, "u", "i", " 本所001 ");
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "PENDING_CONFIRMATION" }) }));
    expect(round.firmCaseNo).toBe("本所001");
    await expect(assertIntakeConvertible(db, "i")).resolves.toBe("本所001");
    round.firmCaseNo = "本所002";
    await expect(assertIntakeConvertible(db, "i")).rejects.toThrow("送审内容已变化");
  });

  it("存量无所案号的送审轮次仍按原指纹核验", async () => {
    const { db, round } = fixture();
    round.fingerprint = (await intakeState(db, "i")).fingerprint;
    await expect(assertIntakeConvertible(db, "i")).resolves.toBeNull();
  });
});
