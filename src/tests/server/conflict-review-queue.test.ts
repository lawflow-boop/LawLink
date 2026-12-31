// @vitest-environment node
/**
 * 冲突放行待复核队列（2026-12-24）：律所指定的复核人在「冲突预检」页集中处理全所未处理的高风险命中。
 * 只收录「当前有效」检索记录上的未处理命中；承办人本人不能签核（超级管理员可自签并标 selfSign）；证件号脱敏；查看即留痕。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { docRow, hitRow, intakeRow, makeWaiverDb, matterRow, userRow, waiverRow } from "./helpers/waiver-db";

const { intakeState, intakeWorkflowReady, matterReviewState, audit } = vi.hoisted(() => ({
  intakeState: vi.fn(),
  intakeWorkflowReady: vi.fn(),
  matterReviewState: vi.fn(),
  audit: vi.fn()
}));
vi.mock("@/server/intakes/workflow", () => ({ intakeState, intakeWorkflowReady }));
vi.mock("@/server/conflicts/matter-review", () => ({ matterReviewState }));
vi.mock("@/server/audit", () => ({ audit }));
import { readConflictReviewQueue } from "@/server/conflicts/review-queue";

const ADMIN = "cadmin0001";
const REVIEWER = "creviewer1";
const LAWYER = "clawyer001";
const INTAKE = "cintake001";
const MATTER = "cmatter001";
const CHECK = "ccheck0001";
const NOW = new Date("2026-12-24T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

type CheckRow = { id: string; checkedAt: Date; intakeId: string | null; matterId: string | null; subjectFingerprint: string | null; queryPayload: unknown };
let checks: CheckRow[];
let ctx: ReturnType<typeof makeWaiverDb>;
let db: ReturnType<typeof makeWaiverDb>["db"] & { $queryRaw:ReturnType<typeof vi.fn>; conflictCheck: { findMany: ReturnType<typeof vi.fn> }; party: { findFirst: ReturnType<typeof vi.fn> } };

const check = (over: Partial<CheckRow> = {}): CheckRow => ({
  id: CHECK,
  checkedAt: new Date("2026-12-24T02:00:00Z"),
  intakeId: INTAKE,
  matterId: null,
  subjectFingerprint: "fp",
  queryPayload: { queries: [{ role: "OPPOSING_PARTY", name: "甲公司", idNumber: "110101199001011234" }] },
  ...over
});

beforeEach(() => {
  vi.resetAllMocks();
  checks = [];
  ctx = makeWaiverDb({
    users: [
      userRow({ id: ADMIN }),
      userRow({ id: REVIEWER, name: "复核人", systemRole: "NONE" }),
      userRow({ id: LAWYER, name: "承办律师", systemRole: "NONE" })
    ],
    reviewers: [REVIEWER],
    documents: [docRow({ id: "cdoc000001", name: "当事人知情同意书.pdf", intakeId: INTAKE, matterId: null })],
    intakes: [intakeRow({ id: INTAKE, ownerUserId: LAWYER, createdById: LAWYER })],
    matters: [matterRow({ id: MATTER, ownerId: LAWYER, registeredById: LAWYER })],
    hits: [hitRow({ id: "chit000001", checkId: CHECK, matchedName: "甲公司", matchedValue: "甲公司" })]
  });
  db = ctx.db as typeof db;
  db.$queryRaw=vi.fn(async()=>checks.filter((c,i)=>checks.findIndex(x=>x.intakeId===c.intakeId&&x.matterId===c.matterId)===i));
  db.conflictCheck = { findMany: vi.fn(async () => checks) };
  db.party = { findFirst: vi.fn(async () => null) };
  intakeWorkflowReady.mockResolvedValue(true);
  intakeState.mockImplementation(async (_db: unknown, id: string) => ({ intake: { id, title: "甲公司与乙公司合同纠纷", status: "INTAKE" }, subjectFingerprint: "fp" }));
  matterReviewState.mockImplementation(async (_db: unknown, id: string) => ({ m: { id, title: "某案件", internalCode: "LL-2026-001", status: "IN_PROGRESS" }, subjectFingerprint: "fp" }));
});

const read = (userId = ADMIN) => readConflictReviewQueue(db as unknown as Prisma.TransactionClient, userId);
/** 复核人读取：队列必须是数组（非复核人才返回 null）。 */
async function readItems(userId = ADMIN) {
  const items = await read(userId);
  if (!items) throw new Error("复核人读取的队列应为数组");
  return items;
}

