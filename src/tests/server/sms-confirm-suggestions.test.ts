// @vitest-environment node
// B3 确认层回归（2026-12-23 九项修复 P1-01/P2-6/P2-7/P2-8）：
// 责任记录只由触发器建立（无 raw INSERT）、同批不同事项各自创建并关联、
// 完全重复事项复用、程序按案号归属歧义交律师指定、ORGANIZED 不计 DOC_TYPE。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SmsSuggestion } from "@prisma/client";

const { db, tx, session, filing } = vi.hoisted(() => {
  const tx = {
    smsSuggestion: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    smsMessage: { findUnique: vi.fn(), update: vi.fn() },
    hearing: { create: vi.fn(), findUnique: vi.fn() },
    deadline: { create: vi.fn(), findUnique: vi.fn() },
    matterProcedure: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    $executeRaw: vi.fn(() => { throw new Error("责任记录只由数据库触发器建立，应用层不得 raw INSERT"); })
  };
  return {
    tx,
    db: {
      smsInboundFile:{count:vi.fn(async()=>0)},
      smsSuggestion: { findMany: vi.fn(), count: vi.fn() },
      smsMessage: { updateMany: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx))
    },
    session: { requireSession: vi.fn() },
    filing: { fileSmsInboundFilesToMatter: vi.fn() }
  };
});
vi.mock("@/server/intakes/workflow",()=>({currentActor:vi.fn()}));
vi.mock("@/server/events/core",()=>({loadProcedureContext:vi.fn(),notifyDraftReviewTx:vi.fn()}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: session.requireSession }));
vi.mock("@/lib/permissions", () => ({ assertCanHandleMatter: vi.fn(), assertCanAssociateMatter: vi.fn() }));
vi.mock("@/lib/archive/guard", () => ({ assertMatterWritable: vi.fn(), assertDocumentWritable: vi.fn(), isArchiveFolderName: vi.fn(() => false) }));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("@/server/reminders/schedule", () => ({ refreshScheduleReminderAfterSave: vi.fn() }));
vi.mock("@/server/timeline/record", () => ({ recordTimelineEvent: vi.fn() }));
vi.mock("@/server/sms/inbound-filing", () => ({ fileSmsInboundFilesToMatter: filing.fileSmsInboundFilesToMatter }));
vi.mock("@/server/sms/analysis", () => ({ analyzeInboundFile: vi.fn() }));

import { decideSmsSuggestions } from "@/server/sms/confirm-actions";

type SmsLike = { id: string; receivedById: string; matchedMatterId: string | null; generatedHearingId: string | null; generatedDeadlineId: string | null };
const SMS: SmsLike = { id: "s1", receivedById: "u1", matchedMatterId: "m1", generatedHearingId: null, generatedDeadlineId: null };

function suggestion(id: string, kind: string, sms: SmsLike = SMS, payload: Record<string, unknown> = {}): SmsSuggestion & { sms: SmsLike } {
  return {
    id, smsId: sms.id, kind, fieldKey: null, currentValue: null, suggestedValue: null,
    targetId: null, targetType: null, sourcePage: null, sourceExcerpt: null, payload,
    status: "PENDING", fileId: null, decidedById: null, decidedAt: null,
    updatedAt:new Date(1), createdAt: new Date(), sms
  } as unknown as SmsSuggestion & { sms: SmsLike };
}

const SMS_NOW = { matchedMatterId: "m1", generatedHearingId: null, generatedDeadlineId: null, parsedJson: {} };

