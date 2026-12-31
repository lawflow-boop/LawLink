// @vitest-environment node
/**
 * 所内冲突维度补强（2026-12-24）：
 *   P0 本所成员本人（matchFirmMembers）——证件级命中＝正式 BLOCKING 冲突（hits）；同名命中＝非阻断软提示（notes）。
 *   P1 所内案源归属提示（runConflictCheck.clientOwnershipNotes）——客户同源命中读取承办律师，非阻断。
 * 证件级成员命中计入 hits、参与 severity 排序、使自动结论不再 DIFFERENT；同名提示与案源提示不计 hits、不改变自动结论。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
process.env.STORAGE_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
import type { Prisma } from "@prisma/client";

const { db } = vi.hoisted(() => ({
  db: {
    party: { findMany: vi.fn() },
    client: { findMany: vi.fn() },
    intake: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    $queryRaw: vi.fn()
  }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
import { runConflictCheck } from "@/server/conflicts/algorithm";
import { matchFirmMembers } from "@/server/conflicts/firm-members";
import { readConflictPayload } from "@/lib/approvals/intake-detail";

const tx = db as unknown as Prisma.TransactionClient;
const matter = (ownerName: string | null) => ({
  id: "m1", internalCode: "M-001", title: "测试案件", category: "CIVIL_COMMERCIAL",
  status: "IN_PROGRESS", intakeDate: null, cause: null, causeFreeText: null,
  owner: ownerName ? { name: ownerName } : null
});

beforeEach(() => {
  vi.resetAllMocks();
  db.party.findMany.mockResolvedValue([]);
  db.client.findMany.mockResolvedValue([]);
  db.intake.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([]);
  db.$queryRaw.mockResolvedValue([]);
});

describe("P0 本所成员本人：证件级命中＝BLOCKING 冲突，同名命中＝非阻断提示", () => {
  it("证件号一致（尾号 x 大小写归一）→ 正式 BLOCKING hit，只查未停用成员，不再产 note", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "王律师", identityDocumentNumber: "11010119900101123x" }]);
    const { hits, notes } = await matchFirmMembers([{ role: "OPPOSING_PARTY", name: "某公司", idNumber: "11010119900101123X" }], tx);
    expect(notes).toHaveLength(0);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      hitType: "FIRM_MEMBER", targetType: "User", targetId: "u1",
      matchedName: "王律师", matchedField: "idNumber", matchedValue: "11010119900101123X",
      matchedRatio: 1, severity: "BLOCKING", matterInfo: null
    });
    expect(hits[0].reason).toContain("本所成员「王律师」为当事人（证件级命中），构成不能代理冲突");
    expect(db.user.findMany.mock.calls[0][0].where).toMatchObject({ active: true });
  });

  it("证件级 BLOCKING hit 的 matchedValue 用检索人输入值，不暴露成员存储证件号原值", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "王律师", identityDocumentNumber: "11010119900101123X" }]);
    const { hits } = await matchFirmMembers([{ role: "OPPOSING_PARTY", name: "某公司", idNumber: "11010119900101123x" }], tx);
    // 成员存储为大写 X，检索输入为小写 x；hit 回显检索输入而非成员原值
    expect(hits[0].matchedValue).toBe("11010119900101123x");
  });

  it("同名（EXACT）命中 → 仍为非阻断 note，hits 为空", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "张三", identityDocumentNumber: null }]);
    const { hits, notes } = await matchFirmMembers([{ role: "CLIENT_PARTY", name: "张三" }], tx);
    expect(hits).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ memberName: "张三", matchedField: "name", queryRole: "CLIENT_PARTY" });
    expect(notes[0].note).toContain("同名");
    expect(notes[0].note).toContain("核对是否为同一人");
  });

  it("名称归一相同（空白差异）按同名命中 → note，不计 hits", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "张三", identityDocumentNumber: null }]);
    const { hits, notes } = await matchFirmMembers([{ role: "THIRD_PARTY", name: "张 三" }], tx);
    expect(hits).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(notes[0].matchedField).toBe("name");
  });

  it("不做模糊包含：查询「张三」不命中成员「张三丰」（避免不同人误报）", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "张三丰", identityDocumentNumber: null }]);
    const { hits, notes } = await matchFirmMembers([{ role: "OPPOSING_PARTY", name: "张三" }], tx);
    expect(hits).toHaveLength(0);
    expect(notes).toHaveLength(0);
  });

  it("证件命中优先于同名：同一成员只产出一条 BLOCKING hit，无 note", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "张三", identityDocumentNumber: "110101199001011234" }]);
    const { hits, notes } = await matchFirmMembers([
      { role: "OPPOSING_PARTY", name: "张三", idNumber: "110101199001011234" }
    ], tx);
    expect(notes).toHaveLength(0);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedField).toBe("idNumber");
    expect(hits[0].severity).toBe("BLOCKING");
  });

  it("同一成员被多条同名检索命中只产出一条 note（去重）", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "张三", identityDocumentNumber: null }]);
    const { hits, notes } = await matchFirmMembers([
      { role: "OPPOSING_PARTY", name: "张三" },
      { role: "THIRD_PARTY", name: "张三" }
    ], tx);
    expect(hits).toHaveLength(0);
    expect(notes).toHaveLength(1);
  });

  it("成员证件号为空时仅按名称比对，不产生证件级 hit", async () => {
    db.user.findMany.mockResolvedValue([{ id: "u1", name: "李四", identityDocumentNumber: null }]);
    const { hits, notes } = await matchFirmMembers([{ role: "OPPOSING_PARTY", name: "无关主体", idNumber: "110101199001011234" }], tx);
    expect(hits).toHaveLength(0);
    expect(notes).toHaveLength(0);
  });

  it("空检索条件直接返回空且不查库", async () => {
    const { hits, notes } = await matchFirmMembers([{ role: "OPPOSING_PARTY", name: "  ", idNumber: "" }], tx);
    expect(hits).toHaveLength(0);
    expect(notes).toHaveLength(0);
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("不同成员分别命中：证件级→BLOCKING hit，同名→note", async () => {
    db.user.findMany.mockResolvedValue([
      { id: "u1", name: "张三", identityDocumentNumber: null },
      { id: "u2", name: "李四", identityDocumentNumber: "110101199001011234" }
    ]);
    const { hits, notes } = await matchFirmMembers([
      { role: "OPPOSING_PARTY", name: "张三" },
      { role: "CLIENT_PARTY", name: "某公司", idNumber: "110101199001011234" }
    ], tx);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ matchedName: "李四", severity: "BLOCKING", hitType: "FIRM_MEMBER" });
    expect(notes).toHaveLength(1);
    expect(notes[0].memberName).toBe("张三");
  });
});

describe("dedupAndSortHits 合并本所成员证件级命中", () => {
  it("成员 BLOCKING hit 与历史命中合并后按 severity 降序，BLOCKING 置顶", async () => {
    const { dedupAndSortHits } = await import("@/server/conflicts/algorithm");
    const base = (over: Partial<import("@/server/conflicts/algorithm").ConflictHitDraft>): import("@/server/conflicts/algorithm").ConflictHitDraft => ({
      hitType: "HISTORICAL_PARTY", targetType: "Matter", targetId: "m1", matchedName: "某公司",
      matchedField: "name", matchedValue: "某公司", matchedRatio: 1, severity: "LOW", reason: "r", matterInfo: null, ...over
    });
    const member = base({ hitType: "FIRM_MEMBER", targetType: "User", targetId: "u1", matchedName: "王律师", matchedField: "idNumber", matchedValue: "11010119900101123X", severity: "BLOCKING", reason: "本所成员为当事人（证件级命中），构成不能代理冲突" });
    const sorted = dedupAndSortHits([base({ severity: "MEDIUM" }), member, base({ severity: "HIGH", targetId: "m2" })]);
    expect(sorted[0].severity).toBe("BLOCKING");
    expect(sorted[0].hitType).toBe("FIRM_MEMBER");
    expect(sorted.map(h => h.severity)).toEqual(["BLOCKING", "HIGH", "MEDIUM"]);
  });

  it("相同命中键合并保留最高严重度（成员 BLOCKING 覆盖同键低档）", async () => {
    const { dedupAndSortHits, conflictHitKey } = await import("@/server/conflicts/algorithm");
    const mk = (severity: "LOW" | "BLOCKING") => ({
      hitType: "FIRM_MEMBER" as const, targetType: "User" as const, targetId: "u1", matchedName: "王律师",
      matchedField: "idNumber" as const, matchedValue: "11010119900101123X", matchedRatio: 1, severity, reason: "r", matterInfo: null
    });
    const low = mk("LOW"), blocking = mk("BLOCKING");
    expect(conflictHitKey(low)).toBe(conflictHitKey(blocking));
    const sorted = dedupAndSortHits([low, blocking]);
    expect(sorted).toHaveLength(1);
    expect(sorted[0].severity).toBe("BLOCKING");
  });
});

describe("P1 所内案源归属提示", () => {
  it("客户同源命中且关联案件有主办律师，产出非阻断案源提示", async () => {
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null,
      matters: [matter("张律师")], matterLinks: [], intakes: []
    }]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "华东置业有限公司" }]);
    expect(result.clientOwnershipNotes).toHaveLength(1);
    expect(result.clientOwnershipNotes[0]).toMatchObject({ clientName: "华东置业有限公司", matchedField: "name", ownerNames: ["张律师"] });
    expect(result.clientOwnershipNotes[0].note).toContain("已由 张律师 律师承办");
    expect(result.clientOwnershipNotes[0].note).not.toContain("不构成利益冲突");
    // 非阻断：案源提示独立于 hits，不新增冲突命中
    expect(result.hits.every(h => h.matchedName === "华东置业有限公司")).toBe(true);
  });

  it("在办收案承办律师与客户案件主办合并去重", async () => {
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null,
      matters: [matter("张律师")], matterLinks: [], intakes: [{ ownerUser: { name: "李律师" } }, { ownerUser: { name: "张律师" } }]
    }]);
    const result = await runConflictCheck([{ role: "CLIENT_PARTY", name: "华东置业有限公司" }]);
    expect(result.clientOwnershipNotes[0].ownerNames.sort()).toEqual(["张律师", "李律师"]);
  });

  it("正式检索排除本收案自身：承办律师不被提示成「该客户已由 X 承办」的所内案源归属", async () => {
    // mock 按查询条件过滤在办收案（正式检索排除本收案自身）
    db.client.findMany.mockImplementation((args: { select: { intakes: { where: { id?: { not: string } } } } }) => Promise.resolve([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null,
      matters: [], matterLinks: [], intakes: args.select.intakes.where.id ? [] : [{ ownerUser: { name: "本收案承办人" } }]
    }]));
    const result = await runConflictCheck([{ role: "CLIENT_PARTY", name: "华东置业有限公司" }], { excludeIntakeId: "intake-self" });
    expect(result.clientOwnershipNotes).toHaveLength(0);
    const clientSelect = db.client.findMany.mock.calls[0][0].select;
    expect(clientSelect.intakes.where).toMatchObject({ id: { not: "intake-self" } });
  });

  it("预检（不排除任何收案）仍合并在办收案承办律师", async () => {
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null,
      matters: [], matterLinks: [], intakes: [{ ownerUser: { name: "李律师" } }]
    }]);
    const result = await runConflictCheck([{ role: "CLIENT_PARTY", name: "华东置业有限公司" }]);
    expect(result.clientOwnershipNotes[0].ownerNames).toEqual(["李律师"]);
    expect(db.client.findMany.mock.calls[0][0].select.intakes.where).not.toHaveProperty("id");
  });

  it("孤立客户档案（无案件、无在办收案）不产出案源提示", async () => {
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null, matters: [], matterLinks: [], intakes: []
    }]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "华东置业有限公司" }]);
    expect(result.clientOwnershipNotes).toHaveLength(0);
  });

  it("案件无主办姓名时不产出空提示", async () => {
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null, matters: [matter(null)], matterLinks: [], intakes: []
    }]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "华东置业有限公司" }]);
    expect(result.clientOwnershipNotes).toHaveLength(0);
  });

  it("证件号同源命中时 matchedField 为 idNumber", async () => {
    const { blindIdNumber } = await import("@/lib/clients/id-number-crypto");
    const blind = blindIdNumber("91110000MA001");
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: blind,
      matters: [matter("张律师")], matterLinks: [], intakes: []
    }]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "华东置业有限公司", idNumber: "91110000MA001" }]);
    expect(result.clientOwnershipNotes[0].matchedField).toBe("idNumber");
  });

  it("同名不同客户分别产出提示；同一客户跨检索去重合并承办律师", async () => {
    db.client.findMany.mockResolvedValue([
      { id: "c1", name: "华东置业", idNumberBlind: null, matters: [matter("张律师")], matterLinks: [], intakes: [] },
      { id: "c2", name: "华东置业", idNumberBlind: null, matters: [{ ...matter("李律师"), id: "m2", internalCode: "M-002" }], matterLinks: [], intakes: [] }
    ]);
    const result = await runConflictCheck([
      { role: "OPPOSING_PARTY", name: "华东置业" },
      { role: "THIRD_PARTY", name: "华东置业" }
    ]);
    expect(result.clientOwnershipNotes).toHaveLength(2);
    expect(result.clientOwnershipNotes.flatMap(n => n.ownerNames).sort()).toEqual(["张律师", "李律师"]);
  });

  it("案源提示不改变冲突命中严重度（对方×历史委托方仍为 BLOCKING）", async () => {
    db.client.findMany.mockResolvedValue([{
      id: "c1", name: "华东置业有限公司", idNumberBlind: null,
      matters: [matter("张律师")], matterLinks: [], intakes: []
    }]);
    const result = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "华东置业有限公司" }]);
    expect(result.hits[0].severity).toBe("BLOCKING");
    expect(result.clientOwnershipNotes).toHaveLength(1);
  });
});

describe("readConflictPayload 解析所内提示", () => {
  it("从 queryPayload 提取案源与成员提示，缺省为空数组", () => {
    const parsed = readConflictPayload({
      queries: [],
      clientOwnershipNotes: [{ clientName: "华东置业", matchedField: "name", ownerNames: ["张律师"], note: "n1" }],
      firmMemberNotes: [{ memberName: "张三", matchedField: "idNumber", queryRole: "OPPOSING_PARTY", note: "n2" }]
    });
    expect(parsed.clientOwnershipNotes).toEqual([{ clientName: "华东置业", matchedField: "name", ownerNames: ["张律师"], note: "n1" }]);
    expect(parsed.firmMemberNotes).toEqual([{ memberName: "张三", matchedField: "idNumber", queryRole: "OPPOSING_PARTY", note: "n2" }]);
    const empty = readConflictPayload({});
    expect(empty.clientOwnershipNotes).toEqual([]);
    expect(empty.firmMemberNotes).toEqual([]);
  });

  it("非法 matchedField 归一为 name，ownerNames 过滤非字符串", () => {
    const parsed = readConflictPayload({
      clientOwnershipNotes: [{ clientName: "X", matchedField: "bogus", ownerNames: ["张律师", 5, null], note: "n" }],
      firmMemberNotes: [{ memberName: "Y", matchedField: null, queryRole: "OPPOSING_PARTY", note: "n" }]
    });
    expect(parsed.clientOwnershipNotes[0].matchedField).toBe("name");
    expect(parsed.clientOwnershipNotes[0].ownerNames).toEqual(["张律师"]);
    expect(parsed.firmMemberNotes[0].matchedField).toBe("name");
  });
});