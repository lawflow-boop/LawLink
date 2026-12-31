// @vitest-environment node
/**
 * P2 分级审批（2026-12-24）：setConflictConclusion 放行门禁集成。
 * 结论置 DIFFERENT 时，HIGH/BLOCKING 命中须已被处理（真实 assertHighRiskWaiverTx）：
 * 有效书面豁免，或仅名称命中的「非同一主体」认定；结案 / 归档满一年的案件命中不受限制。
 * 无高风险命中或非 DIFFERENT 结论不要求处理。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CHECK = "ccheck0001";
const INTAKE = "cintake001";
const U1 = "cuser00001";

const { requireSession, prisma, approvalTransaction, resolveRoleUser, roleDb, audit } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: { conflictCheck: { findUnique: vi.fn() }, intake: { findFirst: vi.fn() } },
  approvalTransaction: vi.fn(),
  resolveRoleUser: vi.fn(),
  audit: vi.fn(),
  roleDb: {
    conflictHit: { findMany: vi.fn() },
    matter: { findMany: vi.fn() },
    systemSetting: { findUnique: vi.fn() },
    conflictWaiver: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    document: { findFirst: vi.fn() },
    conflictCheck: { update: vi.fn(), findFirst: vi.fn() },
    $queryRaw: vi.fn()
  }
}));
vi.mock("@/lib/auth/session", () => ({ requireSession }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/approvals/service", () => ({ approvalTransaction }));
vi.mock("@/lib/roles/service", () => ({ resolveRoleUser }));
vi.mock("@/lib/permissions", () => ({ intakeVisibilityFilter: () => ({}), matterAssociationFilter: () => ({}), assertCanReadMatter: vi.fn() }));
vi.mock("@/server/audit", () => ({ audit, auditTx: vi.fn() }));
vi.mock("@/server/intakes/workflow", () => ({ currentActor: vi.fn(), intakeWorkflowReady: async () => false, assertIntakeEditor: vi.fn(), intakeState: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/conflicts/algorithm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/conflicts/algorithm")>();
  return { ...actual, runConflictCheck: vi.fn() };
});
vi.mock("@/server/conflicts/firm-members", () => ({ matchFirmMembers: vi.fn() }));
import { setConflictConclusion } from "@/server/conflicts/actions";

beforeEach(() => {
  vi.resetAllMocks();
  requireSession.mockResolvedValue({ user: { id: U1, role: "LAWYER", rolePermissions: undefined } });
  prisma.conflictCheck.findUnique.mockResolvedValue({ intakeId: INTAKE });
  prisma.intake.findFirst.mockResolvedValue({ id: INTAKE });
  approvalTransaction.mockImplementation(async (fn: (db: unknown) => unknown) => fn(roleDb));
  resolveRoleUser.mockResolvedValue({ role: "PRINCIPAL_LAWYER", enabled: true });
  roleDb.user.findUnique.mockResolvedValue({ active: true, systemRole: "SUPER_ADMIN" });
  roleDb.matter.findMany.mockResolvedValue([]);
  roleDb.systemSetting.findUnique.mockResolvedValue(null);
  roleDb.conflictHit.findMany.mockResolvedValue([]);
  roleDb.conflictCheck.update.mockResolvedValue({ id: CHECK, intake: { id: INTAKE } });
  roleDb.conflictWaiver.findMany.mockResolvedValue([]);
  roleDb.document.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }));
});

describe("setConflictConclusion 放行门禁", () => {
  it("DIFFERENT + HIGH/BLOCKING 命中 + 无豁免 → 拒绝，不写结论", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }, { id: "chit000002", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    await expect(setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "已披露" })).rejects.toThrow("存在高风险或阻塞冲突命中");
    expect(roleDb.conflictCheck.update).not.toHaveBeenCalled();
  });

  it("DIFFERENT + HIGH/BLOCKING 命中 + 有效豁免（合伙人 + 附件）→ 放行写结论", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    roleDb.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001", kind: "WAIVER", hitId: null }]);
    const res = await setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "已披露并取得书面同意" });
    expect(res).toEqual({ ok: true });
    expect(roleDb.conflictCheck.update.mock.calls[0][0].data.conclusion).toBe("DIFFERENT");
  });

  it("DIFFERENT + 无高风险命中 → 无须豁免即放行", async () => {
      const res = await setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT" });
    expect(res).toEqual({ ok: true });
    expect(roleDb.conflictWaiver.findMany).not.toHaveBeenCalled();
  });

  it("DIFFERENT + 仅名称命中已认定为非同一主体 → 放行（无须书面附件）", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    roleDb.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: null, kind: "NOT_SAME_SUBJECT", hitId: "chit000001" }]);
    const res = await setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "已核验非同一主体" });
    expect(res).toEqual({ ok: true });
    expect(roleDb.document.findFirst).not.toHaveBeenCalled();
  });

  it("DIFFERENT + 命中案件已结案满一年 → 不受限制，直接放行", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "BLOCKING", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    roleDb.matter.findMany.mockResolvedValue([{ id: "cmatter001", status: "CLOSED", closedAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000), archivedAt: null }]);
    const res = await setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "原案结案已满一年" });
    expect(res).toEqual({ ok: true });
    expect(roleDb.conflictWaiver.findMany).not.toHaveBeenCalled();
  });

  it("PENDING 结论（非放行）即使有 HIGH 命中也不要求豁免", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }, { id: "chit000002", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }, { id: "chit000003", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    const res = await setConflictConclusion({ checkId: CHECK, conclusion: "PENDING" });
    expect(res).toEqual({ ok: true });
    expect(roleDb.conflictCheck.update.mock.calls[0][0].data.conclusion).toBe("PENDING");
  });

  it("DIFFERENT + 豁免复核人已停用 → 豁免失效，拒绝", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    roleDb.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001", kind: "WAIVER", hitId: null }]);
    roleDb.user.findUnique.mockResolvedValue({ active: false, systemRole: "SUPER_ADMIN" });
    await expect(setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "x" })).rejects.toThrow("签核书面豁免");
    expect(roleDb.conflictCheck.update).not.toHaveBeenCalled();
  });

  it("DIFFERENT + 豁免附件已被删除 → 豁免失效，拒绝", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    roleDb.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: "cdoc000001", kind: "WAIVER", hitId: null }]);
    roleDb.document.findFirst.mockResolvedValue(null);
    await expect(setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "x" })).rejects.toThrow("签核书面豁免");
    expect(roleDb.conflictCheck.update).not.toHaveBeenCalled();
  });

  it("DIFFERENT + 豁免缺书面附件 → 豁免无效，拒绝", async () => {
    roleDb.conflictHit.findMany.mockResolvedValue([{ id: "chit000001", targetType: "Matter", targetId: "cmatter001", severity: "HIGH", matchedField: "name", matchedName: "甲公司", matchedValue: "甲公司", reason: "同名" }]);
    roleDb.conflictWaiver.findMany.mockResolvedValue([{ approverId: "cpartner01", documentId: null }]);
    await expect(setConflictConclusion({ checkId: CHECK, conclusion: "DIFFERENT", note: "x" })).rejects.toThrow("签核书面豁免");
  });
});