beforeEach(() => {
  vi.resetAllMocks();
  session.requireSession.mockResolvedValue({ user: { id: "u1", role: "LAWYER" } });
  db.$transaction.mockImplementation(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx));
  tx.smsSuggestion.update.mockResolvedValue({});
  tx.smsSuggestion.findUnique.mockResolvedValue({ status: "PENDING", updatedAt:new Date(1),sms:{processed:false,matchedMatterId:"m1"} });
  tx.smsSuggestion.findMany.mockResolvedValue([]); // siblings：默认无已采纳同件
  tx.smsMessage.findUnique.mockResolvedValue(SMS_NOW);
  tx.smsMessage.update.mockResolvedValue({});
  tx.matterProcedure.findMany.mockResolvedValue([{ id: "p1", caseNumber: null }]);
  tx.hearing.create.mockResolvedValue({ id: "h-new" });
  tx.hearing.findUnique.mockResolvedValue({ id: "h-new", title:"开庭",procedureId:"p1",startsAt:new Date("2026-10-20T09:30:00+08:00"),responsibility:{state:"OPEN"} });
  tx.deadline.create.mockResolvedValue({ id: "d-new" });
  tx.deadline.findUnique.mockResolvedValue({ id: "d-new" });
  db.smsSuggestion.count.mockResolvedValue(0);
  db.smsMessage.updateMany.mockResolvedValue({ count: 1 });
  filing.fileSmsInboundFilesToMatter.mockResolvedValue(0);
});

