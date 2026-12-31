// @vitest-environment node
/**
 * 2026-12-24 审计修复：豁免带入与失效可见性。
 *   1. 承接收案时案件动态复核的检索记录带入收案检索已签核的豁免——否则该记录有 HIGH/BLOCKING
 *      命中却无豁免，承接门禁（新增程序/委托合同/补充协议）立即锁死且案件页无入口签核。
 *   2. readMatterReview 给出 waiverGate：结论已通过但豁免失效（复核人停用/撤权、附件被删）时
 *      卡片须可见，否则拦截无出口。
 *   3. readWaiverViews 逐份标注有效性，与门禁同口径。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const MATTER = "cmatter001";
const CHECK = "ccheck0001";
const INTAKE_CHECK = "ccheck0002";
const U1 = "cuser00001";
const PARTNER = "cpartner01";
const DOC = "cdoc000001";
const SIGNED_AT = new Date("2026-12-24T01:00:00Z");

const { db, resolveRoleUser, runConflictCheck, matchFirmMembers, auditTx } = vi.hoisted(() => ({
  db: {
    matter: { findUniqueOrThrow: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    conflictCheck: { create: vi.fn(), findMany: vi.fn() },
    conflictHit: { findMany: vi.fn() },
    systemSetting: { findUnique: vi.fn() },
    conflictWaiver: { findMany: vi.fn(), createMany: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    document: { findFirst: vi.fn(), findMany: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn()
  },
  resolveRoleUser: vi.fn(),
  runConflictCheck: vi.fn(),
  matchFirmMembers: vi.fn(),
  auditTx: vi.fn()
}));
vi.mock("@/lib/permissions", () => ({ matterAssociationFilter: () => ({}) }));
vi.mock("@/lib/approvals/intake-detail", () => ({
  buildIntakeConflictQueries: () => [{ role: "CLIENT_PARTY", name: "甲" }],
  readConflictPayload: (p: unknown) => p
}));
vi.mock("@/lib/clients/id-number-crypto", () => ({ decryptIdNumber: (x: unknown) => x }));
vi.mock("@/server/intakes/workflow", () => ({ currentActor: vi.fn(), fingerprint: () => "fp", intakeWorkflowReady: async () => true }));
vi.mock("@/server/conflicts/algorithm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/conflicts/algorithm")>();
  return { ...actual, runConflictCheck };
});
vi.mock("@/server/conflicts/firm-members", () => ({ matchFirmMembers }));
vi.mock("@/lib/roles/service", () => ({ resolveRoleUser }));
vi.mock("@/server/audit", () => ({ auditTx }));
import { recordMatterReviewTx, readMatterReview } from "@/server/conflicts/matter-review";
import { readWaiverViews } from "@/server/conflicts/waiver-core";

const blockingHit = { id: "hit1", hitType: "HISTORICAL_PARTY", targetType: "Matter", targetId: "cmatter009", matchedName: "甲", matchedField: "name", matchedValue: "甲", matchedRatio: 1, severity: "BLOCKING", reason: "历史案件当事人命中" };
const waiverRow = { id: "cwaiver001", approverId: PARTNER, documentId: DOC, reason: "已披露并取得书面知情同意", createdAt: SIGNED_AT };

function checkRow(hits: unknown[]) {
  return {
    id: CHECK, checkedAt: new Date("2026-12-24T02:00:00Z"), conclusion: "DIFFERENT", note: "承接收案审批已复核", decidedBy: { name: "审批人" },
    decidedAt: new Date("2026-12-24T02:00:00Z"), queryPayload: { queries: [], clientOwnershipNotes: [], firmMemberNotes: [] }, hits
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  db.matter.findUniqueOrThrow.mockResolvedValue({ category: "CIVIL_COMMERCIAL", serviceScope: null, intakeId: "cintake001", parties: [], primaryClient: { name: "甲" }, procedures: [] });
  db.matter.count.mockResolvedValue(1);
  // matterReviewState 先查 BillingProcedureScope（[]），随后查最新 ConflictCheck 行
  db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValue([{ id: CHECK, subjectFingerprint: "fp" }]);
  db.$executeRaw.mockResolvedValue(1);
  db.conflictCheck.create.mockResolvedValue({ id: CHECK });
  db.conflictWaiver.createMany.mockResolvedValue({ count: 1 });
  runConflictCheck.mockResolvedValue({ hits: [blockingHit], clientOwnershipNotes: [] });
  matchFirmMembers.mockResolvedValue({ hits: [], notes: [] });
  resolveRoleUser.mockResolvedValue({ role: "PRINCIPAL_LAWYER", enabled: true });
  db.user.findUnique.mockResolvedValue({ active: true, systemRole: "SUPER_ADMIN" });
  db.systemSetting.findUnique.mockResolvedValue(null);
  db.matter.findMany.mockResolvedValue([]);
  db.conflictHit.findMany.mockResolvedValue([blockingHit]);
  db.user.findMany.mockResolvedValue([{ id: PARTNER, name: "张合伙人" }]);
  db.document.findMany.mockResolvedValue([{ id: DOC, name: "当事人知情同意书.pdf" }]);
  db.document.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }));
});

describe("承接收案带入豁免", () => {
  it("案件复核记录带入收案检索已签核的豁免（同复核人、附件、理由与签核时间）并留痕", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow]);
    const res = await recordMatterReviewTx(db as never, U1, MATTER, "承接收案审批已复核的主体与范围。", INTAKE_CHECK);
    expect(res).toEqual({ id: CHECK });
    expect(db.conflictWaiver.findMany.mock.calls[0][0]).toMatchObject({ where: { checkId: INTAKE_CHECK } });
    expect(db.conflictWaiver.createMany.mock.calls[0][0].data).toEqual([
      { checkId: CHECK, kind: "WAIVER", hitId: null, approverId: PARTNER, documentId: DOC, reason: "已披露并取得书面知情同意", createdAt: SIGNED_AT }
    ]);
    expect(auditTx.mock.calls[0][1]).toMatchObject({ action: "MATTER_CONFLICT_RUN", detail: expect.objectContaining({ inherited: true, inheritedWaiverCount: 1 }) });
  });

  it("收案检索没有豁免时不写任何豁免（不凭空造记录）", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([]);
    await recordMatterReviewTx(db as never, U1, MATTER, "承接收案审批已复核的主体与范围。", INTAKE_CHECK);
    expect(db.conflictWaiver.createMany).not.toHaveBeenCalled();
    expect(auditTx.mock.calls[0][1]).toMatchObject({ detail: expect.objectContaining({ inheritedWaiverCount: 0 }) });
  });

  it("「非同一主体」认定按命中身份映射到新检索的命中后带入", async () => {
    const decision = { id: "cwaiver002", approverId: PARTNER, documentId: null, kind: "NOT_SAME_SUBJECT", hitId: "hit-old", reason: "双方证件号不同", createdAt: SIGNED_AT };
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow, decision]);
    const fromHit = { id: "hit-old", targetId: "cmatter009", matchedField: "name", matchedValue: "甲", matchedName: "甲" };
    const toHit = { ...fromHit, id: "hit-new" };
    db.conflictHit.findMany.mockImplementation(({ where }: { where: { id?: { in: string[] }; checkId?: string } }) =>
      Promise.resolve(where.id?.in ? [fromHit] : [toHit, { ...fromHit, id: "hit-other", matchedName: "乙", matchedValue: "乙" }]));
    await recordMatterReviewTx(db as never, U1, MATTER, "承接收案审批已复核的主体与范围。", INTAKE_CHECK);
    expect(db.conflictWaiver.createMany.mock.calls[0][0].data).toEqual([
      { checkId: CHECK, kind: "WAIVER", hitId: null, approverId: PARTNER, documentId: DOC, reason: "已披露并取得书面知情同意", createdAt: SIGNED_AT },
      { checkId: CHECK, kind: "NOT_SAME_SUBJECT", hitId: "hit-new", approverId: PARTNER, documentId: null, reason: "双方证件号不同", createdAt: SIGNED_AT }
    ]);
    expect(auditTx.mock.calls[0][1]).toMatchObject({ detail: expect.objectContaining({ inheritedWaiverCount: 2 }) });
  });

  it("认定映射不到新命中、或新命中已变为证件一致 → 不带入（门禁会要求重新处理）", async () => {
    const decision = { id: "cwaiver002", approverId: PARTNER, documentId: null, kind: "NOT_SAME_SUBJECT", hitId: "hit-old", reason: "双方证件号不同", createdAt: SIGNED_AT };
    db.conflictWaiver.findMany.mockResolvedValue([decision]);
    const fromHit = { id: "hit-old", targetId: "cmatter009", matchedField: "name", matchedValue: "甲", matchedName: "甲" };
    db.conflictHit.findMany.mockImplementation(({ where }: { where: { id?: { in: string[] }; checkId?: string } }) =>
      Promise.resolve(where.id?.in ? [fromHit] : [{ ...fromHit, id: "hit-new", matchedField: "idNumber" }]));
    await recordMatterReviewTx(db as never, U1, MATTER, "承接收案审批已复核的主体与范围。", INTAKE_CHECK);
    expect(db.conflictWaiver.createMany).not.toHaveBeenCalled();
  });

  it("非承接场景（律师手动重新检索）不带入任何豁免", async () => {
    await recordMatterReviewTx(db as never, U1, MATTER);
    expect(db.conflictWaiver.findMany).not.toHaveBeenCalled();
    expect(db.conflictWaiver.createMany).not.toHaveBeenCalled();
  });
});

describe("readMatterReview 豁免门禁可见性", () => {
  it("结论已通过但无豁免且有高风险命中 → needsReview=false、waiverGate=true", async () => {
    db.conflictCheck.findMany.mockResolvedValue([checkRow([blockingHit])]);
    db.conflictWaiver.findMany.mockResolvedValue([]);
    const data = await readMatterReview(db as never, MATTER);
    expect(data?.needsReview).toBe(false);
    expect(data?.waiverGate).toBe(true);
    expect(data?.checks[0].hasHighRisk).toBe(true);
  });

  it("动态复核的命中列表和待签核列表均标记受限且不暴露主键", async () => {
    db.conflictCheck.findMany.mockResolvedValue([checkRow([blockingHit])]);
    db.conflictWaiver.findMany.mockResolvedValue([]);
    db.matter.findMany.mockResolvedValue([{ id: blockingHit.targetId, title: "历史案", internalCode: "LL-01", teamAccessRestricted: true }]);
    const data = await readMatterReview(db as never, MATTER);
    expect(data?.checks[0].hits[0].reason).toContain("【受限】LL-01 历史案");
    expect(data?.checks[0].pendingHits[0].reason).toContain("【受限】LL-01 历史案");
    expect(JSON.stringify(data)).not.toContain(blockingHit.targetId);
  });

  it("有效豁免在卷 → waiverGate=false", async () => {
    db.conflictCheck.findMany.mockResolvedValue([checkRow([blockingHit])]);
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow]);
    const data = await readMatterReview(db as never, MATTER);
    expect(data?.waiverGate).toBe(false);
    expect(data?.checks[0].waivers[0]).toMatchObject({ approverName: "张合伙人", documentName: "当事人知情同意书.pdf", valid: true, invalidReason: null });
  });

  it("豁免附件已被删除 → 逐份标失效并触发 waiverGate", async () => {
    db.conflictCheck.findMany.mockResolvedValue([checkRow([blockingHit])]);
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow]);
    db.document.findFirst.mockResolvedValue(null);
    const data = await readMatterReview(db as never, MATTER);
    expect(data?.waiverGate).toBe(true);
    expect(data?.checks[0].waivers[0]).toMatchObject({ valid: false, invalidReason: "书面豁免附件已删除" });
  });

  it("已通过后风险升高，提示重新检索且不沿用历史签核", async () => {
    db.conflictCheck.findMany.mockResolvedValue([checkRow([{ ...blockingHit, severity: "LOW" }])]);
    db.conflictWaiver.findMany.mockResolvedValue([]);
    db.conflictHit.findMany.mockResolvedValue([]);
    const data = await readMatterReview(db as never, MATTER);
    expect(data).toMatchObject({ changedRisk: true, needsReview: true, waiverGate: false });
    expect(auditTx).not.toHaveBeenCalled();
  });

  it("无高风险命中不要求豁免 → waiverGate=false", async () => {
    runConflictCheck.mockResolvedValue({ hits: [{ ...blockingHit, severity: "LOW" }], clientOwnershipNotes: [] });
    db.conflictCheck.findMany.mockResolvedValue([checkRow([{ ...blockingHit, severity: "LOW" }])]);
    db.conflictWaiver.findMany.mockResolvedValue([]);
    // 门禁只取 HIGH/BLOCKING 命中
    db.conflictHit.findMany.mockResolvedValue([]);
    const data = await readMatterReview(db as never, MATTER);
    expect(data?.needsReview).toBe(false);
    expect(data?.waiverGate).toBe(false);
  });

  it("主体已变化（待复核）时不以失效豁免再报 waiverGate——先重新检索", async () => {
    db.$queryRaw.mockReset();
    db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValue([{ id: CHECK, subjectFingerprint: "fp-old" }]);
    db.conflictCheck.findMany.mockResolvedValue([checkRow([blockingHit])]);
    db.conflictWaiver.findMany.mockResolvedValue([]);
    const data = await readMatterReview(db as never, MATTER);
    expect(data?.needsReview).toBe(true);
    expect(data?.waiverGate).toBe(false);
  });
});

describe("readWaiverViews 有效性标注", () => {
  it("复核人已停用 → 标失效并给出原因", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow]);
    db.user.findUnique.mockResolvedValue({ active: false, systemRole: "SUPER_ADMIN" });
    const [view] = await readWaiverViews(db as never, CHECK);
    expect(view).toMatchObject({ valid: false, invalidReason: "复核人已停用" });
  });

  it("复核人已被移出指定名单 → 标失效", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow]);
    db.user.findUnique.mockResolvedValue({ active: true, systemRole: "NONE" });
    const [view] = await readWaiverViews(db as never, CHECK);
    expect(view).toMatchObject({ valid: false, invalidReason: "复核人已无放行复核资格" });
  });

  it("同一复核人的多份豁免只复核一次资格", async () => {
    db.conflictWaiver.findMany.mockResolvedValue([waiverRow, { ...waiverRow, id: "cwaiver002", documentId: "cdoc000002" }]);
    const views = await readWaiverViews(db as never, CHECK);
    expect(views.map((v) => v.valid)).toEqual([true, true]);
    expect(db.user.findUnique).toHaveBeenCalledTimes(1);
    expect(db.document.findFirst).toHaveBeenCalledTimes(2);
  });
});
