// @vitest-environment node
/**
 * 3.0 利益冲突与企业更名专项回归测试（2026-12-29）：
 * 覆盖企业更名三层穿透、法定绝对禁止硬拦截、逐条豁免与双边同意、受限保密墙联动、
 * 同案后续程序 1 年回溯例外、在期常年顾问保护、刑事同案角色升级、法代与省市核心商号提示、收案送审前置门禁。
 */
import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
process.env.STORAGE_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

import { blindIdNumber, sealIdNumber } from "@/lib/clients/id-number-crypto";
import { buildNameProbes, nameMatchLevel } from "@/lib/conflicts/name-normalize";
import { buildIntakeConflictQueries } from "@/lib/approvals/intake-detail";
import { runConflictCheck } from "@/server/conflicts/algorithm";
import { matchFirmMembers } from "@/server/conflicts/firm-members";
import { assertHighRiskWaiverTx, classifyHitWaiverPolicy, readWaiverGate, readWaiverViews, recordConflictWaiverTx } from "@/server/conflicts/waiver-core";
import { matterReviewState } from "@/server/conflicts/matter-review";
import { assertFreshIntakeCheck, submitIntakeTx } from "@/server/intakes/workflow";
import { docRow, hitRow, makeWaiverDb, matterRow, userRow, waiverRow } from "./helpers/waiver-db";

const NOW = new Date("2026-12-29T08:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const daysLater = (n: number) => new Date(NOW.getTime() + n * DAY);

function makeAlgoDb() {
  return {
    party: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    client: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    intake: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    user: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    $queryRaw: vi.fn(async (): Promise<unknown[]> => [])
  };
}

const baseMatter = (over: Record<string, unknown> = {}) => ({
  id: "m-hist-1",
  internalCode: "LL-2025-001",
  title: "历史合同纠纷",
  category: "CIVIL_COMMERCIAL",
  status: "IN_PROGRESS",
  intakeDate: null,
  cause: null,
  causeFreeText: null,
  owner: { name: "张律师" },
  closedAt: null,
  archivedAt: null,
  serviceStart: null,
  serviceEnd: null,
  procedures: [],
  ...over
});

describe("1. 企业改名（曾用名）三层防漏检", () => {
  it("层 A（曾用名双向匹配）：历史客户/当事人登记了曾用名，新案按旧名或新名检索均能精确命中", async () => {
    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([
        {
          id: "p1",
          name: "广东星河数智科技股份有限公司",
          formerNames: ["北京星河互联科技有限公司"],
          legalRep: "李四",
          idNumber: null,
          enterpriseSocialCode: null,
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter()
        }
      ])
      .mockResolvedValueOnce([]);

    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "北京星河互联科技有限公司" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({
      severity: "BLOCKING",
      matchedName: "广东星河数智科技股份有限公司",
      matchedValue: "北京星河互联科技有限公司"
    });
    expect(res.hits[0].reason).toContain("曾用名「北京星河互联科技有限公司」一致");
  });

  it("层 B（查询方带曾用名）：新案录入对方曾用名，历史老案仅存旧名且无信用代码时同样命中", async () => {
    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([
        {
          id: "p-old",
          name: "深圳市宏远实业有限公司",
          formerNames: [],
          legalRep: null,
          idNumber: null,
          enterpriseSocialCode: null,
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter({ internalCode: "LL-2024-088" })
        }
      ])
      .mockResolvedValueOnce([]);

    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "宏远控股集团有限公司", formerNames: ["深圳市宏远实业有限公司"] }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].severity).toBe("BLOCKING");
    expect(res.hits[0].matchedValue).toBe("宏远控股集团有限公司");
    expect(res.hits[0].reason).toContain("以曾用名「深圳市宏远实业有限公司」匹配");
  });

  it("层 C（同信用代码跨记录异名二跳串联）：仅输入企业新名称（未输信用代码），经客户档案自动串联出老名称历史案件", async () => {
    const db = makeAlgoDb();
    const uscc = "91110108MA0012345X";
    const sealed = sealIdNumber(uscc);

    // 主循环：Party 精确/模糊与收案均未命中该新名称；Client 档案已更新为新名称并存有加密信用代码
    db.party.findMany
      .mockResolvedValueOnce([]) // 历史精确
      .mockResolvedValueOnce([]) // 历史模糊
      .mockResolvedValueOnce([]) // 收案精确
      .mockResolvedValueOnce([]) // 收案模糊
      // 二跳查询：按提取出的 USCC 查出当年以旧名登记的老案 Party！
      .mockResolvedValueOnce([
        {
          id: "p-legacy",
          name: "北京旧名互联科技有限公司",
          idNumber: null,
          enterpriseSocialCode: uscc,
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter({ id: "m-legacy", internalCode: "LL-2025-099" })
        }
      ])
      .mockResolvedValueOnce([]); // 二跳收案 Party

    db.client.findMany
      .mockResolvedValueOnce([
        {
          id: "c-new",
          name: "广东新名数智科技股份有限公司",
          formerNames: [],
          legalRep: null,
          idNumber: sealed.idNumber,
          idNumberBlind: blindIdNumber(uscc),
          matters: [],
          matterLinks: [],
          intakes: []
        }
      ])
      .mockResolvedValueOnce([]); // 二跳 Client

    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "广东新名数智科技股份有限公司" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({
      targetId: "m-legacy",
      matchedName: "北京旧名互联科技有限公司",
      matchedValue: "广东新名数智科技股份有限公司",
      severity: "BLOCKING"
    });
    expect(res.hits[0].reason).toContain("同一统一社会信用代码/证件更名关联");
  });

  it("buildIntakeConflictQueries 自动合并委托方企业客户档案的曾用名", () => {
    const queries = buildIntakeConflictQueries({
      client: {
        name: "宏远控股集团有限公司",
        type: "COMPANY",
        idNumber: "91440300MA5XXXXXXX",
        formerNames: ["深圳市宏远实业有限公司"],
        legalRep: "赵六"
      },
      parties: [
        {
          role: "CLIENT_PARTY",
          partyType: "COMPANY",
          name: "宏远控股集团有限公司",
          idNumber: null,
          enterpriseSocialCode: "91440300MA5XXXXXXX",
          formerNames: ["广东宏远贸易有限公司"]
        }
      ]
    });
    expect(queries).toEqual([
      {
        role: "CLIENT_PARTY",
        name: "宏远控股集团有限公司",
        idNumber: "91440300MA5XXXXXXX",
        formerNames: ["广东宏远贸易有限公司", "深圳市宏远实业有限公司"]
      }
    ]);
  });
});