describe("readConflictReviewQueue", () => {
  it("非复核人返回 null，不查询队列", async () => {
    expect(await read(LAWYER)).toBeNull();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("动态冲突复核未启用时返回空队列", async () => {
    intakeWorkflowReady.mockResolvedValue(false);
    expect(await read()).toEqual([]);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("没有待处理命中时返回空队列且不写审计", async () => {
    checks = [check()];
    ctx.hits[0].severity = "MEDIUM";
    expect(await read()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("先选最新一轮，重检零命中不会复活旧待办",async()=>{
    checks=[check({id:"new"}),check()];
    expect(await readItems()).toEqual([]);
    const sql=db.$queryRaw.mock.calls[0][0].join("");
    expect(sql).toContain("DISTINCT ON");
    expect(sql).toContain('c."checkedAt" DESC,c.id DESC');
    expect(sql).not.toContain("LIMIT 200");
  });

  it("失效项不占有效页数，第 51 项可以访问",async()=>{
    checks=[check({id:"invalid",intakeId:"stale"}),...Array.from({length:51},(_,i)=>check({id:"q"+i,intakeId:"i"+i}))];
    ctx.hits.push(...checks.slice(1).map((c,i)=>hitRow({id:"h"+i,checkId:c.id})));
    const page=await readConflictReviewQueue(db as unknown as Prisma.TransactionClient,ADMIN,{skip:50,take:51});
    expect(page?.map(x=>x.checkId)).toEqual(["q50"]);
  });

  it("收案：收录当前有效检索的未处理命中，附承办人、材料、脱敏证件与审计", async () => {
    checks = [check()];
    db.party.findFirst.mockResolvedValue({ idNumber: null, enterpriseSocialCode: "91310000MA1FL8X92K" });
    const [item] = await readItems();
    expect(item).toMatchObject({
      kind: "INTAKE", id: INTAKE, title: "甲公司与乙公司合同纠纷", code: null, status: "INTAKE", href: `/intakes/${INTAKE}`, checkId: CHECK,
      handlerNames: ["承办律师"], canSign: true, cannotSignReason: null, selfSign: false
    });
    expect(item.pendingHits).toEqual([{
      id: "chit000001", matchedName: "甲公司", reason: hitRow().reason, severity: "HIGH", identityConfirmed: false,
      waiverPolicy: "WAIVABLE", requiresBilateralConsent: false,
      queryIdMasked: "1101********1234", targetIdMasked: "9131********X92K"
    }]);
    expect(item.documents).toEqual([{ id: "cdoc000001", name: "当事人知情同意书.pdf" }]);
    expect(item.waivers).toEqual([]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ userId: ADMIN, action: "CONFLICT_REVIEW_QUEUE_VIEW", detail: { count: 1, intakeCount: 1, matterCount: 0 } }));
  });

  it("承办人本人（被指定的复核人）：不能签核，给出原因", async () => {
    checks = [check()];
    ctx.intakes[0].ownerUserId = REVIEWER;
    const [item] = await readItems(REVIEWER);
    expect(item.canSign).toBe(false);
    expect(item.cannotSignReason).toContain("你是本案承办人，不能自行签核利益冲突放行");
    expect(item.selfSign).toBe(true);
  });

  it("承办人本人是超级管理员：可自签，标 selfSign", async () => {
    checks = [check()];
    ctx.intakes[0].ownerUserId = ADMIN;
    const [item] = await readItems();
    expect(item.canSign).toBe(true);
    expect(item.cannotSignReason).toBeNull();
    expect(item.selfSign).toBe(true);
  });

  it("收案主体或范围已变化（指纹不一致）→ 不收录，须先由承办人重新检索", async () => {
    checks = [check({ subjectFingerprint: "fp-old" })];
    expect(await read()).toEqual([]);
  });

  it("同一收案多次检索只取最新一次", async () => {
    checks = [
      check({ id: "ccheck0002", checkedAt: new Date("2026-12-24T03:00:00Z") }),
      check({ id: "ccheck0001", checkedAt: new Date("2026-12-24T02:00:00Z") })
    ];
    // 两次检索各有自己的命中
    ctx.hits.push(hitRow({ id: "chit000002", checkId: "ccheck0002", matchedName: "甲公司", matchedValue: "甲公司" }));
    const items = await readItems();
    expect(items).toHaveLength(1);
    expect(items[0].checkId).toBe("ccheck0002");
  });

  it("命中已由有效认定或书面豁免覆盖 → 不收录", async () => {
    checks = [check()];
    ctx.waivers.push(waiverRow({ kind: "NOT_SAME_SUBJECT", hitId: "chit000001", documentId: null, approverId: ADMIN }));
    expect(await read()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("案件：收录未归档案件当前有效检索的未处理命中", async () => {
    checks = [check({ intakeId: null, matterId: MATTER })];
    const [item] = await readItems();
    expect(item).toMatchObject({ kind: "MATTER", id: MATTER, title: "某案件", code: "LL-2026-001", href: `/matters/${MATTER}`, handlerNames: ["承办律师"], canSign: true, selfSign: false });
    expect(matterReviewState).toHaveBeenCalledWith(expect.anything(), MATTER);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ detail: { count: 1, intakeCount: 0, matterCount: 1 } }));
  });

  it("受限命中不附带案件主键或证件，受限案件仍可就地复核且无详情链接", async () => {
    checks = [check({ intakeId: null, matterId: MATTER })];
    matterReviewState.mockResolvedValue({ m: { id: MATTER, title: "在办案", internalCode: "LL-02",
      teamAccessRestricted: true, status: "IN_PROGRESS" }, subjectFingerprint: "fp" });
    ctx.hits[0].targetId = "restricted-other";
    ctx.matters.push(matterRow({ id: "restricted-other", title: "历史案", internalCode: "LL-01", teamAccessRestricted: true }));
    const [item] = await readItems();
    expect(item).toMatchObject({ title: "【受限】在办案", id: null, href: null, checkId: CHECK, canSign: true });
    expect(item.pendingHits[0].reason).toContain("【受限】LL-01 历史案");
    expect(db.party.findFirst).not.toHaveBeenCalled();
    expect(JSON.stringify(item)).not.toContain(MATTER);
    expect(JSON.stringify(item)).not.toContain("restricted-other");
  });

  it("案件主体或范围已变化 → 不收录", async () => {
    checks = [check({ intakeId: null, matterId: MATTER, subjectFingerprint: "fp-old" })];
    expect(await read()).toEqual([]);
  });

  it("命中案件已结案或归档满一年 → 不收录", async () => {
    checks = [check()];
    ctx.matters[0].status = "CLOSED";
    ctx.matters[0].closedAt = new Date(NOW.getTime() - 400 * DAY);
    expect(await read()).toEqual([]);
  });

  it("证件一致的命中与本所成员命中不展示命中方证件", async () => {
    checks = [check()];
    ctx.hits[0].matchedField = "idNumber";
    ctx.hits[0].matchedValue = "110101199001011234";
    ctx.hits.push(hitRow({ id: "chit000002", checkId: CHECK, targetType: "User", targetId: "cuser00009", matchedName: "王律师", matchedField: "idNumber", matchedValue: "110101199001011234", severity: "BLOCKING" }));
    const [item] = await readItems();
    expect(item.pendingHits.map((h) => [h.id, h.identityConfirmed, h.targetIdMasked])).toEqual([
      ["chit000001", true, null],
      ["chit000002", true, null]
    ]);
    expect(db.party.findFirst).not.toHaveBeenCalled();
  });

  it("委托方命中来自客户档案时读取客户证件（解密后脱敏）", async () => {
    checks = [check()];
    ctx.matters[0].primaryClient = { name: "甲公司", idNumber: "310101199202024321" };
    const [item] = await readItems();
    expect(item.pendingHits[0].targetIdMasked).toBe("3101********4321");
  });

  it("命中方未登记证件 → 展示为未登记", async () => {
    checks = [check()];
    const [item] = await readItems();
    expect(item.pendingHits[0]).toMatchObject({ queryIdMasked: "1101********1234", targetIdMasked: null });
  });
});
