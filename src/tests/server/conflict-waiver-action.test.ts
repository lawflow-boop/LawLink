// @vitest-environment node
/**
 * 冲突放行复核 server action（2026-12-24）：
 *   approveConflictWaiver 书面豁免签核；markNotSameSubject 非同一主体认定。
 * 资格＝系统超级管理员 ∪ 律所指定名单；承办人不能自签（超级管理员可自签，审计记 selfSigned）；事务内实时复核；附件 / 命中归属校验；审计留痕。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { docRow, hitRow, intakeRow, makeWaiverDb, matterRow, userRow } from "./helpers/waiver-db";

const CHECK = "ccheck0001";
const CHECK2 = "ccheck0002";
const DOC = "cdoc000001";
const DOC2 = "cdoc000002";
const INTAKE = "cintake001";
const MATTER = "cmatter001";
const ADMIN = "cadmin0001";
const REVIEWER = "creviewer1";
const LAWYER = "clawyer001";
const HIT1 = "chit000001";
const HIT2 = "chit000002";

const { requireSession, prismaRef, approvalTransaction, auditTx } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prismaRef: { current: null as unknown },
  approvalTransaction: vi.fn(),
  auditTx: vi.fn()
}));
vi.mock("@/lib/auth/session", () => ({ requireSession }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_t, key) => (prismaRef.current as Record<string | symbol, unknown>)[key] })
}));
vi.mock("@/lib/approvals/service", () => ({ approvalTransaction }));
vi.mock("@/lib/permissions", () => ({ assertCanReadMatter: vi.fn(), intakeVisibilityFilter: () => ({}), matterAssociationFilter: () => ({}) }));
vi.mock("@/server/audit", () => ({ audit: vi.fn(), auditTx }));
vi.mock("@/server/conflicts/algorithm", () => ({ runConflictCheck: vi.fn(), conflictHitKey: vi.fn(), dedupAndSortHits: vi.fn() }));
vi.mock("@/server/conflicts/firm-members", () => ({ matchFirmMembers: vi.fn() }));
vi.mock("@/server/intakes/workflow", () => ({ currentActor: vi.fn(), intakeWorkflowReady: vi.fn(), assertIntakeEditor: vi.fn(), intakeState: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/conflicts/matter-review",()=>({matterReviewState:vi.fn()}));
import { intakeState } from "@/server/intakes/workflow";
import { matterReviewState } from "@/server/conflicts/matter-review";
import { approveConflictWaiver, markNotSameSubject } from "@/server/conflicts/actions";

const checks: Record<string, { id: string; intakeId: string | null; matterId: string | null }> = {
  [CHECK]: { id: CHECK, intakeId: INTAKE, matterId: null },
  [CHECK2]: { id: CHECK2, intakeId: null, matterId: MATTER }
};

let ctx: ReturnType<typeof makeWaiverDb>;
const latest=vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  ctx = makeWaiverDb({
    users: [
      userRow({ id: ADMIN }),
      userRow({ id: REVIEWER, name: "复核人", systemRole: "NONE" }),
      userRow({ id: LAWYER, name: "承办律师", systemRole: "NONE" })
    ],
    reviewers: [REVIEWER],
    documents: [
      docRow({ id: DOC, intakeId: INTAKE, matterId: null }),
      docRow({ id: DOC2, name: "案件附件.pdf", intakeId: null, matterId: MATTER })
    ],
    intakes: [intakeRow({ id: INTAKE, ownerUserId: LAWYER, createdById: LAWYER })],
    matters: [matterRow({ id: MATTER, ownerId: LAWYER, registeredById: LAWYER })],
    hits: [
      hitRow({ id: HIT1, checkId: CHECK, matchedName: "甲公司", matchedValue: "甲公司" }),
      hitRow({ id: HIT2, checkId: CHECK, matchedName: "乙公司", matchedValue: "乙公司" }),
      hitRow({ id: "chit000003", checkId: CHECK2, targetId:"chistory01" })
    ]
  });
  const db = ctx.db as typeof ctx.db & { conflictCheck: { findFirst:typeof latest; findUnique: ReturnType<typeof vi.fn> } };
  latest.mockImplementation(async ({where})=>({id:where.intakeId?CHECK:CHECK2}));
  db.conflictCheck = { findFirst:latest, findUnique: vi.fn(async ({where}:{where:{id:string}}) =>
    checks[where.id]?{...checks[where.id],subjectFingerprint:"current",conclusion:"PENDING"}:null) };
  vi.mocked(intakeState).mockResolvedValue({intake:{status:"INTAKE"},subjectFingerprint:"current"} as Awaited<ReturnType<typeof intakeState>>);
  vi.mocked(matterReviewState).mockResolvedValue({m:{status:"IN_PROGRESS"},subjectFingerprint:"current"} as Awaited<ReturnType<typeof matterReviewState>>);
  prismaRef.current = db;
  approvalTransaction.mockImplementation(async (fn: (db: unknown) => unknown) => fn(db));
  // 默认以系统超级管理员（本人不是承办人）操作
  requireSession.mockResolvedValue({ user: { id: ADMIN, role: "LAWYER", rolePermissions: undefined } });
});

describe("approveConflictWaiver 资格门禁", () => {
  it("超级管理员签核归属本案的书面附件 → 按命中逐条写豁免并审计 CONFLICT_WAIVER_APPROVE", async () => {
    const res = await approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "已披露冲突并取得书面知情同意" });
    expect(res.ok).toBe(true);
    expect(ctx.waivers).toHaveLength(2);
    expect(ctx.waivers.map((w) => w.hitId)).toEqual([HIT1, HIT2]);
    expect(ctx.waivers[0]).toMatchObject({ checkId: CHECK, kind: "WAIVER", hitId: HIT1, approverId: ADMIN, documentId: DOC, reason: "已披露冲突并取得书面知情同意" });
    expect(auditTx.mock.calls[0][1]).toMatchObject({ action: "CONFLICT_WAIVER_APPROVE", targetType: "ConflictCheck", targetId: CHECK, userId: ADMIN, detail: expect.objectContaining({ selfSigned: false, hitIds: [HIT1, HIT2] }) });
  });

  it("存在多个不同关联案件的高风险命中且未传 hitIds → 拒绝跨主体一签全免", async () => {
    ctx.matters.push(matterRow({ id: "cmatter002", ownerId: LAWYER, registeredById: LAWYER }));
    ctx.hits[1].targetId = "cmatter002";
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "试图一次全免" })).rejects.toThrow("不得跨主体一签全免");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("律所指定复核人 → 可签核（与岗位无关）", async () => {
    requireSession.mockResolvedValue({ user: { id: REVIEWER, role: "ASSISTANT", rolePermissions: undefined } });
    const res = await approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "经复核同意承接" });
    expect(res.ok).toBe(true);
    expect(ctx.waivers[0].approverId).toBe(REVIEWER);
  });

  it("非指定人员（授薪律师）→ 拒绝", async () => {
    requireSession.mockResolvedValue({ user: { id: LAWYER, role: "LAWYER", rolePermissions: undefined } });
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "x" })).rejects.toThrow("无权签核冲突放行");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("取消自签：本案承办人本人是被指定的复核人 → 拒绝", async () => {
    requireSession.mockResolvedValue({ user: { id: REVIEWER, role: "LAWYER", rolePermissions: undefined } });
    ctx.intakes[0].ownerUserId = REVIEWER;
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "x" })).rejects.toThrow("你是本案承办人，不能自行签核利益冲突放行");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("超级管理员承办本案 → 可自签，审计记 selfSigned: true", async () => {
    ctx.intakes[0].ownerUserId = ADMIN;
    const res = await approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "已披露冲突并取得书面知情同意" });
    expect(res.ok).toBe(true);
    expect(ctx.waivers).toHaveLength(2);
    expect(ctx.waivers[0].approverId).toBe(ADMIN);
    expect(auditTx.mock.calls[0][1]).toMatchObject({ action: "CONFLICT_WAIVER_APPROVE", targetId: CHECK, userId: ADMIN, detail: expect.objectContaining({ selfSigned: true }) });
  });

  it("案件成员 / 立案人同样视为承办人：被指定的复核人 → 拒绝", async () => {
    requireSession.mockResolvedValue({ user: { id: REVIEWER, role: "LAWYER", rolePermissions: undefined } });
    ctx.matters[0].members = [{ userId: REVIEWER }];
    await expect(approveConflictWaiver({ checkId: CHECK2, documentId: DOC2, reason: "x" })).rejects.toThrow("你是本案承办人");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("超级管理员为案件成员 → 可自签，审计记 selfSigned: true", async () => {
    ctx.matters[0].members = [{ userId: ADMIN }];
    const res = await approveConflictWaiver({ checkId: CHECK2, documentId: DOC2, reason: "案件动态复核豁免" });
    expect(res.ok).toBe(true);
    expect(auditTx.mock.calls[0][1]).toMatchObject({ action: "CONFLICT_WAIVER_APPROVE", targetId: CHECK2, userId: ADMIN, detail: expect.objectContaining({ selfSigned: true }) });
  });

  it("事务内账号已停用 → 拒绝（实时复核）", async () => {
    ctx.users[0].active = false;
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "x" })).rejects.toThrow("账号已停用");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("事务内已被移出指定名单 → 拒绝（撤权即时生效）", async () => {
    requireSession.mockResolvedValue({ user: { id: REVIEWER, role: "LAWYER", rolePermissions: undefined } });
    ctx.db.systemSetting.findUnique.mockResolvedValueOnce({ key: "conflictReviewerUserIds", value: [REVIEWER] }).mockResolvedValueOnce({ key: "conflictReviewerUserIds", value: [] });
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "x" })).rejects.toThrow("无权签核冲突放行");
    expect(ctx.waivers).toHaveLength(0);
  });
});

describe("approveConflictWaiver 附件与对象校验", () => {
  it("附件不归属本案 → 拒绝", async () => {
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC2, reason: "x" })).rejects.toThrow("须归属本案");
  });

  it("附件已删除 → 拒绝", async () => {
    ctx.documents[0].deletedAt = new Date();
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "x" })).rejects.toThrow("不存在或已删除");
  });

  it("附件不存在 → 拒绝", async () => {
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: "cdoc999999", reason: "x" })).rejects.toThrow("不存在或已删除");
  });

  it("冲突预检（无 intake/matter）→ 拒绝签核", async () => {
    checks[CHECK] = { id: CHECK, intakeId: null, matterId: null };
    try {
      await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "x" })).rejects.toThrow("冲突预检不出结论");
    } finally {
      checks[CHECK] = { id: CHECK, intakeId: INTAKE, matterId: null };
    }
  });

  it("检索记录不存在 → 拒绝", async () => {
    await expect(approveConflictWaiver({ checkId: "ccheck9999", documentId: DOC, reason: "x" })).rejects.toThrow("检索记录不存在");
  });

  it("空理由 → 拒绝", async () => {
    await expect(approveConflictWaiver({ checkId: CHECK, documentId: DOC, reason: "   " })).rejects.toThrow("请填写豁免理由");
  });

  it("案件检索的豁免附件按 matterId 归属校验", async () => {
    const res = await approveConflictWaiver({ checkId: CHECK2, documentId: DOC2, reason: "案件动态复核豁免" });
    expect(res.ok).toBe(true);
    expect(ctx.waivers[0]).toMatchObject({ checkId: CHECK2, documentId: DOC2 });
  });
});

describe("markNotSameSubject 非同一主体认定", () => {
  it("对单条名称命中认定 → 记录认定并审计 CONFLICT_NOT_SAME_SUBJECT_MARK", async () => {
    const res = await markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "双方证件号不同，经核对非同一主体" });
    expect(res).toEqual({ ok: true, count: 1 });
    expect(ctx.waivers[0]).toMatchObject({ checkId: CHECK, kind: "NOT_SAME_SUBJECT", hitId: HIT1, approverId: ADMIN, documentId: null, reason: "双方证件号不同，经核对非同一主体" });
    expect(auditTx.mock.calls[0][1]).toMatchObject({ action: "CONFLICT_NOT_SAME_SUBJECT_MARK", targetId: CHECK, userId: ADMIN, detail: expect.objectContaining({ hitIds: [HIT1], selfSigned: false }) });
  });

  it("同一批认定多条（去重后各记一条）", async () => {
    const res = await markNotSameSubject({ checkId: CHECK, hitIds: [HIT1, HIT2, HIT1], reason: "均为同名不同主体" });
    expect(res).toEqual({ ok: true, count: 2 });
    expect(ctx.waivers.map((w) => w.hitId).sort()).toEqual([HIT1, HIT2]);
  });

  it("证件 / 信用代码一致的命中 → 拒绝", async () => {
    ctx.hits[0].matchedField = "idNumber";
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "x" })).rejects.toThrow("不能认定为非同一主体");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("非高风险命中 → 拒绝", async () => {
    ctx.hits[0].severity = "MEDIUM";
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "x" })).rejects.toThrow("只能对高风险或阻塞命中");
  });

  it("命中不属于本次检索 → 拒绝", async () => {
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: ["chit999999"], reason: "x" })).rejects.toThrow("命中不存在或不属于本次检索");
  });

  it("承办人本人是被指定的复核人 → 拒绝（取消自签）", async () => {
    requireSession.mockResolvedValue({ user: { id: REVIEWER, role: "LAWYER", rolePermissions: undefined } });
    ctx.intakes[0].coUserIds = [REVIEWER];
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "x" })).rejects.toThrow("你是本案承办人");
    expect(ctx.waivers).toHaveLength(0);
  });

  it("超级管理员承办本案 → 可自签认定，审计记 selfSigned: true", async () => {
    ctx.intakes[0].coUserIds = [ADMIN];
    const res = await markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "双方证件号不同，经核对非同一主体" });
    expect(res).toEqual({ ok: true, count: 1 });
    expect(auditTx.mock.calls[0][1]).toMatchObject({ action: "CONFLICT_NOT_SAME_SUBJECT_MARK", targetId: CHECK, userId: ADMIN, detail: expect.objectContaining({ selfSigned: true }) });
  });

  it("非指定人员 → 拒绝", async () => {
    requireSession.mockResolvedValue({ user: { id: LAWYER, role: "LAWYER", rolePermissions: undefined } });
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "x" })).rejects.toThrow("无权签核冲突放行");
  });

  it("疑似同案 CONDITIONAL_VERIFY 命中未勾选排除声明 → 拒绝；勾选声明后可认定并落库标记", async () => {
    ctx.hits[0].reason = "与案件「M-01」的委托方一致（疑似同一案件）";
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "核对案号不同" })).rejects.toThrow("疑似同一案件");
    expect(ctx.waivers).toHaveLength(0);
    const res = await markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "核对案号不同，非同一案件", verifiedSeparateMatter: true });
    expect(res).toEqual({ ok: true, count: 1 });
    expect(ctx.waivers[0]).toMatchObject({ kind: "NOT_SAME_SUBJECT", hitId: HIT1, verifiedSeparateMatter: true });
  });

  it("已被有效认定覆盖的命中不重复登记", async () => {
    ctx.waivers.push({ id: "cwaiver900", checkId: CHECK, kind: "NOT_SAME_SUBJECT", hitId: HIT1, approverId: ADMIN, documentId: null, reason: "已认定", createdAt: new Date() });
    const res = await markNotSameSubject({ checkId: CHECK, hitIds: [HIT1, HIT2], reason: "补认定另一条" });
    expect(res).toEqual({ ok: true, count: 1 });
    expect(ctx.waivers.filter((w) => w.hitId === HIT1)).toHaveLength(1);
  });

  it("命中案件已结案或归档满一年 → 无须认定", async () => {
    ctx.matters[0].status = "CLOSED";
    ctx.matters[0].closedAt = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "x" })).rejects.toThrow("不受原案件限制，无须认定");
  });

  it("空依据 → 拒绝", async () => {
    await expect(markNotSameSubject({ checkId: CHECK, hitIds: [HIT1], reason: "   " })).rejects.toThrow("请填写认定依据");
  });
});

describe("放行以事务中的最新有效检索为准",()=>{
  it.each(["重检","指纹变化","拒绝收案"])("%s 后旧页面不能认定或豁免",async reason=>{
    if(reason==="重检") latest.mockResolvedValue({id:"cnewcheck"});
    else vi.mocked(intakeState).mockResolvedValue({intake:{status:reason==="拒绝收案"?"DECLINED":"INTAKE"},
      subjectFingerprint:reason==="指纹变化"?"new":"current"} as Awaited<ReturnType<typeof intakeState>>);
    await expect(markNotSameSubject({checkId:CHECK,hitIds:[HIT1],reason:"核对"})).resolves.toMatchObject({ok:false,message:expect.stringContaining("检索已失效")});
    await expect(approveConflictWaiver({checkId:CHECK,documentId:DOC,reason:"核对"})).resolves.toMatchObject({ok:false,message:expect.stringContaining("检索已失效")});
    expect(ctx.waivers).toHaveLength(0);
    expect(auditTx).not.toHaveBeenCalled();
  });
  it.each(["CLOSED","ARCHIVED"])("案件 %s 后禁止旧记录签核",async status=>{
    vi.mocked(matterReviewState).mockResolvedValue({m:{status},subjectFingerprint:"current"} as Awaited<ReturnType<typeof matterReviewState>>);
    await expect(approveConflictWaiver({checkId:CHECK2,documentId:DOC2,reason:"核对"})).resolves.toMatchObject({ok:false,message:expect.stringContaining("检索已失效")});
    expect(ctx.waivers).toHaveLength(0);
  });
});