describe("2. 省市核心商号、法定代表人、常年顾问、刑事同案与 1 年回溯例外", () => {
  it("市级前缀探针与核心商号匹配：深圳市星河科技有限公司 vs 广东星河科技有限公司 产出 MEDIUM 关联提示", async () => {
    expect(buildNameProbes("深圳市星河科技有限公司")).toContain("星河科技");
    expect(nameMatchLevel("广东星河科技有限公司", "深圳市星河科技有限公司")).toMatchObject({
      level: "CORE_BRAND_EQUAL",
      coreBrand: "星河科技"
    });

    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "p-sz",
          name: "深圳市星河科技有限公司",
          formerNames: [],
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter()
        }
      ]);
    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "广东星河科技有限公司" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].severity).toBe("MEDIUM");
    expect(res.hits[0].reason).toContain("核心商号相同（「星河科技」）");
  });

  it("法定代表人交叉同名产出 MEDIUM 关联核实提示", async () => {
    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([
        {
          id: "p-corp",
          name: "上海甲乙实业有限公司",
          formerNames: [],
          legalRep: "陈总",
          idNumber: null,
          enterpriseSocialCode: null,
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter()
        }
      ])
      .mockResolvedValueOnce([]);
    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "陈总" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].severity).toBe("MEDIUM");
    expect(res.hits[0].reason).toContain("法定代表人「陈总」同名");
  });

  it("在期常年法律顾问客户作对方时：名称归一相同仍保持 BLOCKING 不降级，且服务期内不因 status 误降级", async () => {
    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "p-counsel",
          name: "嘉吉贸易有限公司",
          formerNames: [],
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter({
            category: "LEGAL_COUNSEL",
            status: "CLOSED",
            closedAt: daysAgo(500),
            serviceEnd: daysLater(60)
          })
        }
      ]);
    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "嘉吉贸易有限责任公司" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].severity).toBe("BLOCKING");
    expect(res.hits[0].reason).toContain("在期常年法律顾问客户");
    expect(res.hits[0].matterInfo?.beyondLookback).toBe(false);
  });

  it("在期常年法律顾问客户作对方：名称归一包含（非相等）同样保持 BLOCKING，不因归一降级", async () => {
    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "p-counsel",
          name: "嘉吉贸易有限公司",
          formerNames: [],
          role: "CLIENT_PARTY",
          standing: null,
          matter: baseMatter({
            category: "LEGAL_COUNSEL",
            status: "CLOSED",
            closedAt: daysAgo(500),
            serviceEnd: daysLater(60)
          })
        }
      ]);
    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "嘉吉贸易投资有限公司" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].severity).toBe("BLOCKING");
    expect(res.hits[0].reason).toContain("在期常年法律顾问客户");
    expect(res.hits[0].matterInfo?.beyondLookback).toBe(false);
  });

  it("刑事案件同案共同诉讼人（CLIENT_PARTY × CO_LITIGANT）升级为 BLOCKING", async () => {
    const db = makeAlgoDb();
    db.party.findMany
      .mockResolvedValueOnce([
        {
          id: "p-crim",
          name: "钱某",
          formerNames: [],
          legalRep: null,
          idNumber: null,
          enterpriseSocialCode: null,
          role: "CO_LITIGANT",
          standing: null,
          matter: baseMatter({ category: "CRIMINAL" })
        }
      ])
      .mockResolvedValueOnce([]);
    const res = await runConflictCheck(
      [{ role: "CLIENT_PARTY", name: "钱某" }],
      { category: "CRIMINAL", db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits[0].severity).toBe("BLOCKING");
  });

  it("同案后续程序反戈原委托人：原案结案虽满 400 天，但双方攻守倒置时不触发 1 年降级，维持 BLOCKING", async () => {
    const db = makeAlgoDb();
    const closedOldMatter = baseMatter({
      id: "m-old-case",
      status: "ARCHIVED",
      closedAt: daysAgo(450),
      archivedAt: daysAgo(420)
    });
    // 第 1 个查询（本次委托方=历史对方 乙公司）
    db.party.findMany
      .mockResolvedValueOnce([
        { id: "p-opp", name: "乙公司", formerNames: [], legalRep: null, idNumber: null, enterpriseSocialCode: null, role: "OPPOSING_PARTY", standing: null, matter: closedOldMatter }
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      // 第 2 个查询（本次对方=历史委托方 甲公司）
      .mockResolvedValueOnce([
        { id: "p-cli", name: "甲公司", formerNames: [], legalRep: null, idNumber: null, enterpriseSocialCode: null, role: "CLIENT_PARTY", standing: null, matter: closedOldMatter }
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const res = await runConflictCheck(
      [
        { role: "CLIENT_PARTY", name: "乙公司" },
        { role: "OPPOSING_PARTY", name: "甲公司" }
      ],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    const blocking = res.hits.find((h) => h.matchedName === "甲公司");
    expect(blocking?.severity).toBe("BLOCKING");
    expect(blocking?.matterInfo?.beyondLookback).toBe(false);
    expect(blocking?.reason).toContain("不受一年回溯期豁免");
  });
});

describe("3. 法定绝对禁止冲突硬拦截、逐条豁免、双边附件与受限隔离墙联动", () => {
  const ADMIN = "cadmin0001";
  const DOC1 = "cdoc000001";
  const DOC2 = "cdoc000002";
  const CHECK = "ccheck0001";

  it("本所成员证件命中对方（FIRM_MEMBER）定级 FORBIDDEN，任何书面豁免均无法放行；作为委托方则允许复核豁免", async () => {
    const userDb = {
      user: { findMany: vi.fn(async () => [{ id: "u-lawyer", name: "王律师", identityDocumentNumber: "11010119900101123X" }]) }
    } as unknown as Prisma.TransactionClient;

    const adverseRes = await matchFirmMembers([{ role: "OPPOSING_PARTY", name: "王律师", idNumber: "11010119900101123X" }], userDb);
    expect(classifyHitWaiverPolicy(adverseRes.hits[0])).toBe("FORBIDDEN");

    const clientRes = await matchFirmMembers([{ role: "CLIENT_PARTY", name: "王律师", idNumber: "11010119900101123X" }], userDb);
    expect(classifyHitWaiverPolicy(clientRes.hits[0])).toBe("WAIVABLE");

    // 同一成员既出现在本次委托方、又出现在对方时，命中按不利角色（对方）定性为 FORBIDDEN
    const bothRes = await matchFirmMembers(
      [
        { role: "CLIENT_PARTY", name: "王律师", idNumber: "11010119900101123X" },
        { role: "OPPOSING_PARTY", name: "对方公司", idNumber: "11010119900101123X" }
      ],
      userDb
    );
    expect(bothRes.hits[0].reason).not.toContain("本次委托方");
    expect(classifyHitWaiverPolicy(bothRes.hits[0])).toBe("FORBIDDEN");

    const { db } = makeWaiverDb({
      users: [userRow({ id: ADMIN })],
      documents: [docRow({ id: DOC1 })],
      hits: [
        hitRow({
          id: "hit-member",
          checkId: CHECK,
          targetType: "User",
          targetId: "u-lawyer",
          matchedField: "idNumber",
          severity: "BLOCKING",
          reason: adverseRes.hits[0].reason
        })
      ],
      waivers: [waiverRow({ checkId: CHECK, hitId: "hit-member", approverId: ADMIN, documentId: DOC1 })]
    });
    const gate = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate.satisfied).toBe(false);
    await expect(assertHighRiskWaiverTx(db as unknown as Prisma.TransactionClient, CHECK)).rejects.toThrow("法定绝对禁止代理");
  });

  it("废除跨目标一签全免：同时命中甲、乙两案时，只签甲案 hitId 不会放行乙案，且双边附件任一删除即失效", async () => {
    const { db, waivers } = makeWaiverDb({
      users: [userRow({ id: ADMIN })],
      documents: [docRow({ id: DOC1 }), docRow({ id: DOC2, name: "原委托方豁免函.pdf" })],
      matters: [matterRow({ id: "m-a" }), matterRow({ id: "m-b" })],
      hits: [
        hitRow({ id: "hit-a", checkId: CHECK, targetId: "m-a", severity: "BLOCKING", matchedField: "idNumber", reason: "与案件「M-A」的委托方「甲公司」一致" }),
        hitRow({ id: "hit-b", checkId: CHECK, targetId: "m-b", severity: "BLOCKING", matchedField: "idNumber", reason: "与案件「M-B」的委托方「乙公司」一致" })
      ]
    });
    const updateMany = vi.fn(async () => ({ count: 2 }));
    (db.matter as unknown as { updateMany: typeof updateMany }).updateMany = updateMany;

    await recordConflictWaiverTx(db as unknown as Prisma.TransactionClient, {
      checkId: CHECK,
      hitIds: ["hit-a"],
      targetMatterIdsToRestrict: ["m-a"],
      approverId: ADMIN,
      documentId: DOC1,
      secondaryDocumentId: DOC2,
      reason: "甲公司双边豁免",
      matterId: "m-current"
    });

    // 自动开启本案与对立关联案的受限隔离墙
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["m-current", "m-a"] }, deletedAt: null, teamAccessRestricted: false },
      data: { teamAccessRestricted: true }
    });

    // 仅 hit-a 被核销，hit-b 仍处于 pending！
    const gate1 = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate1.pending.map((h) => h.id)).toEqual(["hit-b"]);
    expect(gate1.satisfied).toBe(false);

    // 补签 hit-b 后全部满足
    waivers.push({
      id: "w-b",
      checkId: CHECK,
      kind: "WAIVER",
      hitId: "hit-b",
      approverId: ADMIN,
      documentId: DOC1,
      secondaryDocumentId: DOC2,
      reason: "乙公司双边豁免",
      createdAt: NOW
    } as never);
    const gate2 = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate2.satisfied).toBe(true);

    // 软删除第二份双边豁免附件 DOC2 → 门禁实时重锁！
    db.document.findFirst.mockImplementation(async ({ where }: { where?: { id?: string } } = {}) =>
      where?.id === DOC2 ? null : { id: where?.id ?? DOC1, name: "doc", deletedAt: null }
    );
    const gate3 = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate3.satisfied).toBe(false);
  });

  it("疑似同案冲突（CONDITIONAL_VERIFY）未勾选 verifiedSeparateMatter 时豁免不生效，勾选后生效", async () => {
    const { db, waivers } = makeWaiverDb({
      users: [userRow({ id: ADMIN })],
      documents: [docRow({ id: DOC1 })],
      matters: [matterRow({ id: "m-same" })],
      hits: [
        hitRow({
          id: "hit-same",
          checkId: CHECK,
          targetId: "m-same",
          severity: "BLOCKING",
          matchedField: "idNumber",
          reason: "与案件「M-01」的委托方一致（双方攻守倒置或案号关联，疑似同一案件）"
        })
      ],
      waivers: [waiverRow({ checkId: CHECK, hitId: "hit-same", approverId: ADMIN, documentId: DOC1 })]
    });
    expect((await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW)).satisfied).toBe(false);
    (waivers[0] as unknown as { verifiedSeparateMatter: boolean }).verifiedSeparateMatter = true;
    expect((await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW)).satisfied).toBe(true);
  });

  it("疑似同案命中以 NOT_SAME_SUBJECT 认定时同样必须有排除声明，否则不满足门禁", async () => {
    const { db, waivers } = makeWaiverDb({
      users: [userRow({ id: ADMIN })],
      matters: [matterRow({ id: "m-same" })],
      hits: [
        hitRow({
          id: "hit-same",
          checkId: CHECK,
          targetId: "m-same",
          severity: "BLOCKING",
          matchedField: "name",
          reason: "与案件「M-01」的委托方一致（疑似同一案件）"
        })
      ],
      waivers: [waiverRow({ checkId: CHECK, kind: "NOT_SAME_SUBJECT", hitId: "hit-same", approverId: ADMIN, documentId: null })]
    });
    const gate1 = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate1.satisfied).toBe(false);
    expect(gate1.pending[0].waiverPolicy).toBe("CONDITIONAL_VERIFY");
    (waivers[0] as unknown as { verifiedSeparateMatter: boolean }).verifiedSeparateMatter = true;
    const gate2 = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate2.satisfied).toBe(true);
  });

  it("刑事同案共同诉讼人命中（即便历史案件是民事）也按 CONDITIONAL_VERIFY 处理，未确认排除情形时不放行", async () => {
    const { db } = makeWaiverDb({
      users: [userRow({ id: ADMIN })],
      documents: [docRow({ id: DOC1 })],
      matters: [matterRow({ id: "m-civ", category: "CIVIL_COMMERCIAL" })],
      hits: [
        hitRow({
          id: "hit-colitigant",
          checkId: CHECK,
          targetId: "m-civ",
          severity: "BLOCKING",
          matchedField: "idNumber",
          reason: "与案件「M-01」中 共同诉讼人「钱某」一致"
        })
      ],
      waivers: [waiverRow({ checkId: CHECK, hitId: "hit-colitigant", approverId: ADMIN, documentId: DOC1 })]
    });
    const gate = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate.pending).toHaveLength(1);
    expect(gate.pending[0].waiverPolicy).toBe("CONDITIONAL_VERIFY");
  });

  it("readWaiverViews 与门禁同口径：目标案件为刑事时，未确认排除情形的豁免在列表中也标为失效", async () => {
    const { db } = makeWaiverDb({
      users: [userRow({ id: ADMIN })],
      documents: [docRow({ id: DOC1 })],
      matters: [matterRow({ id: "m-crim", category: "CRIMINAL" })],
      hits: [
        hitRow({
          id: "hit-crim",
          checkId: CHECK,
          targetId: "m-crim",
          severity: "BLOCKING",
          matchedField: "idNumber",
          reason: "与案件「M-02」的委托方「甲公司」一致"
        })
      ],
      waivers: [waiverRow({ checkId: CHECK, hitId: "hit-crim", approverId: ADMIN, documentId: DOC1 })]
    });
    const gate = await readWaiverGate(db as unknown as Prisma.TransactionClient, CHECK, NOW);
    expect(gate.pending[0].waiverPolicy).toBe("CONDITIONAL_VERIFY");
    const [view] = await readWaiverViews(db as unknown as Prisma.TransactionClient, CHECK);
    expect(view.valid).toBe(false);
    expect(view.invalidReason).toContain("尚未确认排除");
  });
});

