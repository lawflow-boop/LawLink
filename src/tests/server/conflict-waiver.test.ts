// @vitest-environment node
/**
 * 利益冲突放行复核（2026-12-24 叶森决定）：
 *   - 复核资格＝系统超级管理员 ∪ 律所指定名单（与岗位无关）；承办人不能自签（超级管理员可自签并留痕）。
 *   - 门禁：每条高风险 / 阻塞命中须被有效书面豁免覆盖，或（仅名称命中的）被「非同一主体」认定覆盖；
 *     结案或归档满一年的案件命中不受限制。
 *   - 复核人资格在门禁实时复核（在职 + 仍在名单内），附件须在卷。
 */
import { describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { inheritWaiversTx, assertHighRiskWaiverTx, hasHighRiskHits, readWaiverGate, readWaiverViews } from "@/server/conflicts/waiver-core";
import { assertConflictReviewer, assertMaySignTarget, isConflictReviewer, readHandlerIds, readSignBlock } from "@/server/conflicts/waiver-authority";
import { docRow, hitRow, intakeRow, makeWaiverDb, matterRow, userRow, waiverRow } from "./helpers/waiver-db";

const CHECK = "ccheck0001";
const ADMIN = "cadmin0001";
const REVIEWER = "creviewer1";
const LAWYER = "clawyer001";
const DOC = "cdoc000001";
const NOW = new Date("2026-12-24T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const asTx = (db: unknown) => db as Prisma.TransactionClient;

function dbWith(over: Parameters<typeof makeWaiverDb>[0] = {}) {
  return makeWaiverDb({
    users: [userRow({ id: ADMIN }), userRow({ id: REVIEWER, name: "复核人", systemRole: "NONE" }), userRow({ id: LAWYER, name: "承办律师", systemRole: "NONE" })],
    documents: [docRow()],
    ...over
  });
}

describe("readWaiverGate / assertHighRiskWaiverTx 放行门禁", () => {
  it("无 HIGH/BLOCKING 命中直接放行，不查豁免", async () => {
    const { db } = dbWith({ hits: [hitRow({ severity: "MEDIUM" })] });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
    expect(db.conflictWaiver.findMany).not.toHaveBeenCalled();
    expect(await hasHighRiskHits(asTx(db), CHECK)).toBe(false);
  });

  it("仅名称命中、无处理 → 拒绝，并提示可核验为非同一主体", async () => {
    const { db } = dbWith({ hits: [hitRow(), hitRow({ id: "chit000002", severity: "BLOCKING" })] });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.hits).toHaveLength(2);
    expect(gate.pending.map((h) => h.id)).toEqual(["chit000001", "chit000002"]);
    expect(gate.satisfied).toBe(false);
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("核验为非同一主体的逐条记录认定");
  });

  it("证件 / 信用代码一致的命中未处理 → 拒绝，只能书面豁免", async () => {
    const { db } = dbWith({ hits: [hitRow({ matchedField: "idNumber", matchedValue: "110101199001011234" })] });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.pending[0].identityConfirmed).toBe(true);
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("证件一致，身份已确认");
  });

  it("系统超级管理员签核的有效书面豁免（附件在卷）→ 放行", async () => {
    const { db } = dbWith({ hits: [hitRow()], waivers: [waiverRow({ approverId: ADMIN, documentId: DOC })] });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.pending).toEqual([]);
    expect(gate.satisfied).toBe(true);
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
  });

  it("律所指定复核人签核的有效书面豁免 → 放行", async () => {
    const { db } = dbWith({ hits: [hitRow()], waivers: [waiverRow({ approverId: REVIEWER, documentId: DOC })], reviewers: [REVIEWER] });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
  });

  it("非指定人员签核的豁免不生效（岗位与管理权都不带来资格）", async () => {
    const { db } = dbWith({ hits: [hitRow()], waivers: [waiverRow({ approverId: LAWYER, documentId: DOC })] });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("书面豁免");
    const [view] = await readWaiverViews(asTx(db), CHECK);
    expect(view).toMatchObject({ valid: false, invalidReason: "复核人已无放行复核资格" });
  });

  it("复核人已停用 → 豁免失效（实时复核）", async () => {
    const { db } = dbWith({
      hits: [hitRow()],
      waivers: [waiverRow({ approverId: REVIEWER, documentId: DOC })],
      reviewers: [REVIEWER],
      users: [userRow({ id: REVIEWER, name: "复核人", systemRole: "NONE", active: false })]
    });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("书面豁免");
    const [view] = await readWaiverViews(asTx(db), CHECK);
    expect(view).toMatchObject({ valid: false, invalidReason: "复核人已停用" });
  });

  it("复核人已被移出指定名单 → 豁免失效", async () => {
    const { db } = dbWith({ hits: [hitRow()], waivers: [waiverRow({ approverId: REVIEWER, documentId: DOC })], reviewers: [] });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("书面豁免");
  });

  it("书面附件签核后被删除 → 豁免失效", async () => {
    const { db } = dbWith({
      hits: [hitRow()],
      waivers: [waiverRow({ approverId: ADMIN, documentId: DOC })],
      documents: [docRow({ deletedAt: new Date() })]
    });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("书面豁免");
    expect(db.document.findFirst.mock.calls[0]?.[0]?.where).toMatchObject({ id: DOC, deletedAt: null });
  });

  it("豁免缺书面附件 → 无效", async () => {
    const { db } = dbWith({ hits: [hitRow()], waivers: [waiverRow({ approverId: ADMIN, documentId: null })] });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("书面豁免");
  });

  it("多份豁免中首份无效、次份有效 → 放行", async () => {
    const { db } = dbWith({
      hits: [hitRow()],
      waivers: [waiverRow({ id: "cwaiver001", approverId: ADMIN, documentId: null }), waiverRow({ id: "cwaiver002", approverId: REVIEWER, documentId: DOC })],
      reviewers: [REVIEWER]
    });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
  });
});

