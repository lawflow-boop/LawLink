import { beforeEach, describe, expect, it, vi } from "vitest";
const { run, create, matchMembers } = vi.hoisted(() => ({ run: vi.fn(), create: vi.fn(), matchMembers: vi.fn() }));
const { findUnique, intakeFindFirst } = vi.hoisted(() => ({ findUnique: vi.fn(), intakeFindFirst: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { conflictCheck: { findUnique }, intake: { findFirst: intakeFindFirst } } }));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({ user: { id: "test-user", role: "LAWYER" } }) }));
vi.mock("@/lib/approvals/service", () => ({ approvalTransaction: async (fn:(db:unknown)=>unknown) => fn({conflictCheck:{create}}) }));
vi.mock("@/server/intakes/workflow", () => ({ currentActor:vi.fn(),intakeWorkflowReady:async()=>false }));
vi.mock("@/lib/roles/service", () => ({ roleMutation: async (_user: unknown, _permission: unknown, fn: (db: unknown) => unknown) => fn({ conflictCheck: { create } }) }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// 保留真实 conflictHitKey / dedupAndSortHits（成员命中合并依赖），仅 mock runConflictCheck
vi.mock("@/server/conflicts/algorithm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/conflicts/algorithm")>();
  return { ...actual, runConflictCheck: run };
});
// 所内成员（P0）独立模块：默认空命中空提示；证件级 BLOCKING 用例单独覆写
vi.mock("@/server/conflicts/firm-members", () => ({ matchFirmMembers: matchMembers }));
import { runCheckAndSave, setConflictConclusion } from "@/server/conflicts/actions";
import { buildIntakeConflictQueries } from "@/lib/approvals/intake-detail";

beforeEach(() => {
  vi.resetAllMocks();
  run.mockResolvedValue({ hits: [], sameNameClients: [], idMatchedClients: [], clientOwnershipNotes: [] });
  matchMembers.mockResolvedValue({ hits: [], notes: [] });
  create.mockResolvedValue({ id: "check", hits: [] });
  // 收案对象级授权：默认放行（登记人本人可见）
  intakeFindFirst.mockResolvedValue({ id: "cintake000000000000000001" });
});
describe("新收案完整检索条件", () => {
  const intakeId = "cintake000000000000000001";
  it("收案检索缺少身份时阻止检索和保存，不默认当作对方", async () => {
    await expect(runCheckAndSave({ intakeId, queries: [{ name: "测试公司" }] })).rejects.toThrow("收案检索必须包含当事人身份");
    expect(run).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });
  it("自动携带全部当事人身份和企业证件条件，并消除重复委托方", async () => {
    const queries = buildIntakeConflictQueries({
      client: { name: " 测试公司 ", idNumber: "TEST-CODE" },
      parties: [
        { role: "CLIENT_PARTY", name: "测试公司", idNumber: null, enterpriseSocialCode: "TEST-CODE" },
        { role: "CLIENT_PARTY", name: "测试公司", idNumber: null },
        { role: "CO_LITIGANT", name: "共同诉讼人", idNumber: null },
        { role: "THIRD_PARTY", name: "第三人", idNumber: "TEST-ID" }
      ]
    });
    expect(queries).toHaveLength(3);
    await runCheckAndSave({ intakeId, queries });
    expect(run.mock.calls[0][0]).toMatchObject([{ role: "CLIENT_PARTY", idNumber: "TEST-CODE" }, { role: "CO_LITIGANT" }, { role: "THIRD_PARTY", idNumber: "TEST-ID" }]);
    expect(create.mock.calls[0][0].data.queryPayload.queries.map((q: { role: string }) => q.role)).toEqual(["CLIENT_PARTY", "CO_LITIGANT", "THIRD_PARTY"]);
  });
  it("独立快捷检索仍允许只输入名称", async () => {
    await expect(runCheckAndSave({ queries: [{ name: "测试公司" }] })).resolves.toMatchObject({ ok: true });
  });
  it("工作区预检不出结论：未命中也保持待定，不自动记为可承办", async () => {
    await runCheckAndSave({ queries: [{ name: "测试公司" }] });
    expect(create.mock.calls[0][0].data).toMatchObject({ conclusion: "PENDING", decidedById: null, note: null });
    expect(run.mock.calls[0][1]).toMatchObject({ excludeIntakeId: undefined });
  });
  it("收案正式检索未命中仍自动给出未命中结论，并排除收案自身", async () => {
    await runCheckAndSave({ intakeId, queries: [{ role: "OPPOSING_PARTY", name: "测试公司" }] });
    expect(create.mock.calls[0][0].data.conclusion).toBe("DIFFERENT");
    expect(run.mock.calls[0][1]).toMatchObject({ excludeIntakeId: intakeId });
  });
  it("本所成员证件级 BLOCKING 命中使正式检索结论为 PENDING（不再自动 DIFFERENT），并落库为冲突命中", async () => {
    const memberHit = {
      hitType: "FIRM_MEMBER", targetType: "User", targetId: "u1", matchedName: "王律师",
      matchedField: "idNumber", matchedValue: "11010119900101123X", matchedRatio: 1,
      severity: "BLOCKING", reason: "本所成员为当事人（证件级命中），构成不能代理冲突", matterInfo: null
    };
    matchMembers.mockResolvedValue({ hits: [memberHit], notes: [] });
    await runCheckAndSave({ intakeId, queries: [{ role: "OPPOSING_PARTY", name: "某公司", idNumber: "11010119900101123X" }] });
    const data = create.mock.calls[0][0].data;
    expect(data.conclusion).toBe("PENDING");
    expect(data.decidedById).toBeNull();
    expect(data.note).toBeNull();
    expect(data.hits.create).toHaveLength(1);
    expect(data.hits.create[0]).toMatchObject({ hitType: "FIRM_MEMBER", targetType: "User", severity: "BLOCKING" });
  });
  it("本所成员同名命中仅为软提示：不新增冲突命中，正式检索仍自动 DIFFERENT", async () => {
    matchMembers.mockResolvedValue({ hits: [], notes: [{ memberName: "张三", matchedField: "name", queryRole: "OPPOSING_PARTY", note: "同名，请核对" }] });
    await runCheckAndSave({ intakeId, queries: [{ role: "OPPOSING_PARTY", name: "张三" }] });
    const data = create.mock.calls[0][0].data;
    expect(data.conclusion).toBe("DIFFERENT");
    expect(data.hits.create).toHaveLength(0);
    expect(data.queryPayload.firmMemberNotes).toHaveLength(1);
  });
  it("预检记录不能设置检索结论", async () => {
    findUnique.mockResolvedValue({ intakeId: null });
    await expect(setConflictConclusion({ checkId: "ccheck00000000000000000001", conclusion: "DIFFERENT" })).rejects.toThrow("冲突预检仅供了解情况");
  });
  it("不可见收案不能挂正式检索：对象级授权先行，不落检索记录", async () => {
    intakeFindFirst.mockResolvedValue(null);
    await expect(runCheckAndSave({ intakeId, queries: [{ role: "OPPOSING_PARTY", name: "测试公司" }] })).rejects.toThrow("收案不存在或无权访问");
    expect(run).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it("不可见收案的检索结论不能被改写", async () => {
    findUnique.mockResolvedValue({ intakeId: "cintake000000000000000002" });
    intakeFindFirst.mockResolvedValue(null);
    await expect(setConflictConclusion({ checkId: "ccheck00000000000000000001", conclusion: "DIFFERENT" })).rejects.toThrow("收案不存在或无权访问");
  });
});