describe("4. 收案送审前置门禁与新入职成员复检", () => {
  it("冲突结论仍为 PENDING 时禁止提交收案审批（消除送审后冻结死锁），且复检同步拦截新增本所成员证件冲突", async () => {
    const intake = {
      id: "i-1",
      title: "收案甲",
      category: "CIVIL_COMMERCIAL",
      status: "INTAKE",
      createdById: "u-1",
      ownerUserId: "u-1",
      coUserIds: [],
      documents: [],
      receivedAt: NOW,
      causeFreeText: "买卖合同纠纷",
      clientId: "c-1",
      client: { name: "甲公司", type: "COMPANY", deletedAt: null, idNumber: null, formerNames: [] },
      parties: [{ name: "王律师", role: "OPPOSING_PARTY", ordinal: 1, idNumber: "11010119900101123X", formerNames: [] }]
    };
    let conclusion = "PENDING";
    let users: { id: string; name: string; identityDocumentNumber: string | null }[] = [];
    const db = {
      intake: { findUnique: async () => intake, findUniqueOrThrow: async () => intake, findMany: async () => [], update: vi.fn() },
      intakeHandover: { count: async () => 0 },
      approvalRoute: { findMany: async () => [] },
      matter: { findUnique: async () => null },
      party: { findMany: async () => [] },
      client: { findMany: async () => [] },
      systemSetting: {
        findUnique: async ({ where }: { where?: { key?: string } } = {}) =>
          where?.key === "unifiedApprovalToggles" ? { key: "unifiedApprovalToggles", value: { INTAKE_APPROVE: true } } : null
      },
      user: {
        findUnique: async () => ({ id: "u-1", active: true, role: "LAWYER", systemRole: "NONE", managerAuthorized: false, roleDefinition: null }),
        findMany: async () => users
      },
      conflictCheck: {
        findFirst: async () => ({ id: "chk-1", conclusion, note: "排除说明", hits: [] })
      },
      $executeRaw: vi.fn(),
      $queryRaw: async (sql: unknown) => {
        const q = Array.isArray(sql) ? sql.join("") : ((sql as { strings?: readonly string[] })?.strings?.join("") ?? "");
        if (q.includes("IntakeHandover")) return [{ ready: false }];
        if (q.includes("to_regclass")) return [{ ready: true }];
        if (q.includes("subjectFingerprint")) {
          const { intakeState } = await import("@/server/intakes/workflow");
          return [{ subjectFingerprint: (await intakeState(db as unknown as Prisma.TransactionClient, "i-1")).subjectFingerprint }];
        }
        return [];
      }
    } as unknown as Prisma.TransactionClient;

    // 1) 结论为 PENDING 时送审直接拦截
    await expect(submitIntakeTx(db, "u-1", "i-1", "YS-2026-001")).rejects.toThrow("冲突核查尚未确认可承接");

    // 2) 结论虽已置 DIFFERENT，但送审前新入职本所成员证件号撞上对方当事人 → 复检拦截要求重检
    conclusion = "DIFFERENT";
    users = [{ id: "u-new-member", name: "王律师", identityDocumentNumber: "11010119900101123X" }];
    await expect(assertFreshIntakeCheck(db, "i-1", true)).rejects.toThrow("出现新的冲突命中或风险上升");
  });
});