describe("非同一主体认定（仅名称命中）", () => {
  it("认定只覆盖其指向的那条命中，其余命中仍须处理", async () => {
    const { db } = dbWith({
      hits: [hitRow({ id: "chit000001" }), hitRow({ id: "chit000002", matchedName: "乙公司", matchedValue: "乙公司" })],
      waivers: [waiverRow({ id: "cwaiver001", kind: "NOT_SAME_SUBJECT", hitId: "chit000001", documentId: null, approverId: ADMIN, reason: "双方证件号不同" })],
      reviewers: []
    });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.hits).toHaveLength(2);
    expect(gate.pending.map((h) => h.id)).toEqual(["chit000002"]);
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).rejects.toThrow("存在高风险或阻塞冲突命中");
  });

  it("全部名称命中均有有效认定 → 放行（无须书面附件）", async () => {
    const { db } = dbWith({
      hits: [hitRow({ id: "chit000001" }), hitRow({ id: "chit000002", matchedName: "乙公司", matchedValue: "乙公司" })],
      waivers: [
        waiverRow({ id: "cwaiver001", kind: "NOT_SAME_SUBJECT", hitId: "chit000001", documentId: null, approverId: ADMIN }),
        waiverRow({ id: "cwaiver002", kind: "NOT_SAME_SUBJECT", hitId: "chit000002", documentId: null, approverId: REVIEWER })
      ],
      reviewers: [REVIEWER]
    });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
    const views = await readWaiverViews(asTx(db), CHECK);
    expect(views.map((v) => [v.kind, v.matchedName, v.valid])).toEqual([
      ["NOT_SAME_SUBJECT", "甲公司", true],
      ["NOT_SAME_SUBJECT", "乙公司", true]
    ]);
  });

  it("证件一致的命中不能被认定为非同一主体", async () => {
    const { db } = dbWith({
      hits: [hitRow({ id: "chit000001", matchedField: "enterpriseSocialCode", matchedValue: "91310000MA1FL8XXXX" })],
      waivers: [waiverRow({ kind: "NOT_SAME_SUBJECT", hitId: "chit000001", documentId: null, approverId: ADMIN })]
    });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.pending.map((h) => h.id)).toEqual(["chit000001"]);
    const [view] = await readWaiverViews(asTx(db), CHECK);
    expect(view).toMatchObject({ valid: false, invalidReason: "该命中证件一致，不能认定为非同一主体" });
  });

  it("认定指向的命中已不存在 → 无效", async () => {
    const { db } = dbWith({ hits: [hitRow({ id: "chit000001" })], waivers: [waiverRow({ kind: "NOT_SAME_SUBJECT", hitId: "chit999999", documentId: null, approverId: ADMIN })] });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.pending.map((h) => h.id)).toEqual(["chit000001"]);
    const [view] = await readWaiverViews(asTx(db), CHECK);
    expect(view).toMatchObject({ valid: false, invalidReason: "认定指向的命中已不存在" });
  });

  it("失去资格的复核人所作的认定不生效", async () => {
    const { db } = dbWith({ hits: [hitRow({ id: "chit000001" })], waivers: [waiverRow({ kind: "NOT_SAME_SUBJECT", hitId: "chit000001", documentId: null, approverId: LAWYER })] });
    const gate = await readWaiverGate(asTx(db), CHECK);
    expect(gate.pending.map((h) => h.id)).toEqual(["chit000001"]);
  });

  it("有效书面豁免覆盖全部命中（含证件一致命中）", async () => {
    const { db } = dbWith({
      hits: [hitRow({ id: "chit000001" }), hitRow({ id: "chit000002", matchedField: "idNumber", matchedValue: "110101199001011234" })],
      waivers: [waiverRow({ approverId: ADMIN, documentId: DOC })]
    });
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
  });
});

