// @vitest-environment node
/**
 * 第4步（阶段一）：期限草稿确认 / 改期（含管辖异议同步改期）/ 忽略 / 关联提交办结 + 详情与附件权限。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serviceEventMetaSchema } from "@/lib/service-events/vocab";

type AnyFn = (...args: any[]) => Promise<any>;

const { db, session, canModify, canRead, canHandle, writable, refresh, retire, auditTx, changeWorkTx, responsibilityReady, checkRoleMutation } =
  vi.hoisted(() => {
    const fn = (impl?: AnyFn) => (impl ? vi.fn<AnyFn>(impl) : vi.fn<AnyFn>());
    return {
      db: {
        companionEvidenceLink:{findMany:async()=>[]},task: { findMany: async () => [] }, deadline: { findUniqueOrThrow:fn(),findUnique: fn(), findMany: fn(), updateMany: fn(), update: fn() },
        deadlineRule: { findUnique: fn() },
        serviceEvent: { findUnique: fn(), findMany: fn() },
        matterProcedure: { findUnique: fn() },
        notification: { updateMany: fn() },
        $transaction: fn(),
        $queryRaw: fn()
      },
      session: {
        user: {
          id: "cuser00000000000000000001",
          role: "LAWYER",
          rolePermissions: undefined as { permissionKey: string; scope: string }[] | undefined
        }
      },
      canModify: fn(),
      canRead: fn(),
      canHandle: fn(),
      writable: fn(),
      refresh: fn(),
      retire: fn(),
      auditTx: fn(),
      changeWorkTx: fn(),
      responsibilityReady: fn(async () => true),
      checkRoleMutation: fn()
    };
  });

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => session) }));
vi.mock("@/lib/permissions", () => ({
  assertCanModifyMatter: canModify,
  assertCanReadMatter: canRead,
  assertCanHandleMatter: canHandle
}));
vi.mock("@/lib/archive/guard", () => ({ assertMatterWritable: writable }));
vi.mock("@/lib/roles/service", () => ({ checkRoleMutation }));
vi.mock("@/server/audit", () => ({ auditTx }));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("@/server/reminders/schedule", () => ({
  refreshScheduleReminderAfterSave: refresh,
  retireScheduleReminders: retire
}));
vi.mock("@/server/reminders/responsibility", () => ({
  changeWorkTx,
  responsibilityReady
}));

import {
  adjustDeadline,
  completeDeadlineWithSubmission,
  confirmDeadline,
  dismissDeadlineDraft
} from "@/server/deadlines/confirm";
import { listServiceEvents, registerServiceEvent } from "@/server/events/actions";

const DEADLINE_ID = "cidl000000000000000000001";
const SIBLING_ID = "cidl000000000000000000002";
const UPDATED_AT = new Date("2026-12-25T00:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  db.$queryRaw.mockResolvedValue([{meta:{verification:{status:"VERIFIED"}}}]);
  session.user = { id: "cuser00000000000000000001", role: "LAWYER", rolePermissions: undefined };
  db.$transaction.mockImplementation(async (cb: (tx: typeof db) => Promise<unknown>) => cb(db));
  db.deadline.updateMany.mockResolvedValue({ count: 1 });
  db.deadline.update.mockResolvedValue({});
  db.deadline.findMany.mockResolvedValue([]);
  db.notification.updateMany.mockResolvedValue({ count: 1 });
  responsibilityReady.mockResolvedValue(true);
});

describe("期限草稿确认、联动改期、忽略与提交办结", () => {
  it.each(["ev1", null])("确认送达或短信生成的草稿时同步清除待核通知并刷新提醒，来源事件 %s", async originId => {
    db.deadline.findUnique.mockResolvedValueOnce({
      id: DEADLINE_ID,
      originId,origin:originId?{meta:{verification:{status:"VERIFIED"}}}:null,
      sourceRuleId: originId ? "r1" : null,
      procedure: { matterId: "m1" },
      sourceRule: originId ? { code: "CRIMINAL_APPEAL_JUDGMENT" } : null,
      confirmStatus: "PENDING",
      dueAt: new Date("2026-03-12T00:00:00+08:00"),
      updatedAt: UPDATED_AT
    });
    await confirmDeadline({ id: DEADLINE_ID });
    expect(db.notification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { refType: "DeadlineDraft", refId: DEADLINE_ID, read: false }
      })
    );
    expect(retire).toHaveBeenCalledWith(db, "Deadline", DEADLINE_ID);
    expect(refresh).toHaveBeenCalledWith("Deadline", DEADLINE_ID);
  });

  it("一审答辩改期：追加更正版本，且同一送达事件下的管辖异议同步改期", async () => {
    const oldDue = new Date("2026-04-16T00:00:00+08:00");
    const newDue = new Date("2026-05-01T00:00:00+08:00");
    db.deadline.findUnique.mockResolvedValueOnce({
      id: DEADLINE_ID,
      originId: "ev1",origin:{meta:{verification:{status:"VERIFIED"}}},
      sourceRuleId: "r_def",
      procedure: { matterId: "m1" },
      confirmStatus: "PENDING",
      dueAt: oldDue,
      updatedAt: UPDATED_AT,
      calc: {
        originalDueAt: "2026-04-16",
        suggestedDueAt: "2026-04-16",
        ruleVersion: { code: "CIVIL_DEFENSE_FIRST" },
        corrections: []
      }
    });
    db.deadlineRule.findUnique.mockResolvedValueOnce({ id: "r_jur" });
    db.deadline.findMany.mockResolvedValueOnce([
      {
        id: SIBLING_ID,
        dueAt: oldDue,
        confirmStatus: "PENDING",
        sourceRuleId: "r_jur",
        calc: { originalDueAt: "2026-04-16", suggestedDueAt: "2026-04-16", corrections: [] }
      }
    ]);

    const res = await adjustDeadline({ id: DEADLINE_ID, dueAt: newDue, reason: "核实涉外送达证明改为 30 日" });
    expect(res.syncedSiblingIds).toEqual([SIBLING_ID]);

    const selfData = db.deadline.updateMany.mock.calls[0][0].data;
    expect(selfData.calc.corrections).toHaveLength(1);
    expect(selfData.calc.corrections[0]).toMatchObject({ from: "2026-04-16", to: "2026-05-01" });

    const sibUpdate = db.deadline.update.mock.calls[0][0];
    expect(sibUpdate.where).toEqual({ id: SIBLING_ID });
    expect(sibUpdate.data.dueAt).toEqual(newDue);
    expect(sibUpdate.data.confirmStatus).toBeUndefined(); // 仍为 PENDING 草稿时不静默变更为已确认
    expect(sibUpdate.data.calc.corrections[0].reason).toContain("联动一审答辩改期");
    expect(refresh).toHaveBeenCalledWith("Deadline", DEADLINE_ID);
    expect(refresh).toHaveBeenCalledWith("Deadline", SIBLING_ID);
  });

  it("忽略草稿：仅限 PENDING，必填理由并执行事项责任 CANCEL", async () => {
    db.deadline.findUnique.mockResolvedValueOnce({
      id: DEADLINE_ID,
      originId: "ev1",
      sourceRuleId: "r1",
      procedure: { matterId: "m1" },
      sourceRule: { code: "CRIMINAL_APPEAL_JUDGMENT" },
      confirmStatus: "CONFIRMED",
      completed: false
    });
    await expect(dismissDeadlineDraft({ id: DEADLINE_ID, reason: "不适用" })).rejects.toThrow(/仅待核期限草稿可忽略/);

    db.deadline.findUnique.mockResolvedValueOnce({
      id: DEADLINE_ID,
      originId: "ev1",
      sourceRuleId: "r1",
      procedure: { matterId: "m1" },
      sourceRule: { code: "CRIMINAL_APPEAL_JUDGMENT" },
      confirmStatus: "PENDING",
      completed: false
    });
    db.$queryRaw.mockResolvedValueOnce([{ id: "w1", revision: 2, state: "OPEN" }]);
    await dismissDeadlineDraft({ id: DEADLINE_ID, reason: "当事人决定不上诉" });
    expect(changeWorkTx).toHaveBeenCalledWith(
      db,
      session.user.id,
      expect.objectContaining({ id: "w1", revision: 2, action: "CANCEL", reason: "忽略期限草稿：当事人决定不上诉" })
    );
    expect(retire).toHaveBeenCalledWith(db, "Deadline", DEADLINE_ID, expect.any(Date), "CANCELLED");
  });

  it("关联提交办结：缺交邮凭证或版本不符均拒绝，齐全时同事务 COMPLETE 并停提醒", async () => {
    const baseDeadline = {
      id: DEADLINE_ID,
      procedureId: "p1",
      procedure: { matterId: "m1" },
      sourceRule: null,
      completed: false,
      calc: { originalDueAt: "2026-03-12", suggestedDueAt: "2026-03-12", corrections: [] }
    };
    db.deadline.findUniqueOrThrow.mockResolvedValue({...baseDeadline,procedure:{matterId:"m1",matter:{status:"IN_PROGRESS",deletedAt:null}}});
    const subMeta = serviceEventMetaSchema.parse({
      subject: { name: "上诉人张某" },
      method: "POSTAL",
      docType: "APPEAL_COPY",
      source: { type: "MANUAL" },
      version: 2
    });

    // 缺回执/单号/材料凭证 → 拒绝办结
    db.deadline.findUnique.mockResolvedValueOnce(baseDeadline);
    db.serviceEvent.findUnique.mockResolvedValueOnce({
      id: "ev_sub",
      procedureId: "p1",
      kind: "OUR_SUBMISSION",
      submittedAt: new Date("2026-03-10T06:00:00Z"),
      meta: subMeta
    });
    await expect(
      completeDeadlineWithSubmission({ deadlineId: DEADLINE_ID, eventId: "ev_sub", expectedEventVersion: 2 })
    ).rejects.toThrow(/交邮凭证或回执/);
    expect(changeWorkTx).not.toHaveBeenCalled();

    // 版本不符 → 拒绝
    const withReceipt = { ...subMeta, source: { type: "MANUAL" as const, receiptRef: "EMS-10086" } };
    db.deadline.findUnique.mockResolvedValueOnce(baseDeadline);
    db.serviceEvent.findUnique.mockResolvedValueOnce({
      id: "ev_sub",
      procedureId: "p1",
      kind: "OUR_SUBMISSION",
      submittedAt: new Date("2026-03-10T06:00:00Z"),
      meta: withReceipt
    });
    await expect(
      completeDeadlineWithSubmission({ deadlineId: DEADLINE_ID, eventId: "ev_sub", expectedEventVersion: 1 })
    ).rejects.toThrow(/提交事件已变化/);

    // 齐全且版本一致 → COMPLETE + 停提醒 + 写 calc.submission + 审计
    db.deadline.findUnique.mockResolvedValueOnce(baseDeadline);
    db.serviceEvent.findUnique.mockResolvedValueOnce({
      id: "ev_sub",
      procedureId: "p1",
      kind: "OUR_SUBMISSION",
      submittedAt: new Date("2026-03-10T06:00:00Z"),
      meta: withReceipt
    });
    db.$queryRaw.mockResolvedValueOnce([{ id: "w1", revision: 3, state: "OPEN" }]);
    await completeDeadlineWithSubmission({
      deadlineId: DEADLINE_ID,
      eventId: "ev_sub",
      expectedEventVersion: 2,
      note: "已寄出上诉状"
    });
    expect(changeWorkTx).toHaveBeenCalledWith(db, session.user.id, expect.objectContaining({ id: "w1", action: "COMPLETE" }));
    expect(db.deadline.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: DEADLINE_ID },
        data: expect.objectContaining({
          calc: expect.objectContaining({
            submission: expect.objectContaining({ eventId: "ev_sub", receiptRef: "EMS-10086", method: "POSTAL" })
          })
        })
      })
    );
    expect(auditTx).toHaveBeenCalledWith(db, expect.objectContaining({ action: "DEADLINE_COMPLETE_WITH_SUBMISSION" }));
  });
});

describe("文书送达列表与登记的详情及附件权限", () => {
  it("按两层可见性校验案件详情，无材料读权限的获授权者不返回附件 documentId", async () => {
    session.user = {
      id: "cuser_custom_grant",
      role: "CUSTOM",
      rolePermissions: [] // 单案只读授权获授权者，无 documents.read
    };
    db.matterProcedure.findUnique.mockResolvedValueOnce({ matterId: "m1" });
    db.serviceEvent.findMany.mockResolvedValueOnce([
      {
        id: "ev1",
        kind: "INSTITUTION_SERVICE",
        occurredAt: new Date("2026-03-02T01:00:00Z"),
        servedAt: new Date("2026-03-02T00:00:00Z"),
        factDate: null,
        signedAt: null,
        submittedAt: null,
        meta: serviceEventMetaSchema.parse({
          subject: { name: "甲公司" },
          docType: "JUDGMENT",
          source: { type: "MANUAL", documentId: "doc_secret", receiptRef: "回执01" }
        }),
        deadlines: []
      }
    ]);
    const rows = await listServiceEvents("p1");
    expect(canRead).toHaveBeenCalledWith("cuser_custom_grant", "CUSTOM", "m1", []);
    expect(rows[0].meta.source.documentId).toBeNull();
    expect(rows[0].meta.source.receiptRef).toBe("回执01");
  });

  it("登记携带 documentId 时同步校验 documents.read 权限", async () => {
    db.matterProcedure.findUnique.mockResolvedValueOnce({ matterId: "m1" });
    checkRoleMutation.mockImplementation(async (_tx: unknown, _u: unknown, key: string) => {
      if (key === "documents.read") throw new Error("无材料读权限");
    });
    await expect(
      registerServiceEvent({
        procedureId: "p1",
        kind: "INSTITUTION_SERVICE",
        servedDate: "2026-03-02",
        meta: serviceEventMetaSchema.parse({
          subject: { name: "甲公司" },
          docType: "JUDGMENT",
          source: { type: "MANUAL", documentId: "doc_1" }
        }),
        ruleIds: []
      })
    ).rejects.toThrow("无材料读权限");
  });
});
