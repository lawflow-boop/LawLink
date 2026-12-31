// @vitest-environment node
/**
 * 冲突回溯窗口（2026-12-24 叶森决定）：结案或归档满一年的案件不再限制其他律师代理。
 *   - isMatterBeyondLookback：纯函数口径（结案日或归档日任一满 365 天，且状态为 CLOSED / ARCHIVED）。
 *   - runConflictCheck：命中仍展示，但降为提示级（MEDIUM）并标注原因；所内案源提示不再列出该案承办律师。
 *   - hasNewOrEscalatedHits：降级或文案变化不算新增，不逼律师重新检索。
 *   - maskIdNumber：待复核队列的证件号脱敏。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
process.env.STORAGE_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

const { db } = vi.hoisted(() => ({
  db: {
    party: { findMany: vi.fn() },
    client: { findMany: vi.fn() },
    intake: { findMany: vi.fn() },
    $queryRaw: vi.fn(async () => [])
  }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
import { hasNewOrEscalatedHits, runConflictCheck, type ConflictHitDraft } from "@/server/conflicts/algorithm";
import { CONFLICT_LOOKBACK_DAYS, isMatterBeyondLookback } from "@/lib/conflicts/lookback";
import { maskIdNumber } from "@/lib/conflicts/mask";

const NOW = new Date("2026-12-24T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const tx = db as unknown as Prisma.TransactionClient;

beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValue([]);
  db.party.findMany.mockResolvedValue([]);
  db.client.findMany.mockResolvedValue([]);
  db.intake.findMany.mockResolvedValue([]);
});

describe("isMatterBeyondLookback", () => {
  it("回溯窗口为 365 天", () => {
    expect(CONFLICT_LOOKBACK_DAYS).toBe(365);
  });

  it("在办案件无论日期多久都不受窗口影响", () => {
    expect(isMatterBeyondLookback({ status: "ACTIVE", closedAt: daysAgo(2000) }, NOW)).toBe(false);
    expect(isMatterBeyondLookback({ status: "IN_PROGRESS", archivedAt: daysAgo(2000) }, NOW)).toBe(false);
  });

  it("结案满 365 天即不受限制，差一天仍受限制", () => {
    expect(isMatterBeyondLookback({ status: "CLOSED", closedAt: daysAgo(365) }, NOW)).toBe(true);
    expect(isMatterBeyondLookback({ status: "CLOSED", closedAt: daysAgo(364) }, NOW)).toBe(false);
  });

  it("归档满一年、或结案已满一年（归档未满）都不受限制", () => {
    expect(isMatterBeyondLookback({ status: "ARCHIVED", archivedAt: daysAgo(366) }, NOW)).toBe(true);
    expect(isMatterBeyondLookback({ status: "ARCHIVED", closedAt: daysAgo(400), archivedAt: daysAgo(10) }, NOW)).toBe(true);
    expect(isMatterBeyondLookback({ status: "ARCHIVED", archivedAt: daysAgo(30) }, NOW)).toBe(false);
  });

  it("日期缺失视为未满一年", () => {
    expect(isMatterBeyondLookback({ status: "CLOSED", closedAt: null, archivedAt: null }, NOW)).toBe(false);
    expect(isMatterBeyondLookback({ status: "CLOSED" }, NOW)).toBe(false);
  });

  it("默认以当前时刻为基准", () => {
    expect(isMatterBeyondLookback({ status: "CLOSED", closedAt: new Date(Date.now() - 400 * DAY) })).toBe(true);
    expect(isMatterBeyondLookback({ status: "CLOSED", closedAt: new Date(Date.now() - 100 * DAY) })).toBe(false);
  });
});

describe("maskIdNumber", () => {
  it("前 4 后 4，中间固定 8 个星号", () => {
    expect(maskIdNumber("110101199001011234")).toBe("1101********1234");
    expect(maskIdNumber("91310000MA1FL8X92K")).toBe("9131********X92K");
    expect(maskIdNumber("  110101199001011234  ")).toBe("1101********1234");
  });

  it("短号码只保留首 2 位", () => {
    expect(maskIdNumber("12345678")).toBe("12********");
    expect(maskIdNumber("123456789")).toBe("1234********6789");
  });

  it("空值为 null", () => {
    expect(maskIdNumber(null)).toBeNull();
    expect(maskIdNumber(undefined)).toBeNull();
    expect(maskIdNumber("   ")).toBeNull();
  });
});

describe("hasNewOrEscalatedHits", () => {
  const base = { targetId: "m1", matchedField: "name" as const, matchedValue: "甲", matchedName: "甲", severity: "HIGH" as const, reason: "同名" };
  const fresh = (over: Partial<ConflictHitDraft> = {}): ConflictHitDraft => ({ ...base, matchedRatio: 1, hitType: "HISTORICAL_PARTY", targetType: "Matter", matterInfo: null, ...over });

  it("无变化、严重度下降、仅提示文案变化 → 不算新增", () => {
    expect(hasNewOrEscalatedHits([base], [fresh()])).toBe(false);
    expect(hasNewOrEscalatedHits([base], [fresh({ severity: "MEDIUM", reason: "同名（该案已结案或归档满一年，不受原案件限制）" })])).toBe(false);
    expect(hasNewOrEscalatedHits([base], [fresh({ reason: "与案件「M-002」中对方当事人「甲」同名" })])).toBe(false);
    expect(hasNewOrEscalatedHits([base, { ...base, targetId: "m2" }], [fresh()])).toBe(false);
  });

  it("新增命中或严重度上升 → 须重新复核", () => {
    expect(hasNewOrEscalatedHits([], [fresh()])).toBe(true);
    expect(hasNewOrEscalatedHits([base], [fresh(), fresh({ targetId: "m2" })])).toBe(true);
    expect(hasNewOrEscalatedHits([{ ...base, severity: "MEDIUM" }], [fresh()])).toBe(true);
    expect(hasNewOrEscalatedHits([base], [fresh({ matchedName: "甲公司" })])).toBe(true);
  });
});

describe("runConflictCheck 回溯窗口", () => {
  const matterOf = (over: Record<string, unknown> = {}) => ({
    id: "m1", internalCode: "M-001", title: "测试案件", category: "CIVIL_COMMERCIAL", status: "IN_PROGRESS",
    intakeDate: null, cause: null, causeFreeText: null, owner: null, closedAt: null, archivedAt: null, ...over
  });
  const party = (matter: ReturnType<typeof matterOf>, over: Record<string, unknown> = {}) => ({ name: "测试公司", role: "CLIENT_PARTY", standing: null, matter, ...over });
  const OPPOSING = [{ role: "OPPOSING_PARTY" as const, name: "测试公司" }];

  it("结案或归档满一年的案件：命中仍展示，但降为提示级并标注原因", async () => {
    db.party.findMany.mockResolvedValueOnce([party(matterOf({ status: "CLOSED", closedAt: daysAgo(400) }))]);
    const { hits } = await runConflictCheck(OPPOSING, { db: tx, now: NOW });
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("MEDIUM");
    expect(hits[0].reason).toContain("该案已结案或归档满一年，不受原案件限制");
    expect(hits[0].matterInfo?.beyondLookback).toBe(true);
  });

  it("归档满一年同样适用；证件一致的命中也降为提示级", async () => {
    db.party.findMany.mockResolvedValueOnce([party(matterOf({ status: "ARCHIVED", archivedAt: daysAgo(366) }), { idNumber: "91330000123456789X" })]);
    const { hits } = await runConflictCheck([{ role: "OPPOSING_PARTY", name: "测试公司", idNumber: "91330000123456789X" }], { db: tx, now: NOW });
    const idHit = hits.find((h) => h.matchedField === "idNumber");
    expect(idHit?.severity).toBe("MEDIUM");
    expect(hits.every((h) => h.severity === "MEDIUM")).toBe(true);
  });

  it("未满一年的案件命中维持原级别与原文案", async () => {
    db.party.findMany.mockResolvedValueOnce([party(matterOf({ status: "CLOSED", closedAt: daysAgo(100) }))]);
    const { hits } = await runConflictCheck(OPPOSING, { db: tx, now: NOW });
    expect(hits[0].severity).toBe("BLOCKING");
    expect(hits[0].reason).not.toContain("不受原案件限制");
    expect(hits[0].matterInfo?.beyondLookback).toBe(false);
  });

  it("本已不高于提示级的命中不改写文案", async () => {
    db.party.findMany.mockResolvedValueOnce([party(matterOf({ status: "CLOSED", closedAt: daysAgo(400) }), { role: "OPPOSING_PARTY" })]);
    const { hits } = await runConflictCheck(OPPOSING, { db: tx, now: NOW });
    expect(hits[0].severity).toBe("LOW");
    expect(hits[0].reason).not.toContain("不受原案件限制");
  });

  it("所内案源提示不再列出已结案或归档满一年案件的承办律师", async () => {
    const client = (matters: ReturnType<typeof matterOf>[]) => ({ id: "c1", name: "测试公司", idNumberBlind: null, matters, matterLinks: [], intakes: [] });
    const CLIENT = [{ role: "CLIENT_PARTY" as const, name: "测试公司" }];
    const old = matterOf({ id: "m-old", status: "CLOSED", closedAt: daysAgo(400), owner: { name: "张律师" } });
    const recent = matterOf({ id: "m-recent", status: "CLOSED", closedAt: daysAgo(100), owner: { name: "李律师" } });

    db.client.findMany.mockResolvedValueOnce([client([old])]);
    expect((await runConflictCheck(CLIENT, { db: tx, now: NOW })).clientOwnershipNotes).toEqual([]);

    db.client.findMany.mockResolvedValueOnce([client([old, recent])]);
    const notes = (await runConflictCheck(CLIENT, { db: tx, now: NOW })).clientOwnershipNotes;
    expect(notes).toHaveLength(1);
    expect(notes[0].ownerNames).toEqual(["李律师"]);

    db.client.findMany.mockResolvedValueOnce([client([recent])]);
    expect((await runConflictCheck(CLIENT, { db: tx, now: NOW })).clientOwnershipNotes[0].ownerNames).toEqual(["李律师"]);
  });
});