describe("回溯窗口：结案或归档满一年的案件命中不受限制", () => {
  it("结案满一年的案件命中不进门禁（仍作提示展示）", async () => {
    const { db } = dbWith({ hits: [hitRow()], matters: [matterRow({ status: "CLOSED", closedAt: daysAgo(366) })] });
    const gate = await readWaiverGate(asTx(db), CHECK, NOW);
    expect(gate.hits).toEqual([]);
    await expect(assertHighRiskWaiverTx(asTx(db), CHECK)).resolves.toBeUndefined();
  });

  it("归档满一年的案件命中不进门禁", async () => {
    const { db } = dbWith({ hits: [hitRow()], matters: [matterRow({ status: "ARCHIVED", archivedAt: daysAgo(400) })] });
    expect((await readWaiverGate(asTx(db), CHECK, NOW)).hits).toEqual([]);
  });

  it("结案未满一年、归档未满一年或日期缺失 → 仍受限制", async () => {
    const cases = [
      matterRow({ status: "CLOSED", closedAt: daysAgo(364) }),
      matterRow({ status: "ARCHIVED", archivedAt: daysAgo(30) }),
      matterRow({ status: "CLOSED", closedAt: null }),
      matterRow({ status: "ACTIVE", closedAt: daysAgo(800) }),
      matterRow({ status: "ARCHIVED", closedAt: daysAgo(100), archivedAt: null })
    ];
    for (const matter of cases) {
      const { db } = dbWith({ hits: [hitRow()], matters: [matter] });
      expect((await readWaiverGate(asTx(db), CHECK, NOW)).pending, JSON.stringify(matter)).toHaveLength(1);
    }
  });

  it("结案与归档取较早满足者：结案已满一年、归档未满一年也不受限制", async () => {
    const { db } = dbWith({ hits: [hitRow()], matters: [matterRow({ status: "ARCHIVED", closedAt: daysAgo(400), archivedAt: daysAgo(10) })] });
    expect((await readWaiverGate(asTx(db), CHECK, NOW)).hits).toEqual([]);
  });

  it("在办收案与本所成员命中不受回溯窗口影响", async () => {
    const { db } = dbWith({
      hits: [
        hitRow({ id: "chit000001", targetType: "Intake", targetId: "cintake009", severity: "BLOCKING" }),
        hitRow({ id: "chit000002", targetType: "User", targetId: "cuser00009", matchedField: "idNumber", severity: "BLOCKING" })
      ],
      intakes: [intakeRow({id:"cintake009",status:"PENDING_CONFIRMATION"})],
      matters: [matterRow({ status: "CLOSED", closedAt: daysAgo(366) })]
    });
    expect((await readWaiverGate(asTx(db), CHECK, NOW)).pending).toHaveLength(2);
  });

  it("门禁只查 HIGH/BLOCKING 命中", async () => {
    const { db } = dbWith({ hits: [hitRow({ severity: "LOW" }), hitRow({ id: "chit000002", severity: "MEDIUM" })] });
    expect(db.conflictHit.findMany).not.toHaveBeenCalled();
    expect((await readWaiverGate(asTx(db), CHECK)).satisfied).toBe(true);
    expect(db.conflictHit.findMany.mock.calls[0]?.[0]?.where).toMatchObject({ checkId: CHECK, severity: { in: ["HIGH", "BLOCKING"] } });
  });
});