describe("5. 更名穿透与在办收案 / 案件动态复核补漏", () => {
  it("在办收案已有 CLIENT_PARTY 快照（未登记证件号）时，仍按关联客户档案的信用代码命中", async () => {
    const uscc = "91310000MA1CF999X9";
    const sealed = sealIdNumber(uscc);
    const intakeRow = {
      id: "intake-1",
      title: "在办更名收案",
      category: "CIVIL_COMMERCIAL",
      status: "PENDING_CONFIRMATION",
      receivedAt: NOW,
      ownerUser: { name: "张律师" },
      createdBy: { name: "张律师" },
      client: {
        name: "北京旧名互联科技有限公司",
        formerNames: [],
        legalRep: null,
        idNumber: sealed.idNumber,
        idNumberBlind: blindIdNumber(uscc)
      }
    };
    const db = makeAlgoDb();
    (db as unknown as { intake: { findMany: ReturnType<typeof vi.fn> } }).intake = {
      findMany: vi.fn(async ({ where }: { where?: { parties?: unknown } } = {}) => (where?.parties ? [] : [intakeRow]))
    };
    db.party.findMany.mockResolvedValue([]);
    db.client.findMany.mockResolvedValue([]);

    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "广东新名数智科技股份有限公司", idNumber: uscc }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({
      targetType: "Intake",
      targetId: "intake-1",
      matchedName: "北京旧名互联科技有限公司",
      matchedField: "idNumber",
      severity: "BLOCKING"
    });
  });

  it("在办收案已有 CLIENT_PARTY 快照时，同信用代码二跳串联仍从客户档案拉出该收案", async () => {
    const uscc = "91310000MA1CF998X8";
    const sealed = sealIdNumber(uscc);
    const intakeRow = {
      id: "intake-2",
      title: "二跳在办收案",
      category: "CIVIL_COMMERCIAL",
      status: "PENDING_CONFIRMATION",
      receivedAt: NOW,
      ownerUser: { name: "张律师" },
      createdBy: { name: "张律师" }
    };
    const cNew = {
      id: "c-new-2",
      name: "广东新名数智科技股份有限公司",
      formerNames: [],
      legalRep: null,
      idNumber: sealed.idNumber,
      idNumberBlind: blindIdNumber(uscc),
      matters: [],
      matterLinks: [],
      intakes: []
    };
    const cOld = {
      id: "c-old-2",
      name: "北京旧名互联科技有限公司",
      idNumberBlind: blindIdNumber(uscc),
      matters: [],
      matterLinks: [],
      intakes: [intakeRow]
    };
    const db = makeAlgoDb();
    db.party.findMany.mockResolvedValue([]);
    db.client.findMany.mockImplementation(async (args: { where?: { idNumberBlind?: unknown }; select?: { intakes?: { where?: { parties?: unknown } } } } = {}) => {
      if (args.where?.idNumberBlind) {
        const blocked = Boolean(args.select?.intakes?.where?.parties);
        return [{ ...cOld, intakes: blocked ? [] : [intakeRow] }];
      }
      return [cNew];
    });

    const res = await runConflictCheck(
      [{ role: "OPPOSING_PARTY", name: "广东新名数智科技股份有限公司" }],
      { db: db as unknown as Prisma.TransactionClient, now: NOW }
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({
      targetType: "Intake",
      targetId: "intake-2",
      matchedName: "北京旧名互联科技有限公司",
      severity: "BLOCKING"
    });
    expect(res.hits[0].reason).toContain("同一统一社会信用代码/证件更名关联");
  });

  it("案件动态复核：关联客户档案的曾用名合并进已有同名当事人查询，不因当事人快照缺项漏检", async () => {
    const db = {
      matter: {
        findUniqueOrThrow: vi.fn(async () => ({
          id: "m-1",
          category: "CIVIL_COMMERCIAL",
          serviceScope: null,
          primaryClient: null,
          parties: [
            {
              id: "p-1",
              role: "CLIENT_PARTY",
              partyType: "COMPANY",
              name: "次客户公司",
              idNumber: null,
              enterpriseSocialCode: null,
              formerNames: [],
              legalRep: null
            }
          ],
          clientLinks: [
            {
              client: {
                id: "c-2",
                name: "次客户公司",
                formerNames: ["次客户旧名"],
                legalRep: null,
                idNumber: null,
                deletedAt: null
              }
            }
          ],
          procedures: []
        }))
      },
      $queryRaw: vi.fn(async () => [])
    } as unknown as Prisma.TransactionClient;

    const state = await matterReviewState(db, "m-1");
    const q = state.queries.find((x) => x.role === "CLIENT_PARTY" && x.name === "次客户公司");
    expect(q?.formerNames).toEqual(["次客户旧名"]);
  });
});
