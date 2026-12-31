// @vitest-environment node
/**
 * P2 分级审批（2026-12-24）：案件动态冲突复核放行门禁集成。
 * decideMatterReviewTx（结论 DIFFERENT）与 assertMatterReviewCurrent（承接前复核）
 * 在 HIGH/BLOCKING 命中时须有有效书面豁免（真实 assertHighRiskWaiverTx）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const MATTER = "cmatter001";
const CHECK = "ccheck0001";
const U1 = "cuser00001";

const { db, resolveRoleUser, runConflictCheck, matchFirmMembers, auditTx } = vi.hoisted(() => ({
  db: {
    matter: { findUniqueOrThrow: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    conflictCheck: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    conflictHit: { findMany: vi.fn() },
    systemSetting: { findUnique: vi.fn() },
    conflictWaiver: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    document: { findFirst: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn()
  },
  resolveRoleUser: vi.fn(),
  runConflictCheck: vi.fn(),
  matchFirmMembers: vi.fn(),
  auditTx: vi.fn()
}));
vi.mock("@/lib/permissions", () => ({ matterAssociationFilter: () => ({}) }));
vi.mock("@/lib/approvals/intake-detail", () => ({ buildIntakeConflictQueries: () => [{ role: "CLIENT_PARTY", name: "甲" }], readConflictPayload: (p: unknown) => p }));
vi.mock("@/lib/clients/id-number-crypto", () => ({ decryptIdNumber: (x: unknown) => x }));
vi.mock("@/server/intakes/workflow", () => ({ currentActor: vi.fn(), fingerprint: () => "fp", intakeWorkflowReady: async () => true }));
vi.mock("@/server/conflicts/algorithm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/conflicts/algorithm")>();
  return { ...actual, runConflictCheck };
});
vi.mock("@/server/conflicts/firm-members", () => ({ matchFirmMembers }));
vi.mock("@/lib/roles/service", () => ({ resolveRoleUser }));
vi.mock("@/server/audit", () => ({ auditTx }));
import { assertMatterReviewCurrent, decideMatterReviewTx } from "@/server/conflicts/matter-review";

const blockingHit = { hitType: "HISTORICAL_PARTY", targetType: "Matter", targetId: "cmatter009", matchedName: "甲", matchedField: "name", matchedValue: "甲", matchedRatio: 1, severity: "BLOCKING", reason: "历史案件当事人命中" };

beforeEach(() => {
  vi.resetAllMocks();
  db.matter.findUniqueOrThrow.mockResolvedValue({ category: "CIVIL_COMMERCIAL", serviceScope: null, intakeId: null, parties: [], primaryClient: { name: "甲" }, procedures: [] });
  db.matter.count.mockResolvedValue(1);
  // matterReviewState 先查 BillingProcedureScope（[]），随后查最新 ConflictCheck 行
  db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValue([{ id: CHECK, subjectFingerprint: "fp" }]);
  db.conflictCheck.findUniqueOrThrow.mockResolvedValue({ id: CHECK, conclusion: "DIFFERENT", hits: [blockingHit] });
  db.conflictCheck.update.mockResolvedValue({ id: CHECK });
  runConflictCheck.mockResolvedValue({ hits: [], clientOwnershipNotes: [] });
  matchFirmMembers.mockResolvedValue({ hits: [], notes: [] });
  resolveRoleUser.mockResolvedValue({ role: "PRINCIPAL_LAWYER", enabled: true });
  db.user.findUnique.mockResolvedValue({ active: true, systemRole: "SUPER_ADMIN" });
  db.systemSetting.findUnique.mockResolvedValue(null);
  db.matter.findMany.mockResolvedValue([]);
  db.conflictHit.findMany.mockResolvedValue([{ ...blockingHit, id: "hit1" }]);
  db.conflictWaiver.findMany.mockResolvedValue([]);
  db.document.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }));
});

describe("assertMatterReviewCurrent 承接前豁免复核", () => {
  it("HIGH/BLOCKING 命中无有效豁免 → 拒绝承接", async () => {
    await expect(assertMatterReviewCurrent(db as never, MATTER)).rejects.toThrow("签核书面豁免");
  });

  it("有有效豁免（合伙人复核 + 书面附件）→ 承接放行", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001" }]);
    await expect(assertMatterReviewCurrent(db as never, MATTER)).resolves.toBeUndefined();
  });

  it("豁免附件已被删除 → 豁免失效，拒绝承接", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001" }]);
    db.document.findFirst.mockResolvedValue(null);
    await expect(assertMatterReviewCurrent(db as never, MATTER)).rejects.toThrow("签核书面豁免");
  });

  it("豁免复核人已被移出指定名单 → 豁免失效，拒绝承接", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001" }]);
    db.user.findUnique.mockResolvedValue({ active: true, systemRole: "NONE" });
    await expect(assertMatterReviewCurrent(db as never, MATTER)).rejects.toThrow("签核书面豁免");
  });
});

describe("decideMatterReviewTx 结论 DIFFERENT 豁免门禁", () => {
  it("HIGH/BLOCKING 命中无豁免 → 拒绝置 DIFFERENT", async () => {
    await expect(decideMatterReviewTx(db as never, U1, MATTER, CHECK, "DIFFERENT", "已披露并取得书面同意")).rejects.toThrow("签核书面豁免");
    expect(db.conflictCheck.update).not.toHaveBeenCalled();
  });

  it("有有效豁免 → 放行置 DIFFERENT 并留痕", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001" }]);
    const res = await decideMatterReviewTx(db as never, U1, MATTER, CHECK, "DIFFERENT", "已披露并取得书面同意");
    expect(res).toEqual({ id: CHECK });
    expect(db.conflictCheck.update.mock.calls[0][0].data.conclusion).toBe("DIFFERENT");
    expect(auditTx).toHaveBeenCalled();
  });

  it("SAME_SUBJECT 结论（非放行）不要求豁免", async () => {
    const res = await decideMatterReviewTx(db as never, U1, MATTER, CHECK, "SAME_SUBJECT", "确认存在冲突，不予承接");
    expect(res).toEqual({ id: CHECK });
    expect(db.conflictWaiver.findMany).not.toHaveBeenCalled();
  });
});