describe("冲突放行复核资格（waiver-authority）", () => {
  it("系统超级管理员默认具备，与岗位无关", async () => {
    const { db } = dbWith();
    expect(await isConflictReviewer(asTx(db), ADMIN)).toBe(true);
    await expect(assertConflictReviewer(asTx(db), ADMIN)).resolves.toBeUndefined();
  });

  it("律所指定名单内的人员具备；名单外人员不具备", async () => {
    const { db } = dbWith({ reviewers: [REVIEWER] });
    expect(await isConflictReviewer(asTx(db), REVIEWER)).toBe(true);
    expect(await isConflictReviewer(asTx(db), LAWYER)).toBe(false);
    await expect(assertConflictReviewer(asTx(db), LAWYER)).rejects.toThrow("无权签核冲突放行");
  });

  it("账号停用即失去资格（超级管理员亦然）", async () => {
    const { db } = dbWith({ users: [userRow({ id: ADMIN, active: false })] });
    expect(await isConflictReviewer(asTx(db), ADMIN)).toBe(false);
    await expect(assertConflictReviewer(asTx(db), ADMIN)).rejects.toThrow("账号已停用");
  });

  it("名单配置缺失或不是字符串数组时按空名单处理", async () => {
    const { db } = dbWith();
    db.systemSetting.findUnique.mockResolvedValueOnce({ key: "conflictReviewerUserIds", value: "creviewer1" });
    expect(await isConflictReviewer(asTx(db), REVIEWER)).toBe(false);
    db.systemSetting.findUnique.mockResolvedValueOnce(null);
    expect(await isConflictReviewer(asTx(db), REVIEWER)).toBe(false);
  });

  it("承办人：收案主办、共同承办与登记人；案件主办、立案人与成员", async () => {
    const { db } = dbWith({
      intakes: [intakeRow({ ownerUserId: "cu1", createdById: "cu2", coUserIds: ["cu3", "cu1"] })],
      matters: [matterRow({ id: "cmatter001", ownerId: "cu4", registeredById: "cu5", members: [{ userId: "cu6" }] })]
    });
    expect((await readHandlerIds(asTx(db), { intakeId: "cintake001" })).sort()).toEqual(["cu1", "cu2", "cu3"]);
    expect((await readHandlerIds(asTx(db), { matterId: "cmatter001" })).sort()).toEqual(["cu4", "cu5", "cu6"]);
    expect(await readHandlerIds(asTx(db), {})).toEqual([]);
    expect(await readHandlerIds(asTx(db), { intakeId: "cintake999" })).toEqual([]);
  });

  it("取消自签：承办人本人（被指定的复核人）不能签核本案，其他复核人可以", async () => {
    const { db } = dbWith({ intakes: [intakeRow({ ownerUserId: REVIEWER, createdById: LAWYER })] });
    await expect(assertMaySignTarget(asTx(db), REVIEWER, { intakeId: "cintake001" })).rejects.toThrow("你是本案承办人，不能自行签核利益冲突放行");
    await expect(assertMaySignTarget(asTx(db), ADMIN, { intakeId: "cintake001" })).resolves.toEqual({ selfSign: false });
    expect(await readSignBlock(asTx(db), REVIEWER, { intakeId: "cintake001" })).toEqual({ blocked: true, selfSign: true });
  });

  it("超级管理员承办本案：可自签，返回 selfSign 供审计留痕", async () => {
    const { db } = dbWith({
      intakes: [intakeRow({ ownerUserId: ADMIN, createdById: LAWYER })],
      matters: [matterRow({ id: "cmatter001", ownerId: LAWYER, registeredById: LAWYER, members: [{ userId: ADMIN }, { userId: REVIEWER }] })]
    });
    expect(await readSignBlock(asTx(db), ADMIN, { intakeId: "cintake001" })).toEqual({ blocked: false, selfSign: true });
    expect(await readSignBlock(asTx(db), ADMIN, { matterId: "cmatter001" })).toEqual({ blocked: false, selfSign: true });
    await expect(assertMaySignTarget(asTx(db), ADMIN, { intakeId: "cintake001" })).resolves.toEqual({ selfSign: true });
    await expect(assertMaySignTarget(asTx(db), ADMIN, { matterId: "cmatter001" })).resolves.toEqual({ selfSign: true });
    // 同一案件里的其他承办人（非超级管理员）仍不能自签
    expect(await readSignBlock(asTx(db), REVIEWER, { matterId: "cmatter001" })).toEqual({ blocked: true, selfSign: true });
  });
});

