// @vitest-environment node
/**
 * 第4步（阶段一）：送达事件登记 / 更正 / 作废（内部模块，mock 事务客户端）。
 *
 * 断言要点：草稿一律 PENDING；登记与落账走 createMany + skipDuplicates（防 25P02 毒化事务）；
 * 重复来源键不重复生成；条件不符或缺起算事实即拒绝；更正只重算待核草稿、
 * 已确认期限仅提示复核；作废前须先处置未办结期限。
 * 真库行为另由 scripts/verify-service-events.mts 在回滚事务内验证。
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { MatterCategory, ProcedureType } from "@prisma/client";
import { serviceEventMetaSchema, type ServiceEventMeta } from "@/lib/service-events/vocab";
import type { RuleRow } from "@/lib/service-events/rule-match";
import { deadlineRuleSeeds as v49Seeds } from "../../../prisma/seeds/v49-deadline-rules";
import { deadlineRuleSeedsV50 } from "../../../prisma/seeds/v50-deadline-rules";

const { db } = vi.hoisted(() => ({
  db: { holiday: { findMany: vi.fn(async () => []) } }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn() }));
vi.mock("@/server/timeline/record", () => ({ recordTimelineEvent: vi.fn() }));
vi.mock("@/server/reminders/responsibility", () => ({ responsibilityReady: vi.fn(async () => false) }));
vi.mock("@/server/reminders/access", () => ({
  qualifiedRecipient: vi.fn(async (_db: unknown, _matterId: string, candidate: { id: string } | null) => candidate),
  notifyMissing: vi.fn()
}));
vi.mock("@/server/reminders/schedule", () => ({ retireScheduleReminders: vi.fn() }));

import {
  correctServiceEventTx,
  listServiceEventsData,
  previewCandidatesData,
  registerServiceEventTx,
  voidServiceEventTx
} from "@/server/events/core";
import { auditTx } from "@/server/audit";
import { recordTimelineEvent } from "@/server/timeline/record";
import { retireScheduleReminders } from "@/server/reminders/schedule";

const parse = (v: unknown): ServiceEventMeta | null => {
  const r = serviceEventMetaSchema.safeParse(v);
  return r.success ? r.data : null;
};

const PROCEDURE = {
  id: "p1",
  matterId: "m1",
  type: "FIRST_INSTANCE" as ProcedureType,
  isExternalLead: false,
  leadLawyer: { id: "u1", active: true, role: "LAWYER", roleDefinition: null },
  matter: {
    id: "m1",
    category: "CRIMINAL" as MatterCategory,
    title: "某刑事案",
    internalCode: "LL-2026-001",
    deletedAt: null,
    owner: { id: "u2", active: true, role: "LAWYER", roleDefinition: null }
  }
};

type Seed = {
  code: string;
  name: string;
  description?: string | null;
  triggerLabel: string;
  periodValue: number;
  periodUnit: RuleRow["periodUnit"];
  category: RuleRow["category"];
  legalBasis: string;
  legalBasisUrl?: string | null;
  applicableProcedures: ProcedureType[];
  applicableCategories: MatterCategory[];
  remindDays: number;
  triggerKey: string | null;
  roll: string | null;
};
const RULES: RuleRow[] = [...(deadlineRuleSeedsV50 as Seed[]), ...(v49Seeds as Seed[])].map((s) => ({
  ...s,
  description: s.description ?? null,
  legalBasisUrl: s.legalBasisUrl ?? null,
  id: `rule_${s.code}`,
  verifiedAt: new Date("2026-12-25"),
  enabled: true,
  updatedAt: new Date("2026-12-25")
}));

type AnyFn = (...args: any[]) => Promise<any>;
const fn = (impl: AnyFn) => vi.fn<AnyFn>(impl);

function makeTx(overrides: Record<string, Record<string, ReturnType<typeof fn>>> = {}) {
  return {
    matterProcedure: { findUnique: fn(async () => PROCEDURE) },
    companionEvidenceLink:{findMany:vi.fn(async()=>[]),findFirst:vi.fn(async()=>null),updateMany:vi.fn(),createMany:vi.fn()},
    serviceEvent: {
      createMany: fn(async () => ({ count: 1 })),
      findUnique: fn(async () => ({ id: "ev1", procedureId: "p1" })),
      findMany: fn(async () => [] as unknown[]),
      update: fn(async () => ({}))
    },
    deadlineRule: {
      findMany: fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
        const ids = args?.where?.id?.in;
        return ids ? RULES.filter((r) => ids.includes(r.id)) : RULES;
      })
    },
    task: { findMany: async () => [] }, deadline: {
      createMany: fn(async () => ({ count: 1 })),
      findMany: fn(async () => [] as unknown[]),
      update: fn(async () => ({})),
      count: fn(async () => 0)
    },
    document: {
      findFirst: fn(async () => ({ id: "doc1" }))
    },
    notification: { createMany: fn(async () => ({ count: 1 })) },
    $queryRaw: fn(async () => []),
    ...overrides
  };
}

const meta = (overrides: Partial<ServiceEventMeta> = {}): ServiceEventMeta => ({
  subject: { name: "张某", side: "OUR", standing: "DEFENDANT", domicile: "UNKNOWN", custody: "NO", awardType: "UNKNOWN", unrelatedToOriginalJudgment: "UNKNOWN" },
  method: "DIRECT",
  docType: "JUDGMENT",
  source: { type: "MANUAL" },
  verification: { status: "UNVERIFIED" },
  version: 1,
  versions: [],
  ...overrides
});

const actor = { id: "u1" };

beforeEach(() => {
  vi.clearAllMocks();
});

it("登记并生成草稿：草稿一律 PENDING，登记与落账走 createMany + skipDuplicates", async () => {
  const tx = makeTx();
  tx.deadline.findMany.mockResolvedValueOnce([
    { id: "d1", sourceRuleId: "rule_CRIMINAL_APPEAL_JUDGMENT", title: "刑事上诉/抗诉期（不服一审判决）（张某）", dueAt: new Date("2026-03-12T00:00:00+08:00"), confirmStatus: "PENDING", completed: false, calc: { originalDueAt: "2026-03-12", suggestedDueAt: "2026-03-12", warnings: ["未配置 2026 年放假安排"] } }
  ]);
  const result = await registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    servedDate: "2026-03-02",
    meta: meta(),
    ruleIds: ["rule_CRIMINAL_APPEAL_JUDGMENT"]
  }, parse);

  expect(result.duplicated).toBe(false);
  expect(result.triggerDateKey).toBe("2026-03-02");
  expect(result.drafts).toHaveLength(1);
  expect(result.drafts[0]).toMatchObject({ id: "d1", dueKey: "2026-03-12", rawDueKey: "2026-03-12", confirmStatus: "PENDING" });

  expect(tx.serviceEvent.createMany.mock.calls[0][0]).toMatchObject({ skipDuplicates: true });
  const created = tx.deadline.createMany.mock.calls[0][0];
  expect(created.skipDuplicates).toBe(true);
  expect(created.data).toHaveLength(1);
  expect(created.data[0]).toMatchObject({
    procedureId: "p1",
    confirmStatus: "PENDING",
    originId: "ev1",
    sourceRuleId: "rule_CRIMINAL_APPEAL_JUDGMENT",
    startFact: "接到判决书之日（2026-03-02）"
  });
  expect(created.data[0].dueAt).toEqual(new Date("2026-03-12T00:00:00+08:00"));
  expect(created.data[0].calc.originalDueAt).toBe("2026-03-12");

  // 立即催核：按「期限 + 建议届满日」幂等
  const notify = tx.notification.createMany.mock.calls[0][0];
  expect(notify.skipDuplicates).toBe(true);
  expect(notify.data[0]).toMatchObject({ userId: "u1", title: "待核期限草稿", refType: "DeadlineDraft", refId: "d1" });
  expect(notify.data[0].id).toMatch(/^draftcheck_[0-9a-f]{64}$/);

  const actions = vi.mocked(auditTx).mock.calls.map((c) => (c[1] as { action: string }).action);
  expect(actions).toContain("SERVICE_EVENT_REGISTER");
  expect(actions).toContain("DEADLINE_DRAFT_CREATE");
  expect(vi.mocked(recordTimelineEvent)).toHaveBeenCalledTimes(1);
});

it("重复来源键：返回既有事件与草稿，不重复生成", async () => {
  const tx = makeTx();
  tx.serviceEvent.createMany.mockResolvedValueOnce({ count: 0 });
  tx.deadline.findMany.mockResolvedValueOnce([
    { id: "d1", sourceRuleId: "rule_CRIMINAL_APPEAL_JUDGMENT", title: "既有草稿", dueAt: new Date("2026-03-12T00:00:00+08:00"), confirmStatus: "PENDING", completed: false, calc: null }
  ]);
  const result = await registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    servedDate: "2026-03-02",
    meta: meta(),
    ruleIds: ["rule_CRIMINAL_APPEAL_JUDGMENT"]
  }, parse);
  expect(result.duplicated).toBe(true);
  expect(result.drafts[0].id).toBe("d1");
  expect(tx.deadline.createMany).not.toHaveBeenCalled();
  expect(tx.notification.createMany).not.toHaveBeenCalled();
});

it("选了规则却没有起算事实日期：拒绝，不落库", async () => {
  const tx = makeTx();
  await expect(registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    meta: meta(),
    ruleIds: ["rule_CRIMINAL_APPEAL_JUDGMENT"]
  }, parse)).rejects.toThrow(/送达日或签收时间/);
  expect(tx.serviceEvent.createMany).not.toHaveBeenCalled();
});

it("我方提交缺提交时间、补录缺事实日：拒绝", async () => {
  const tx = makeTx();
  await expect(registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "OUR_SUBMISSION",
    meta: meta({ docType: "APPEAL_COPY" })
  }, parse)).rejects.toThrow(/提交时间/);
  await expect(registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "BACKFILL",
    meta: meta({ docType: "OTHER" })
  }, parse)).rejects.toThrow(/事实日/);
});

it("规则不适用于当前程序或条件明确不符：拒绝", async () => {
  const tx = makeTx();
  await expect(registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    servedDate: "2026-03-02",
    meta: meta(),
    ruleIds: ["rule_FOREIGN_APPEAL"]
  }, parse)).rejects.toThrow(/不适用/);
  await expect(registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    servedDate: "2026-03-02",
    meta: meta({ subject: { name: "张某", side: "OUR", role: "OTHER", domicile: "UNKNOWN", custody: "NO", awardType: "UNKNOWN", unrelatedToOriginalJudgment: "UNKNOWN" } }),
    ruleIds: ["rule_CRIMINAL_VICTIM_PROTEST"]
  }, parse)).rejects.toThrow(/不适用/);
  expect(tx.deadline.createMany).not.toHaveBeenCalled();
});

it("跨源同文同人：只提示合并，不自动合并", async () => {
  const tx = makeTx();
  tx.serviceEvent.findMany.mockResolvedValueOnce([
    {
      id: "ev0",
      kind: "INSTITUTION_SERVICE",
      meta: meta({ source: { type: "EXPRESS", expressId: "e1" } }),
      servedAt: new Date("2026-03-02T00:00:00Z"),
      factDate: null,
      signedAt: null,
      occurredAt: new Date("2026-03-02T01:00:00Z")
    }
  ]);
  const result = await registerServiceEventTx(tx as never, actor, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    servedDate: "2026-03-02",
    meta: meta()
  }, parse);
  expect(result.mergeCandidates).toHaveLength(1);
  expect(result.mergeCandidates[0]).toMatchObject({ id: "ev0", sourceType: "EXPRESS", dateKey: "2026-03-02" });
  expect(result.warnings.join()).toContain("同一文书送达");
});

const existingEvent = {
  id: "ev1",
  procedureId: "p1",
  kind: "INSTITUTION_SERVICE",
  sourceKey: "manual|p1|INSTITUTION_SERVICE|JUDGMENT|name:张某||2026-03-02",
  servedAt: new Date("2026-03-02T00:00:00Z"),
  signedAt: null,
  submittedAt: null,
  factDate: null,
  meta: meta()
};

it("更正：待核草稿按新事实重算；已确认期限不改 dueAt，仅标记待复核并通知", async () => {
  const tx = makeTx();
  tx.serviceEvent.findUnique.mockResolvedValueOnce(existingEvent);
  tx.deadline.findMany.mockResolvedValueOnce([
    { id: "d1", sourceRuleId: "rule_CRIMINAL_APPEAL_JUDGMENT", title: "刑事上诉（张某）", dueAt: new Date("2026-03-12T00:00:00+08:00"), confirmStatus: "PENDING", completed: false, calc: { originalDueAt: "2026-03-12", suggestedDueAt: "2026-03-12", triggerDate: "2026-03-02", warnings: [], corrections: [{ at: "2026-03-03T00:00:00Z", by: "u1", from: "2026-03-11", to: "2026-03-12", reason: "核对回执" }] }, basis: "", startFact: "" },
    { id: "d2", sourceRuleId: "rule_CRIMINAL_APPEAL_JUDGMENT", title: "已确认上诉期", dueAt: new Date("2026-03-12T00:00:00+08:00"), confirmStatus: "CONFIRMED", completed: false, calc: { originalDueAt: "2026-03-12", suggestedDueAt: "2026-03-12", triggerDate: "2026-03-02", warnings: [], corrections: [] }, basis: "", startFact: "" }
  ]);

  const result = await correctServiceEventTx(tx as never, actor, { id: "ev1", reason: "回执载明送达日为 3 月 5 日", servedDate: "2026-03-05" }, parse);

  // 3 月 5 日 + 10 日 = 3 月 15 日（周日），不在押按顺延到 3 月 16 日
  expect(result.updatedDraftIds).toEqual(["d1"]);
  expect(result.recheckIds).toEqual(["d2"]);
  expect(result.version).toBe(2);

  const updates = tx.deadline.update.mock.calls.map((c) => c[0] as { where: { id: string }; data: Record<string, unknown> });
  const draftUpdate = updates.find((u) => u.where.id === "d1")!;
  expect(draftUpdate.data.dueAt).toEqual(new Date("2026-03-16T00:00:00+08:00"));
  expect((draftUpdate.data.calc as { corrections: unknown[] }).corrections).toHaveLength(1);
  const confirmedUpdate = updates.find((u) => u.where.id === "d2")!;
  expect(confirmedUpdate.data.dueAt).toBeUndefined();
  expect((confirmedUpdate.data.calc as { recheck: { suggestedDueAt: string } }).recheck.suggestedDueAt).toBe("2026-03-16");

  expect(vi.mocked(retireScheduleReminders)).toHaveBeenCalledWith(tx, "Deadline", "d1");
  const notified = tx.notification.createMany.mock.calls.map((c) => (c[0] as { data: { title: string }[] }).data[0].title);
  expect(notified).toContain("待核期限草稿");
  expect(notified).toContain("已确认期限待复核");

  // 更正留版本
  const eventUpdate = tx.serviceEvent.update.mock.calls[0][0] as { data: { meta: ServiceEventMeta; sourceKey: string } };
  expect(eventUpdate.data.meta.version).toBe(2);
  expect(eventUpdate.data.meta.versions).toHaveLength(1);
  expect(eventUpdate.data.meta.versions[0].reason).toBe("回执载明送达日为 3 月 5 日");
  expect(eventUpdate.data.sourceKey).toContain("2026-03-05");
});

it("更正：建议日与已确认期限现值一致时不打扰", async () => {
  const tx = makeTx();
  tx.serviceEvent.findUnique.mockResolvedValueOnce(existingEvent);
  tx.deadline.findMany.mockResolvedValueOnce([
    { id: "d2", sourceRuleId: "rule_CRIMINAL_APPEAL_JUDGMENT", title: "已确认上诉期", dueAt: new Date("2026-03-12T00:00:00+08:00"), confirmStatus: "CONFIRMED", completed: false, calc: { originalDueAt: "2026-03-12", suggestedDueAt: "2026-03-12", warnings: [], corrections: [] }, basis: "", startFact: "" }
  ]);
  const result = await correctServiceEventTx(tx as never, actor, { id: "ev1", reason: "补记备注", meta: meta({ notes: "已核对" }) }, parse);
  expect(result.recheckIds).toEqual([]);
  expect(tx.deadline.update).not.toHaveBeenCalled();
});

it("更正：旧页面不得覆盖其他人的签收核对", async () => {
  const tx = makeTx();
  tx.serviceEvent.findUnique.mockResolvedValueOnce({ ...existingEvent, meta: meta({ version: 2 }) });
  await expect(correctServiceEventTx(tx as never, actor, {
    id: "ev1", reason: "补记备注", meta: meta({ version: 1, notes: "已核对" })
  }, parse)).rejects.toThrow(/送达记录已更新/);
  expect(tx.serviceEvent.update).not.toHaveBeenCalled();
});

it("更正：无实际变化即拒绝", async () => {
  const tx = makeTx();
  tx.serviceEvent.findUnique.mockResolvedValueOnce(existingEvent);
  await expect(correctServiceEventTx(tx as never, actor, { id: "ev1", reason: "误操作" }, parse)).rejects.toThrow(/未检测到更正内容/);
  expect(tx.serviceEvent.update).not.toHaveBeenCalled();
});

it("作废：尚有未办结期限时拒绝", async () => {
  const tx = makeTx();
  tx.serviceEvent.findUnique.mockResolvedValueOnce({ id: "ev1", procedureId: "p1", meta: meta() });
  tx.deadline.count.mockResolvedValueOnce(2);
  await expect(voidServiceEventTx(tx as never, actor, { id: "ev1", reason: "登记错误" }, parse)).rejects.toThrow(/未处置的期限/);
  expect(tx.serviceEvent.update).not.toHaveBeenCalled();
});

it("作废：期限已全部处置后记录保留并标注理由", async () => {
  const tx = makeTx();
  tx.serviceEvent.findUnique.mockResolvedValueOnce({ id: "ev1", procedureId: "p1", meta: meta() });
  const result = await voidServiceEventTx(tx as never, actor, { id: "ev1", reason: "登记错误" }, parse);
  expect(result.eventId).toBe("ev1");
  const update = tx.serviceEvent.update.mock.calls[0][0] as { data: { meta: ServiceEventMeta } };
  expect(update.data.meta.voided).toMatchObject({ by: "u1", reason: "登记错误" });
  expect(update.data.meta.version).toBe(2);
  const actions = vi.mocked(auditTx).mock.calls.map((c) => (c[1] as { action: string }).action);
  expect(actions).toContain("SERVICE_EVENT_VOID");
});

it("送达事件拒绝引用跨案材料，无材料读取权限时隐藏附件 ID", async () => {
  const tx = makeTx();
  tx.document.findFirst.mockResolvedValueOnce(null);
  await expect(
    registerServiceEventTx(
      tx as never,
      actor,
      {
        procedureId: "p1",
        kind: "INSTITUTION_SERVICE",
        servedDate: "2026-03-02",
        meta: meta({ source: { type: "MANUAL", documentId: "doc_other_matter" } })
      },
      parse
    )
  ).rejects.toThrow(/案件材料不存在或不属于本案/);

  tx.serviceEvent.findMany.mockResolvedValueOnce([
    {
      id: "ev1",
      kind: "INSTITUTION_SERVICE",
      occurredAt: new Date("2026-03-02T01:00:00Z"),
      servedAt: new Date("2026-03-02T00:00:00Z"),
      factDate: null,
      signedAt: null,
      submittedAt: null,
      meta: meta({ source: { type: "MANUAL", documentId: "doc1", receiptRef: "R-1" } }),
      deadlines: []
    }
  ]);
  const masked = await listServiceEventsData(tx as never, "p1", parse, { includeAttachments: false });
  expect(masked[0].meta.source.documentId).toBeNull();
  expect(masked[0].meta.source.receiptRef).toBe("R-1");
});

it("v49 常用规则预览与登记：民事答辩+管辖异议自动预勾选、住所未知记录并列涉外日、更正事件时答辩与管辖草稿同步重算", async () => {
  const civilProc = {
    ...PROCEDURE,
    matter: { ...PROCEDURE.matter, category: "CIVIL_COMMERCIAL" as MatterCategory, title: "某买卖合同案" }
  };
  const tx = makeTx({
    matterProcedure: { findUnique: fn(async () => civilProc) }
  });

  // 1. 住所未知收到起诉状副本：预勾选一审答辩 + 管辖异议（15 日），并列涉外 30 日
  const unknownPreview = await previewCandidatesData(tx as never, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    docType: "COMPLAINT_COPY",
    subject: {
      name: "乙公司",
      side: "OUR",
      standing: "DEFENDANT",
      domicile: "UNKNOWN",
      custody: "UNKNOWN",
      awardType: "UNKNOWN",
      unrelatedToOriginalJudgment: "UNKNOWN"
    },
    servedDate: "2026-04-01"
  });
  const autoCodes = unknownPreview.candidates.filter((c) => c.status === "AUTO").map((c) => c.code);
  expect(autoCodes).toEqual(["CIVIL_DEFENSE_FIRST", "CIVIL_JURISDICTION_OBJECTION"]);
  const defensePreview = unknownPreview.candidates.find((c) => c.code === "CIVIL_DEFENSE_FIRST")!;
  expect(defensePreview.draft?.dueKey).toBe("2026-04-16");
  expect(defensePreview.draft?.warnings.join()).toContain("2026-05-01");

  // 2. 涉外被告收到起诉状副本：管辖异议预览到期日直接沿用涉外一审答辩 30 日
  const foreignPreview = await previewCandidatesData(tx as never, {
    procedureId: "p1",
    kind: "INSTITUTION_SERVICE",
    docType: "COMPLAINT_COPY",
    subject: {
      name: "境外乙公司",
      side: "OUR",
      standing: "DEFENDANT",
      domicile: "FOREIGN",
      custody: "UNKNOWN",
      awardType: "UNKNOWN",
      unrelatedToOriginalJudgment: "UNKNOWN"
    },
    servedDate: "2026-04-01"
  });
  expect(foreignPreview.candidates.find((c) => c.code === "CIVIL_JURISDICTION_OBJECTION")?.draft?.dueKey).toBe("2026-05-01");

  // 3. 更正起诉状送达日：待核的一审答辩与管辖异议草稿同步重算到新到期日
  tx.serviceEvent.findUnique.mockResolvedValueOnce({
    ...existingEvent,
    servedAt: new Date("2026-04-01T00:00:00Z"),
    meta: meta({
      docType: "COMPLAINT_COPY",
      subject: {
        name: "乙公司",
        side: "OUR",
        standing: "DEFENDANT",
        domicile: "DOMESTIC",
        custody: "UNKNOWN",
        awardType: "UNKNOWN",
        unrelatedToOriginalJudgment: "UNKNOWN"
      }
    })
  });
  tx.deadline.findMany.mockResolvedValueOnce([
    {
      id: "d_def",
      sourceRuleId: "rule_CIVIL_DEFENSE_FIRST",
      title: "一审答辩期（乙公司）",
      dueAt: new Date("2026-04-16T00:00:00+08:00"),
      confirmStatus: "PENDING",
      completed: false,
      calc: { originalDueAt: "2026-04-16", suggestedDueAt: "2026-04-16", triggerDate: "2026-04-01", warnings: [], corrections: [] },
      basis: "",
      startFact: ""
    },
    {
      id: "d_jur",
      sourceRuleId: "rule_CIVIL_JURISDICTION_OBJECTION",
      title: "管辖权异议（乙公司）",
      dueAt: new Date("2026-04-16T00:00:00+08:00"),
      confirmStatus: "PENDING",
      completed: false,
      calc: { originalDueAt: "2026-04-16", suggestedDueAt: "2026-04-16", triggerDate: "2026-04-01", warnings: [], corrections: [] },
      basis: "",
      startFact: ""
    }
  ]);

  const corrected = await correctServiceEventTx(
    tx as never,
    actor,
    { id: "ev1", reason: "送达回证核实为 4 月 3 日", servedDate: "2026-04-03" },
    parse
  );
  expect(corrected.updatedDraftIds.sort()).toEqual(["d_def", "d_jur"]);
  const updates = tx.deadline.update.mock.calls.map((c) => c[0] as { where: { id: string }; data: { dueAt?: Date } });
  // 2026-04-03 + 15 日 = 2026-04-18（周六）→ 顺延至 2026-04-20（周一），管辖异议同步沿用 2026-04-20
  expect(updates.find((u) => u.where.id === "d_def")?.data.dueAt).toEqual(new Date("2026-04-20T00:00:00+08:00"));
  expect(updates.find((u) => u.where.id === "d_jur")?.data.dueAt).toEqual(new Date("2026-04-20T00:00:00+08:00"));
});
