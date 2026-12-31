// @vitest-environment node
/**
 * 第4步（阶段二）：快递与法院短信来源接入测试。
 *
 * 覆盖设计稿要求的：
 * - 快递取轨迹时间与快照，绝不取刷新时间（lastUpdateAt）；签收与短信仅作线索；
 * - 退签 / 退回：登记前拦截 + 已登记后物流刷新变退签时标记事件与期限待复核（不覆盖已确认 dueAt）；
 * - 同件多期限：单事件多规则草稿 + 同一快递/同一短信下多份文书或多受送达人分别登记，相同明细幂等防重；
 * - 跨源重复：同程序同文种同主体跨快递/短信/手工登记时返回 mergeCandidates 提示合并，不自动合并；
 * - 歧义选程序、附件材料读权限隔离、已关联台账的快递/短信禁删保护。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatterCategory, ProcedureType } from "@prisma/client";
import { extractExpressClue, isExpressReturned, parseTraceInstant } from "@/lib/service-events/express-traces";
import { serviceEventMetaSchema, type ServiceEventMeta } from "@/lib/service-events/vocab";
import type { RuleRow } from "@/lib/service-events/rule-match";
import { deadlineRuleSeeds as v49Seeds } from "../../../prisma/seeds/v49-deadline-rules";
import { deadlineRuleSeedsV50 } from "../../../prisma/seeds/v50-deadline-rules";

type AnyFn = (...args: any[]) => Promise<any>;

const { db } = vi.hoisted(() => ({
  db: { holiday: { findMany: vi.fn(async () => []) } }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn(), audit: vi.fn() }));
vi.mock("@/server/timeline/record", () => ({ recordTimelineEvent: vi.fn() }));
vi.mock("@/server/reminders/responsibility", () => ({ responsibilityReady: vi.fn(async () => false) }));
vi.mock("@/server/reminders/access", () => ({
  qualifiedRecipient: vi.fn(async (_db: unknown, _matterId: string, candidate: { id: string } | null) => candidate),
  notifyMissing: vi.fn()
}));
vi.mock("@/server/reminders/schedule", () => ({
  retireScheduleReminders: vi.fn(),
  refreshScheduleReminderAfterSave: vi.fn()
}));
vi.mock("@/lib/archive/guard", () => ({
  assertMatterWritable: vi.fn(async () => {})
}));

import {
  assertExpressNotLinkedToServiceEvent,
  flagExpressReturnedEventsTx,
  parseEventMetaOrNull,
  registerExpressServiceEventTx
} from "@/server/express/service-event";
import {
  assertSmsNotLinkedToServiceEvent,
  inferServiceDocTypeFromSms,
  registerSmsServiceEventCore
} from "@/server/sms/confirm-core";
import { auditTx } from "@/server/audit";

const fn = (impl?: AnyFn) => (impl ? vi.fn<AnyFn>(impl) : vi.fn<AnyFn>());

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
  triggerKey?: string | null;
  roll?: string | null;
};

const RULES: RuleRow[] = [...(deadlineRuleSeedsV50 as Seed[]), ...(v49Seeds as Seed[])].map((s) => ({
  ...s,
  description: s.description ?? null,
  legalBasisUrl: s.legalBasisUrl ?? null,
  triggerKey: s.triggerKey ?? null,
  roll: s.roll ?? null,
  id: `rule_${s.code}`,
  verifiedAt: new Date("2026-12-25"),
  enabled: true,
  updatedAt: new Date("2026-12-25")
}));

function makeStatefulTx(opts?: {
  category?: MatterCategory;
  procedureType?: ProcedureType;
  procedures?: { id: string; caseNumber: string | null; type?: ProcedureType }[];
}) {
  const category = opts?.category ?? "CIVIL_COMMERCIAL";
  const procs = (opts?.procedures ?? [{ id: "p1", caseNumber: "（2026）粤01民初100号", type: opts?.procedureType ?? "FIRST_INSTANCE" }]).map(
    (p) => ({
      id: p.id,
      matterId: "m1",
      caseNumber: p.caseNumber,
      type: (p.type ?? opts?.procedureType ?? "FIRST_INSTANCE") as ProcedureType,
      isExternalLead: false,
      leadLawyer: { id: "u_lead", active: true, role: "LAWYER", roleDefinition: null },
      matter: {
        id: "m1",
        category,
        title: "阶段二测试案件",
        internalCode: "LL-2026-S2",
        deletedAt: null,
        owner: { id: "u_owner", active: true, role: "LAWYER", roleDefinition: null }
      }
    })
  );

  const events: {
    id: string;
    procedureId: string;
    kind: string;
    sourceKey: string;
    servedAt: Date | null;
    signedAt: Date | null;
    submittedAt: Date | null;
    factDate: Date | null;
    meta: ServiceEventMeta;
    occurredAt: Date;
  }[] = [];
  const deadlines: {
    id: string;
    procedureId: string;
    originId: string | null;
    sourceRuleId: string | null;
    sourceDocumentId: string | null;
    title: string;
    dueAt: Date;
    confirmStatus: string;
    completed: boolean;
    calc: unknown;
  }[] = [];

  return {
    events,
    deadlines,
    expressTracking: { findUnique: fn() },
    smsMessage: { findUnique: fn() },
    smsInboundFile: { findUnique: fn() },
    smsSuggestion: { findUnique: fn() },
    matterProcedure: {
      findMany: fn(async () => procs.map((p) => ({ id: p.id, caseNumber: p.caseNumber }))),
      findUnique: fn(async ({ where }: { where: { id: string } }) => procs.find((p) => p.id === where.id) ?? null)
    },
    serviceEvent: {
      createMany: fn(async ({ data }: { data: any[] }) => {
        let count = 0;
        for (const item of data) {
          if (events.some((e) => e.sourceKey === item.sourceKey)) continue;
          events.push({
            id: `ev_${events.length + 1}`,
            procedureId: item.procedureId,
            kind: item.kind,
            sourceKey: item.sourceKey,
            servedAt: item.servedAt ?? null,
            signedAt: item.signedAt ?? null,
            submittedAt: item.submittedAt ?? null,
            factDate: item.factDate ?? null,
            meta: serviceEventMetaSchema.parse(item.meta),
            occurredAt: new Date("2026-03-03T02:00:00Z")
          });
          count++;
        }
        return { count };
      }),
      findUnique: fn(async ({ where }: { where: { id?: string; sourceKey?: string } }) => {
        return events.find((e) => (where.id ? e.id === where.id : e.sourceKey === where.sourceKey)) ?? null;
      }),
      findMany: fn(async ({ where }: { where?: any }) => {
        return events
          .filter((e) => {
            if (where?.procedureId && e.procedureId !== where.procedureId) return false;
            if (where?.id?.not && e.id === where.id.not) return false;
            return true;
          })
          .map((e) => ({
            ...e,
            deadlines: deadlines.filter((d) => d.originId === e.id)
          }));
      }),
      update: fn(async ({ where, data }: { where: { id: string }; data: any }) => {
        const target = events.find((e) => e.id === where.id);
        if (target && data.meta) target.meta = serviceEventMetaSchema.parse(data.meta);
        return target;
      })
    },
    deadlineRule: {
      findMany: fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
        const ids = args?.where?.id?.in;
        return ids ? RULES.filter((r) => ids.includes(r.id)) : RULES;
      })
    },
    deadline: {
      createMany: fn(async ({ data }: { data: any[] }) => {
        let count = 0;
        for (const item of data) {
          if (item.originId && deadlines.some((d) => d.originId === item.originId && d.sourceRuleId === item.sourceRuleId)) {
            continue;
          }
          deadlines.push({
            id: `dl_${deadlines.length + 1}`,
            procedureId: item.procedureId,
            originId: item.originId ?? null,
            sourceRuleId: item.sourceRuleId ?? null,
            sourceDocumentId: item.sourceDocumentId ?? null,
            title: item.title,
            dueAt: item.dueAt,
            confirmStatus: item.confirmStatus,
            completed: false,
            calc: item.calc
          });
          count++;
        }
        return { count };
      }),
      findMany: fn(async ({ where }: { where?: { originId?: string } }) =>
        deadlines.filter((d) => (!where?.originId || d.originId === where.originId))
      ),
      update: fn(async ({ where, data }: { where: { id: string }; data: any }) => {
        const target = deadlines.find((d) => d.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      }),
      count: fn(async () => 0)
    },
    document: { findFirst: fn(async () => ({ id: "doc_in_matter" })) },
    notification: { createMany: fn(async () => ({ count: 1 })) },
    $queryRaw: fn(async () => [])
  };
}

const subject = (overrides: Partial<ServiceEventMeta["subject"]> = {}): ServiceEventMeta["subject"] => ({
  name: "甲公司",
  side: "OUR",
  standing: "DEFENDANT",
  domicile: "FOREIGN",
  custody: "UNKNOWN",
  awardType: "UNKNOWN",
  unrelatedToOriginalJudgment: "UNKNOWN",
  ...overrides
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("快递轨迹解析：取轨迹时间与快照，识别退签，绝不取刷新时间", () => {
  it.each(["运输中", "待签收", "尚未被签收", "请凭签收码领取", "签收失败"])("状态显示已签收但轨迹为%s时不推定签收人或时刻", desc => {
    const clue = extractExpressClue({
      direction: "INBOUND", lastState: "已签收", recipient: "预留收件人",
      tracesJson: [{ time: "2026-12-01 01:23:45", desc }]
    });
    expect(clue).toMatchObject({ signedBy: null, signedAt: null, traceTime: null });
  });

  it("预约揽收及中转均不证明交邮，日期溢出不能自动进位", () => {
    const clue = extractExpressClue({
      direction: "OUTBOUND",
      tracesJson: [
        { time: "2026-12-01 09:30", desc: "待揽收" },
        { time: "2026-12-01 18:20", desc: "到达中转站" }
      ]
    });
    expect(clue.submittedAt).toBeNull();
    expect(parseTraceInstant("2026-11-31 09:30")).toBeNull();
    expect(parseTraceInstant("2026-11-31T09:30:00+08:00")).toBeNull();
    expect(parseTraceInstant("2026-12-01T01:23:45+08:00")?.toISOString()).toBe("2026-11-30T17:23:45.000Z");
  });

  it("按北京时间解析无时区轨迹时刻，签收人从轨迹提取", () => {
    expect(parseTraceInstant("2026-03-02 23:30:00")?.toISOString()).toBe("2026-03-02T15:30:00.000Z");
    const clue = extractExpressClue({
      direction: "INBOUND",
      lastState: "已签收",
      recipient: "前台",
      tracesJson: [
        { time: "2026-03-02 23:30:00", desc: "快件已签收，签收人：档案室王某，感谢使用EMS" },
        { time: "2026-03-01 10:00:00", desc: "法院专递已揽收" }
      ]
    });
    expect(clue.returned).toBe(false);
    expect(clue.signedAt?.toISOString()).toBe("2026-03-02T15:30:00.000Z");
    expect(clue.signedBy).toBe("档案室王某");
    expect(clue.traceTime).toBe("2026-03-02 23:30:00");
    expect(clue.tracesSnapshot).toHaveLength(2);
  });

  it("寄出快递取最早揽收轨迹时间作为交邮时刻", () => {
    const clue = extractExpressClue({
      direction: "OUTBOUND",
      lastState: "已签收",
      tracesJson: [
        { time: "2026-03-04 11:00:00", desc: "法院收发室已签收" },
        { time: "2026-03-02 17:45:00", desc: "顺丰速运已收取快件（已揽件）" }
      ]
    });
    expect(clue.submittedAt?.toISOString()).toBe("2026-03-02T09:45:00.000Z");
    expect(clue.traceTime).toBe("2026-03-02 17:45:00");
  });

  it("兼容存量库 { traces: [{ time, state }] } 对象包装结构，正常提取轨迹与签收时间", () => {
    const clue = extractExpressClue({
      direction: "INBOUND",
      lastState: "已签收",
      tracesJson: {
        traces: [
          { time: "2026-08-22T01:43:50.224Z", state: "已收件" },
          { time: "2026-08-23T01:43:50.224Z", state: "已签收" }
        ]
      }
    });
    expect(clue.tracesSnapshot).toEqual([
      { time: "2026-08-22T01:43:50.224Z", desc: "已收件" },
      { time: "2026-08-23T01:43:50.224Z", desc: "已签收" }
    ]);
    expect(clue.signedAt?.toISOString()).toBe("2026-08-23T01:43:50.224Z");
  });

  it("退签 / 退回 / 轨迹拒收均识别为 returned", () => {
    expect(isExpressReturned("退签", []).returned).toBe(true);
    expect(isExpressReturned("退回", []).returned).toBe(true);
    expect(
      isExpressReturned("疑难件", [{ time: "2026-03-05 10:00:00", desc: "收件人拒收，快件退回寄件人" }]).returned
    ).toBe(true);
  });
});

describe("快递与短信来源接入：退签、同件多期限、跨源重复与权限边界", () => {
  it("快递签收登记：取轨迹时间而非刷新时间，签收仅作线索，同件可生成多条期限且重复登记幂等", async () => {
    const tx = makeStatefulTx();
    tx.expressTracking.findUnique.mockResolvedValue({
      id: "exp_1",
      matterId: "m1",
      trackingNo: "EMS123456789CN",
      direction: "INBOUND",
      purpose: "（2026）粤01民初100号 法院寄送起诉状副本及举证通知书",
      recipient: "甲公司",
      lastState: "已签收",
      // 模拟极晚的刷新时间（若被误取，起算日会变成 2026-03-29）
      lastUpdateAt: new Date("2026-03-29T10:00:00+08:00"),
      tracesJson: [{ time: "2026-04-01 15:20:00", desc: "已签收，签收人：法务部" }]
    });

    // 同件事件 1：起诉状副本 → 同时生成涉外一审答辩 + 管辖异议两条 PENDING 草稿
    const first = await registerExpressServiceEventTx(tx as never, { id: "u1" }, {
      expressId: "exp_1",
      docType: "COMPLAINT_COPY",
      subject: subject(),
      ruleIds: ["rule_FOREIGN_DEFENSE_FIRST", "rule_CIVIL_JURISDICTION_OBJECTION"]
    });
    expect(first.duplicated).toBe(false);
    expect(first.clueUsed).toBe(true);
    expect(first.triggerDateKey).toBe("2026-04-01"); // 取自轨迹 2026-04-01，绝非刷新日 2026-03-29
    expect(first.drafts).toHaveLength(2);
    expect(first.drafts.every((d) => d.confirmStatus === "PENDING")).toBe(true);
    expect(first.warnings.join()).toContain("仅作线索");
    expect(tx.events[0].meta.verification.status).toBe("UNVERIFIED");
    expect(tx.events[0].meta.source).toMatchObject({
      type: "EXPRESS",
      expressId: "exp_1",
      trackingNo: "EMS123456789CN",
      signedBy: "法务部",
      traceTime: "2026-04-01 15:20:00"
    });
    expect(tx.events[0].meta.source.tracesSnapshot).toHaveLength(1);

    // 同一快递包裹内的第二份文书（举证通知书）→ 可正常登记第 2 个事件与草稿（同件多期限）
    const secondDoc = await registerExpressServiceEventTx(tx as never, { id: "u1" }, {
      expressId: "exp_1",
      docType: "EVIDENCE_NOTICE",
      subject: subject(),
      ruleIds: ["rule_EVIDENCE_DEADLINE_FIRST"]
    });
    expect(secondDoc.duplicated).toBe(false);
    expect(secondDoc.drafts).toHaveLength(1);
    expect(tx.events).toHaveLength(2);
    expect(tx.deadlines).toHaveLength(3);

    // 完全相同明细重复提交 → 幂等返回既有事件，不重复建草稿
    const replay = await registerExpressServiceEventTx(tx as never, { id: "u1" }, {
      expressId: "exp_1",
      docType: "COMPLAINT_COPY",
      subject: subject(),
      ruleIds: ["rule_FOREIGN_DEFENSE_FIRST", "rule_CIVIL_JURISDICTION_OBJECTION"]
    });
    expect(replay.duplicated).toBe(true);
    expect(replay.eventId).toBe(first.eventId);
    expect(tx.deadlines).toHaveLength(3);
  });

  it("退签拦截与退签后发联动：退签件拒绝登记；已确认期限所涉快递刷新为退签时标记待复核而不改 dueAt", async () => {
    const tx = makeStatefulTx();
    tx.expressTracking.findUnique.mockResolvedValueOnce({
      id: "exp_ret",
      matterId: "m1",
      trackingNo: "SF999888777",
      direction: "INBOUND",
      purpose: "送达判决书",
      recipient: "甲公司",
      lastState: "退签",
      tracesJson: [{ time: "2026-04-02 10:00:00", desc: "收件人拒收退回" }]
    });
    await expect(
      registerExpressServiceEventTx(tx as never, { id: "u1" }, {
        expressId: "exp_ret",
        docType: "JUDGMENT",
        subject: subject(),
        ruleIds: ["rule_FOREIGN_APPEAL"]
      })
    ).rejects.toThrow(/退签\/退回/);
    expect(tx.events).toHaveLength(0);

    // 先以正常「已签收」登记并将草稿置为 CONFIRMED，随后物流刷新变更为「退签」
    tx.expressTracking.findUnique.mockResolvedValueOnce({
      id: "exp_flip",
      matterId: "m1",
      trackingNo: "SF111222333",
      direction: "INBOUND",
      purpose: "（2026）粤01民初100号 判决书",
      recipient: "甲公司",
      lastState: "已签收",
      tracesJson: [{ time: "2026-04-01 09:00:00", desc: "已签收" }]
    });
    const reg = await registerExpressServiceEventTx(tx as never, { id: "u1" }, {
      expressId: "exp_flip",
      docType: "JUDGMENT",
      subject: subject(),
      ruleIds: ["rule_FOREIGN_APPEAL"]
    });
    tx.deadlines[0].confirmStatus = "CONFIRMED";
    const originalDue = tx.deadlines[0].dueAt.getTime();

    const flagged = await flagExpressReturnedEventsTx(
      tx as never,
      { id: "u1" },
      {
        matterId: "m1",
        expressId: "exp_flip",
        trackingNo: "SF111222333",
        state: "退签",
        tracesSnapshot: [{ time: "2026-04-03 16:00:00", desc: "异常更正：快件退签退回" }]
      },
      parseEventMetaOrNull
    );
    expect(flagged.flaggedEventIds).toEqual([reg.eventId]);
    expect(flagged.flaggedDeadlineIds).toEqual([tx.deadlines[0].id]);
    expect(tx.events[0].meta.verification.status).toBe("NEEDS_CHECK");
    expect(tx.events[0].meta.version).toBe(2);
    expect(tx.deadlines[0].dueAt.getTime()).toBe(originalDue); // 已确认期限绝不静默覆盖 dueAt
    expect((tx.deadlines[0].calc as { recheck?: { reason: string } }).recheck?.reason).toContain("退签");
    const actions = vi.mocked(auditTx).mock.calls.map((c) => (c[1] as { action: string }).action);
    expect(actions).toContain("SERVICE_EVENT_RECHECK_FLAG");
    expect(actions).toContain("DEADLINE_RECHECK_FLAG");
    expect(tx.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ title: "退件关联期限待复核", content: expect.stringContaining("未变") })]
    }));
    const repeated = await flagExpressReturnedEventsTx(
      tx as never, { id: "u1" },
      { matterId: "m1", expressId: "exp_flip", trackingNo: "SF111222333", state: "退签", tracesSnapshot: [] },
      parseEventMetaOrNull
    );
    expect(repeated).toEqual({ flaggedEventIds: [], flaggedDeadlineIds: [] });
    expect(tx.events[0].meta.version).toBe(2);
  });

  it("法院短信来源与跨源重复提示：记录来件/附件/建议/原文位置，无材料读权限不挂 documentId，跨源同文同人提示合并", async () => {
    expect(inferServiceDocTypeFromSms("民事判决书")).toBe("JUDGMENT");
    expect(inferServiceDocTypeFromSms("执行异议裁定书")).toBe("ENFORCEMENT_OBJECTION_RULING");

    const tx = makeStatefulTx({
      procedures: [
        { id: "p1", caseNumber: "（2026）粤01民初100号" },
        { id: "p2", caseNumber: "（2026）粤01民初200号" }
      ]
    });

    // 先由快递在 p2 登记同一判决书送达给甲公司
    tx.expressTracking.findUnique.mockResolvedValueOnce({
      id: "exp_same",
      matterId: "m1",
      trackingNo: "EMS000111",
      direction: "INBOUND",
      purpose: "（2026）粤01民初200号 判决书",
      recipient: "甲公司",
      lastState: "已签收",
      tracesJson: [{ time: "2026-04-01 10:00:00", desc: "已签收" }]
    });
    await registerExpressServiceEventTx(tx as never, { id: "u1" }, {
      expressId: "exp_same",
      docType: "JUDGMENT",
      subject: subject(),
      ruleIds: []
    });

    // 多程序案号不命中时须由律师显式指定程序（歧义选程序）
    tx.smsMessage.findUnique.mockResolvedValue({
      id: "sms_1",
      matchedMatterId: "m1",
      smsType: "JUDGMENT_NOTICE",
      rawText: "【广州法院】向您电子送达判决书",
      receivedAt: new Date("2026-04-02T03:00:00Z"),
      parsedJson: { caseNumbers: ["（2026）粤01民初999号"], summary: "电子送达民事判决书" }
    });
    tx.smsInboundFile.findUnique.mockResolvedValue({
      id: "file_1",
      smsId: "sms_1",
      documentId: "doc_in_matter",
      docType: "民事判决书",
      originalName: "judgment.pdf",
      displayName: "一审判决书.pdf",
      downloadedAt: new Date("2026-04-02T03:10:00Z")
    });
    tx.smsSuggestion.findUnique.mockResolvedValue({
      id: "sug_1",
      smsId: "sms_1",
      fileId: "file_1",
      sourcePage: 12,
      sourceExcerpt: "如不服本判决，可在判决书送达之日起三十日内上诉",
      suggestedValue: "上诉期",
      payload: {}
    });

    await expect(
      registerSmsServiceEventCore(tx as never, {
        smsId: "sms_1",
        actor: { id: "u1", role: "LAWYER" },
        fileId: "file_1",
        suggestionId: "sug_1",
        subject: subject()
      })
    ).rejects.toThrow(/指定程序/);

    // 指定 p2 且无材料读权限（canLinkDocument=false）：不挂 documentId，命中跨源 EXPRESS 合并提示
    const before = await registerSmsServiceEventCore(tx as never, {
      smsId: "sms_1",
      actor: { id: "u1", role: "CUSTOM" },
      procedureId: "p2",
      fileId: "file_1",
      suggestionId: "sug_1",
      subject: subject(),
      canLinkDocument: false,
      ruleIds: ["rule_FOREIGN_APPEAL"]
    });
    expect(before.needsResolution).toBe(true);
    expect(before.drafts).toHaveLength(0);
    expect(before.warnings.join()).toContain("同一文书送达");
    const smsRes = await registerSmsServiceEventCore(tx as never, {
      smsId: "sms_1",
      actor: { id: "u1", role: "CUSTOM" },
      resolution:"DISTINCT",procedureId: "p2",
      fileId: "file_1",
      suggestionId: "sug_1",
      subject: subject(),
      canLinkDocument: false,
      ruleIds: ["rule_FOREIGN_APPEAL"]
    });
    expect(smsRes.procedureId).toBe("p2");
    expect(smsRes.clueUsed).toBe(true);
    expect(smsRes.drafts).toHaveLength(1);
    expect(smsRes.drafts[0].confirmStatus).toBe("PENDING");
    expect(smsRes.mergeCandidates).toHaveLength(1);
    expect(smsRes.mergeCandidates[0]).toMatchObject({ sourceType: "EXPRESS" });
    expect(smsRes.needsResolution).toBeFalsy();

    const smsEvent = tx.events.find((e) => e.id === smsRes.eventId)!;
    expect(smsEvent.meta.source).toMatchObject({
      type: "SMS",
      smsId: "sms_1",
      smsFileId: "file_1",
      suggestionId: "sug_1",
      sourcePage: 12,
      documentId: null
    });
    expect(smsEvent.meta.source.sourceExcerpt).toContain("三十日内上诉");

    // 已关联文书送达台账的快递与短信均禁止删除
    await expect(assertExpressNotLinkedToServiceEvent(tx as never, "exp_same", "m1")).rejects.toThrow(/文书送达台账/);
    await expect(assertSmsNotLinkedToServiceEvent(tx as never, "sms_1", "m1")).rejects.toThrow(/文书送达台账/);
  });
});