describe("转案复核范围", () => {
  const next = "ccheck0002";
  it("同一命中的非同一主体认定带入排除声明，门禁与展示均有效", async () => {
    const hit = hitRow({ reason: "疑似同一案件" });
    const { db } = dbWith({
      hits: [hit, { ...hit, checkId: next, id: "h2" }],
      waivers: [waiverRow({ kind: "NOT_SAME_SUBJECT", hitId: hit.id, verifiedSeparateMatter: true, documentId: null })]
    });
    await inheritWaiversTx(asTx(db), CHECK, next);
    expect((await readWaiverGate(asTx(db), next)).satisfied).toBe(true);
    expect((await readWaiverViews(asTx(db), next))[0]).toMatchObject({ valid: true, verifiedSeparateMatter: true });
  });

  it("旧豁免不能从唯一目标甲转移到唯一目标乙", async () => {
    const { db } = dbWith({
      hits: [hitRow(), hitRow({ checkId: next, id: "h2", targetId: "cmatter002" })],
      waivers: [waiverRow()]
    });
    await inheritWaiversTx(asTx(db), CHECK, next);
    expect((await readWaiverGate(asTx(db), next)).satisfied).toBe(false);
  });
});

describe("待审批收案的实时有效性",()=>{
  it.each(["DECLINED","VOID","NEEDS_REVISION","INTAKE","CONVERTED"])("%s 不再作为在先待审目标，其他高风险命中仍须处理",async status=>{
    const {db}=dbWith({
      hits:[
        hitRow({id:"a",targetType:"Intake",targetId:"other",severity:"BLOCKING"}),
        hitRow({id:"b",targetType:"Intake",targetId:"pending",severity:"HIGH"}),
        hitRow({id:"c",targetType:"Matter",targetId:"m1",severity:"HIGH"})
      ],
      intakes:[intakeRow({id:"other",status}),intakeRow({id:"pending",status:"PENDING_CONFIRMATION"})]
    });
    const gate=await readWaiverGate(asTx(db),CHECK);
    expect(gate.pending.map(h=>h.id)).toEqual(["b","c"]);
  });
});
