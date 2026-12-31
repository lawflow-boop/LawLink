import { beforeEach, describe, expect, it, vi } from "vitest";
process.env.STORAGE_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const { db } = vi.hoisted(() => ({ db: { $queryRaw: vi.fn(async () => []), user: { findUniqueOrThrow: vi.fn(async () => ({id:"u",name:"检索人",active:true,teamMemberships:[]})), findMany: vi.fn(async () => []) }, matter: { findMany: vi.fn() }, conflictCheck: { create: vi.fn() }, party: { findMany: vi.fn() }, client: { findMany: vi.fn() }, intake: { findMany: vi.fn() } } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/approvals/service", () => ({ approvalTransaction: (fn: (tx: typeof db) => Promise<unknown>) => fn(db) }));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({ user: { id: "u", role: "LAWYER" } }) }));
vi.mock("@/server/intakes/workflow", () => ({ currentActor: vi.fn() }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { runCheckAndSave } from "@/server/conflicts/actions";
import { runConflictCheck, conflictHitKey } from "@/server/conflicts/algorithm";

const matter = { id: "test-matter", internalCode: "TEST-001", title: "测试案件", category: "CIVIL_COMMERCIAL", status: "ACTIVE", intakeDate: null, cause: null, causeFreeText: null, owner: null };
beforeEach(() => { vi.resetAllMocks(); db.client.findMany.mockResolvedValue([]); db.intake.findMany.mockResolvedValue([]); db.party.findMany.mockResolvedValue([]); });
describe("具体冲突检索结果保留", () => {
  it("同一案件同时保留同名及多个相似名称，重复匹配仍只留最高提示", async () => {
    db.party.findMany.mockResolvedValueOnce([
      { name: "测试公司", role: "OPPOSING_PARTY", standing: null, matter },
      { name: "测试公司", role: "CLIENT_PARTY", standing: null, matter }
    ]).mockResolvedValueOnce([
      { name: "测试公司甲分公司", role: "CLIENT_PARTY", standing: null, matter },
      { name: "测试公司乙分公司", role: "OPPOSING_PARTY", standing: null, matter }
    ]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "测试公司" }]);
    expect(result.hits.map(hit => hit.matchedName)).toEqual(["测试公司", "测试公司甲分公司", "测试公司乙分公司"]);
    expect(result.hits[0].severity).toBe("BLOCKING");
    expect(new Set(result.hits.map(conflictHitKey)).size).toBe(3);
  });
  it("在办收案的当事人也会命中，只携带收案最小信息并可排除收案自身", async () => {
    const intake = { id: "test-intake", title: "测试收案", status: "PENDING_CONFIRMATION", receivedAt: new Date("2026-09-01T02:00:00Z"), ownerUser: { name: "测试律师" }, createdBy: { name: "登记人" } };
    db.party.findMany
      .mockResolvedValueOnce([]) // 历史案件精确
      .mockResolvedValueOnce([]) // 历史案件相似
      .mockResolvedValueOnce([{ name: "测试公司", idNumber: null, enterpriseSocialCode: "TESTCODE", role: "CLIENT_PARTY", standing: null, intake }]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "测试公司", idNumber: "TESTCODE" }], { excludeIntakeId: "self-intake" });
    expect(result.hits.map(h => [h.targetType, h.matchedField, h.severity])).toEqual([["Intake", "idNumber", "BLOCKING"], ["Intake", "name", "BLOCKING"]]);
    expect(result.hits[0].intakeInfo).toMatchObject({ title: "测试收案", registrantName: "测试律师", partyRole: "CLIENT_PARTY" });
    expect(db.party.findMany.mock.calls[2][0].where.intake).toMatchObject({ id: { not: "self-intake" } });
  });
});

it("受限案件命中仅展示概要和标记，即使是经办人也不给链接或案件主键", async () => {
  const sample = { ...matter, teamAccessRestricted: true, owner: { name: "律师", teamMemberships: [] },
    members: [], procedures: [{ caseNumber: "法院案号" }], primaryClient: { name: "客户" }, clientLinks: [], parties: [],
    notes: "PRIVATE_NOTES", intake: null };
  db.party.findMany.mockResolvedValueOnce([{ name: "测试公司", role: "CLIENT_PARTY", standing: null, matter: sample }]);
  db.matter.findMany.mockResolvedValue([{ id: sample.id,owner:{id:"old",name:"原律师",teamMemberships:[],active:true} }]);
  db.conflictCheck.create.mockImplementation(({ data }) => ({ id: "check", hits: data.hits.create }));
  const result = await runCheckAndSave({ queries: [{ name: "测试公司" }] });
  expect(result.hits[0].matterInfo).toMatchObject({ restricted: true, canViewMatter: false,
    summary: { caseNumbers: ["法院案号"], clients: ["客户"] } });
  expect(result.hits[0].coordinationRequired).toBe(true);
  expect(result.hits[0].matterInfo).not.toHaveProperty("matterId");
  expect(JSON.stringify(result)).not.toContain(sample.id);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_NOTES");
});

it("在先待审以本轮送审时间为准，不以登记日代替",async()=>{
  const d=new Date("2026-12-30T01:20:00Z");
  const intake={id:"prior",title:"先送审",status:"PENDING_CONFIRMATION",receivedAt:new Date("2026-11-01"),
    revisions:[{round:2,submittedAt:d}],ownerUser:{name:"甲律师"},createdBy:{name:"登记人"}};
  db.party.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([
    {id:"a",name:"测试公司",role:"CLIENT_PARTY",intake}
  ]);
  const result=await runConflictCheck([{role:"OPPOSING_PARTY",name:"测试公司"}]);
  expect(result.hits[0]).toMatchObject({severity:"BLOCKING",intakeInfo:{round:2,submittedAt:d}});
  expect(result.hits[0].reason).toContain("2026-12-30 09:20 送审（第2轮）");
  expect(db.party.findMany.mock.calls[2][0].where.intake).toEqual({status:"PENDING_CONFIRMATION"});
  expect(db.client.findMany.mock.calls[0][0].select.intakes.where).toEqual({status:"PENDING_CONFIRMATION"});
});

it.each(["DECLINED","NEEDS_REVISION","VOID","INTAKE"])("排除 %s 的当事人及关联客户",async status=>{
  const intake={id:"other",title:"其他收案",status,client:{name:"测试公司"}};
  db.party.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([
    {id:"a",name:"测试公司",role:"CLIENT_PARTY",intake}
  ]);
  db.intake.findMany.mockResolvedValue([intake]);
  const result=await runConflictCheck([{role:"OPPOSING_PARTY",name:"测试公司"}]);
  expect(result.hits).toEqual([]);
  expect(result.coordination).toEqual([]);
});

it("同名主体按查询行保存各自的风险与目标，不依赖数据库回传顺序",async()=>{
  const match={name:"星河",role:"CLIENT_PARTY",standing:null,matter};
  db.party.findMany.mockImplementation(async ({where})=>where.matter ? [match] : []);
  db.matter.findMany.mockResolvedValue([{id:matter.id,owner:{id:"other",name:"原主办",active:true,teamMemberships:[]}}]);
  db.conflictCheck.create.mockImplementation(({data})=>({id:"check",hits:[...data.hits.create].reverse()}));
  const r=await runCheckAndSave({queries:[{name:"星河",role:"CLIENT_PARTY"},{name:"星河",role:"OPPOSING_PARTY"}]});
  expect(r.hits.map(h=>[h.queryIndex,h.severity])).toEqual([[0,"LOW"],[1,"BLOCKING"]]);
  expect(new Set(r.hits.map(h=>h.targetRef)).size).toBe(1);
});

it("曾用名只对应填写该名称的行，同标题两份收案有独立编号且不返回主键",async()=>{
  db.matter.findMany.mockResolvedValue([]);
  const targets=["private-intake-1","private-intake-2"].map(id=>({id,title:"相同标题",status:"PENDING_CONFIRMATION",
    receivedAt:new Date(),ownerUser:{id:"other",name:"原主办",active:true,teamMemberships:[]},createdBy:null}));
  db.party.findMany.mockImplementation(async ({where})=>where.intake ? targets.map(intake=>({
    id:intake.id+"-p",name:"曾用商号",role:"CLIENT_PARTY",intake
  })):[]);
  db.intake.findMany.mockImplementation(async ({where})=>where.id?.in?targets:[]);
  db.conflictCheck.create.mockImplementation(({data})=>({id:"check",hits:data.hits.create}));
  const r=await runCheckAndSave({queries:[{name:"新商号",role:"CLIENT_PARTY",formerNames:["曾用商号"]},{name:"新商号",role:"OPPOSING_PARTY"}]});
  expect(r.hits.map(h=>h.queryIndex)).toEqual([0,0]);
  expect(new Set(r.hits.map(h=>h.targetRef)).size).toBe(2);
  expect(JSON.stringify(r)).not.toContain("private-intake-");
});