describe("B3 整理建议批量确认（2026-12-23 回归）", () => {
  it("混入不同来件的建议直接拒绝，不做任何写入", async () => {
    const other = { ...SMS, id: "s2", receivedById: "u2" };
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS),
      suggestion("c1aaaaaaaaaaaaaaaaaaa2", "HEARING", other)
    ]);
    await expect(decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1", "c1aaaaaaaaaaaaaaaaaaa2"], decision: "REJECTED" })).rejects.toThrow("一次只能处理同一条来件的建议");
    expect(tx.smsSuggestion.update).not.toHaveBeenCalled();
  });

  it("P1-01：确认开庭不写 raw SQL 责任记录（触发器承担），$executeRaw 未被调用", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭" })
    ]);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(tx.hearing.create).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.smsSuggestion.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "ACCEPTED", targetType: "Hearing", targetId: "h-new" })
    }));
  });

  it("P2-6：同批两条不同期限各自创建并关联不同 targetId", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "DEADLINE", SMS, { dateText: "2026-10-20", title: "举证期限" }),
      suggestion("c1aaaaaaaaaaaaaaaaaaa2", "DEADLINE", SMS, { dateText: "2026-11-15", title: "上诉期限" })
    ]);
    tx.deadline.create.mockResolvedValueOnce({ id: "d-a" }).mockResolvedValueOnce({ id: "d-b" });
    // 第二条的 siblings 含第一条（已 ACCEPTED），但身份不同不复用
    tx.smsSuggestion.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ targetId: "d-a", payload: { dateText: "2026-10-20", title: "举证期限" } }]);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1", "c1aaaaaaaaaaaaaaaaaaa2"], decision: "ACCEPTED" });
    expect(tx.deadline.create).toHaveBeenCalledTimes(2);
    const updates = tx.smsSuggestion.update.mock.calls.map((c: any[]) => c[0].data);
    expect(updates[0]).toMatchObject({ targetType: "Deadline", targetId: "d-a" });
    expect(updates[1]).toMatchObject({ targetType: "Deadline", targetId: "d-b" });
  });

  it("P2-6：同批完全重复的开庭只建一个，第二条复用并关联同一 id", async () => {
    const payload = { dateText: "2026-10-20", timeText: "09:30", title: "开庭" };
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, payload),
      suggestion("c1aaaaaaaaaaaaaaaaaaa2", "HEARING", SMS, payload)
    ]);
    tx.smsSuggestion.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ targetId: "h-new", payload }]);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1", "c1aaaaaaaaaaaaaaaaaaa2"], decision: "ACCEPTED" });
    expect(tx.hearing.create).toHaveBeenCalledTimes(1);
    expect(tx.smsSuggestion.update).toHaveBeenCalledTimes(2);
    const updates = tx.smsSuggestion.update.mock.calls.map((c: any[]) => c[0].data);
    expect(updates[0]).toMatchObject({ targetId: "h-new" });
    expect(updates[1]).toMatchObject({ targetId: "h-new" });
  });

  it("P2-6：跨批已采纳的同身份事项复用（siblings 命中）", async () => {
    const payload = { dateText: "2026-10-20", timeText: "09:30", title: "开庭" };
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, payload)
    ]);
    tx.smsSuggestion.findMany.mockResolvedValue([{ targetId: "h-prev", payload }]);
    tx.hearing.findUnique.mockResolvedValue({ id: "h-prev", title:"开庭",procedureId:"p1",startsAt:new Date("2026-10-20T09:30:00+08:00"),responsibility:{state:"OPEN"} });
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(tx.hearing.create).not.toHaveBeenCalled();
    expect(tx.smsSuggestion.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ targetId: "h-prev" })
    }));
  });

  it("P2-6：旧一键生成产物仅同时刻不可自动复用", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭" })
    ]);
    tx.smsMessage.findUnique.mockResolvedValue({ ...SMS_NOW, generatedHearingId: "h-old" });
    tx.hearing.findUnique.mockResolvedValue({ id: "h-old", startsAt: new Date("2026-10-20T09:30:00+08:00") });
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(tx.hearing.create).toHaveBeenCalledOnce();
    expect(tx.smsSuggestion.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ targetId: "h-new" })
    }));
  });

  it("P2-6：旧一键生成产物不同时刻不复用，新建开庭", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭" })
    ]);
    tx.smsMessage.findUnique.mockResolvedValue({ ...SMS_NOW, generatedHearingId: "h-old" });
    tx.hearing.findUnique.mockResolvedValue({ id: "h-old", startsAt: new Date("2026-10-20T14:00:00+08:00") });
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(tx.hearing.create).toHaveBeenCalledTimes(1);
  });

  it("P2-8：多程序案号无法唯一确定时拒绝，要求律师指定程序", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭", caseNumbers: ["（2026）粤01民初999号"] })
    ]);
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "cproc1aaaaaaaaaaaaaaa1", caseNumber: "（2026）粤01民初100号" },
      { id: "cproc2aaaaaaaaaaaaaaa2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await expect(decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" })).rejects.toThrow("指定程序");
    expect(tx.hearing.create).not.toHaveBeenCalled();
  });

  it("P2-8：律师显式指定程序后正常创建", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭", caseNumbers: ["（2026）粤01民初999号"] })
    ]);
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "cproc1aaaaaaaaaaaaaaa1", caseNumber: "（2026）粤01民初100号" },
      { id: "cproc2aaaaaaaaaaaaaaa2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED", procedureId: "cproc2aaaaaaaaaaaaaaa2" });
    expect(tx.hearing.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ procedureId: "cproc2aaaaaaaaaaaaaaa2" })
    }));
  });

  it("P2-8：案号唯一命中第二程序时自动归属", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "DEADLINE", SMS, { dateText: "2026-11-15", title: "举证", caseNumbers: ["（2026）粤01民初200号"] })
    ]);
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "p1", caseNumber: "（2026）粤01民初100号" },
      { id: "p2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(tx.deadline.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ procedureId: "p2" })
    }));
  });

  it("逐条指定程序：同批两条事项分属不同程序，各自按指定程序创建（全部确认不再丢选择）", async () => {
    const a1 = "c1aaaaaaaaaaaaaaaaaaa1";
    const a2 = "c1aaaaaaaaaaaaaaaaaaa2";
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion(a1, "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭", caseNumbers: ["（2026）粤01民初999号"] }),
      suggestion(a2, "DEADLINE", SMS, { dateText: "2026-11-15", title: "举证", caseNumbers: ["（2026）粤01民初999号"] })
    ]);
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "cproc1aaaaaaaaaaaaaaa1", caseNumber: "（2026）粤01民初100号" },
      { id: "cproc2aaaaaaaaaaaaaaa2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await decideSmsSuggestions({ ids: [a1, a2], decision: "ACCEPTED", procedureChoices: { [a1]: "cproc1aaaaaaaaaaaaaaa1", [a2]: "cproc2aaaaaaaaaaaaaaa2" } });
    expect(tx.hearing.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ procedureId: "cproc1aaaaaaaaaaaaaaa1" }) }));
    expect(tx.deadline.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ procedureId: "cproc2aaaaaaaaaaaaaaa2" }) }));
  });

  it("多条批次不套用批级 procedureId：逐条指定优先，未指定的行仍按案号唯一命中", async () => {
    const a1 = "c1aaaaaaaaaaaaaaaaaaa1";
    const a2 = "c1aaaaaaaaaaaaaaaaaaa2";
    db.smsSuggestion.findMany.mockResolvedValue([
      suggestion(a1, "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭", caseNumbers: ["（2026）粤01民初999号"] }),
      suggestion(a2, "DEADLINE", SMS, { dateText: "2026-11-15", title: "举证", caseNumbers: ["（2026）粤01民初200号"] })
    ]);
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "cproc1aaaaaaaaaaaaaaa1", caseNumber: "（2026）粤01民初100号" },
      { id: "cproc2aaaaaaaaaaaaaaa2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await decideSmsSuggestions({ ids: [a1, a2], decision: "ACCEPTED", procedureId: "cproc1aaaaaaaaaaaaaaa1", procedureChoices: { [a1]: "cproc2aaaaaaaaaaaaaaa2" } });
    expect(tx.hearing.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ procedureId: "cproc2aaaaaaaaaaaaaaa2" }) }));
    expect(tx.deadline.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ procedureId: "cproc2aaaaaaaaaaaaaaa2" }) }));
  });

  it("即使存在同名同刻记录，也要先解决程序歧义", async () => {
    const payload = { dateText: "2026-10-20", timeText: "09:30", title: "开庭" };
    db.smsSuggestion.findMany.mockResolvedValue([suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, payload)]);
    tx.smsSuggestion.findMany.mockResolvedValue([{ targetId: "h-prev", payload }]);
    tx.hearing.findUnique.mockResolvedValue({ id: "h-prev", title:"开庭",procedureId:"p1",startsAt:new Date("2026-10-20T09:30:00+08:00"),responsibility:{state:"OPEN"} });
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "cproc1aaaaaaaaaaaaaaa1", caseNumber: "（2026）粤01民初100号" },
      { id: "cproc2aaaaaaaaaaaaaaa2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await expect(decideSmsSuggestions({ ids:["c1aaaaaaaaaaaaaaaaaaa1"],decision:"ACCEPTED" })).rejects.toThrow("指定程序");
    expect(tx.hearing.create).not.toHaveBeenCalled();
    expect(tx.smsSuggestion.update).not.toHaveBeenCalled();
  });

  it("旧的案件匹配建议不能覆盖后来已确认的归属", async () => {
    const match = suggestion("c1aaaaaaaaaaaaaaaaaaa0", "MATTER_MATCH", { ...SMS, matchedMatterId: null }, {});
    match.targetId = "m2";
    db.smsSuggestion.findMany.mockResolvedValue([match]);
    await expect(decideSmsSuggestions({ ids: [match.id], decision: "ACCEPTED" })).rejects.toThrow("来件已关联其他案件");
    expect(tx.smsMessage.update).not.toHaveBeenCalled();
  });

  it("同批含案件匹配建议且事项程序歧义：给出先确认归属的出路，整批回滚", async () => {
    const match = suggestion("c1aaaaaaaaaaaaaaaaaaa0", "MATTER_MATCH", { ...SMS, matchedMatterId: null }, {});
    match.targetId = "m1";
    db.smsSuggestion.findMany.mockResolvedValue([
      match,
      suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", { ...SMS, matchedMatterId: null }, { dateText: "2026-10-20", timeText: "09:30", title: "开庭", caseNumbers: ["（2026）粤01民初999号"] })
    ]);
    tx.matterProcedure.findMany.mockResolvedValue([
      { id: "cproc1aaaaaaaaaaaaaaa1", caseNumber: "（2026）粤01民初100号" },
      { id: "cproc2aaaaaaaaaaaaaaa2", caseNumber: "（2026）粤01民初200号" }
    ]);
    await expect(decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa0", "c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" }))
      .rejects.toThrow("请先单独确认「归属案件」");
    expect(tx.hearing.create).not.toHaveBeenCalled();
  });

  it("P2-7：ORGANIZED 计数排除 DOC_TYPE（展示类不卡终态）", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭" })]);
    db.smsSuggestion.count.mockResolvedValue(0);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(db.smsSuggestion.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ kind: { not: "DOC_TYPE" } })
    }));
    expect(db.smsMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { processingState: "ORGANIZED" } }));
  });

  it("全部拒绝不推进 ORGANIZED", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭" })]);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "REJECTED" });
    expect(db.smsMessage.updateMany).not.toHaveBeenCalled();
  });

  it("仍有待处理建议时不改状态", async () => {
    db.smsSuggestion.findMany.mockResolvedValue([suggestion("c1aaaaaaaaaaaaaaaaaaa1", "HEARING", SMS, { dateText: "2026-10-20", timeText: "09:30", title: "开庭" })]);
    db.smsSuggestion.count.mockResolvedValue(2);
    await decideSmsSuggestions({ ids: ["c1aaaaaaaaaaaaaaaaaaa1"], decision: "ACCEPTED" });
    expect(db.smsMessage.updateMany).not.toHaveBeenCalled();
  });
});
it("来件有明确截止时刻时按原文生成待核期限，不直接确认",async()=>{
 const row=suggestion("c1aaaaaaaaaaaaaaaaaaa1","DEADLINE",SMS,{title:"提交原件",dateText:"2027-01-12",timeText:"11:30"});
 db.smsSuggestion.findMany.mockResolvedValue([row]);
 await decideSmsSuggestions({ids:[row.id],decision:"ACCEPTED"});
 expect(tx.deadline.create.mock.calls[0][0].data).toMatchObject({confirmStatus:"PENDING",dueAt:new Date("2027-01-12T11:30:00+08:00")});
});
it("缺时刻的开庭不写入，补充后才可提交",async()=>{
 const row=suggestion("c1aaaaaaaaaaaaaaaaaaa1","HEARING",SMS,{dateText:"2027-01-11"});
 db.smsSuggestion.findMany.mockResolvedValue([row]);
 await expect(decideSmsSuggestions({ids:[row.id],decision:"ACCEPTED"})).rejects.toThrow("时刻待核");
 expect(tx.hearing.create).not.toHaveBeenCalled();
 await decideSmsSuggestions({ids:[row.id],decision:"ACCEPTED",hearingTimes:{[row.id]:"14:15"}});
 expect(tx.hearing.create.mock.calls[0][0].data.startsAt).toEqual(new Date("2027-01-11T14:15:00+08:00"));
});
it("另一程序同日同刻同名开庭不可复用",async()=>{
 const payload={title:"开庭",dateText:"2026-10-20",timeText:"09:30"};
 const row=suggestion("c1aaaaaaaaaaaaaaaaaaa1","HEARING",SMS,payload);
 db.smsSuggestion.findMany.mockResolvedValue([row]);
 tx.smsSuggestion.findMany.mockResolvedValue([{targetId:"h1",payload}]);
 tx.matterProcedure.findMany.mockResolvedValue([{id:"cproc2aaaaaaaaaaaaaaa2",caseNumber:null}]);
 await decideSmsSuggestions({ids:[row.id],decision:"ACCEPTED",procedureId:"cproc2aaaaaaaaaaaaaaa2"});
 expect(tx.hearing.create.mock.calls[0][0].data.procedureId).toBe("cproc2aaaaaaaaaaaaaaa2");
});
