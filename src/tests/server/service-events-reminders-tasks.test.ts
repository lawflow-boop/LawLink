// @vitest-environment node
/**
 * 第4步（阶段三）：提醒、待办接入与权限撤权防线单测。
 *
 * 覆盖设计稿要求的：
 * - 取消重开与停发（CANCEL 停发并标 CANCELLED，同日 REOPEN 递增 revision 并复活重发）；
 * - 较早日预警（住所未知 / 在押未知的 PENDING 草稿按 earlyWarnDueAt 预警，确认后仅按 dueAt）；
 * - 临期行政配套提示（上诉用章及诉讼费、答辩/举证/申请执行用章、续封用章及保全费）；
 * - 撤权与个人外发前复查详情及日程权（DeadlineDraft / ServiceEvent 撤权后脱敏）；
 * - 勾选才建待办、续封沿用保全到期日、不自动审批记账、用章回填/财务核付款/经办核回执各自关闭。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  companionItemsForDeadline,
  companionItemsForPreservation,
  companionReminderHint,
  parseCompanionMarker
} from "@/lib/service-events/companion-checklist";
import { createCompanionTasksTx, closeCompanionTaskTx } from "@/server/tasks/companion-core";

type AnyFn = (...args: any[]) => Promise<any>;

const { db, canApproveItemMock, resolveRoleUserMock } = vi.hoisted(() => {
  const fn = (impl?: AnyFn) => (impl ? vi.fn<AnyFn>(impl) : vi.fn<AnyFn>());
  return {
    db: {
      companionEvidenceLink:{findMany:fn(async()=>[]),findFirst:fn(async()=>null),createMany:fn(),updateMany:fn()},
      auditLog:{ findFirst:fn(async()=>null) },
      matter: { count: fn() },
      $transaction: fn(),
      $queryRaw: fn(),
      $executeRaw: fn(),
      deadline: { findUnique: fn(), findMany: fn(), update: fn(), count: fn() },
      hearing: { findUnique: fn(), findMany: fn(), update: fn() },
      serviceEvent: { count: fn(), findUnique: fn() },
      user: { findUnique: fn(), findMany: fn(), count: fn() },
      task: { findMany: fn(), findUnique: fn(), create: fn(), update: fn() },
      preservationProperty: { findUnique: fn() },
      sealRequest: { findUnique: fn() },
      feeEntry: { findUnique: fn() },
      reimbursement: { findUnique: fn() },
      document: { findFirst: fn() },
      notification: { create: fn(), createMany: fn(), updateMany: fn() },
      reminderDelivery: { createMany: fn(), update: fn(), updateMany: fn(), findMany: fn(), count: fn() }
    },
    canApproveItemMock: fn(async () => false),
    resolveRoleUserMock: fn(async (_id: string, role: string) => ({
      enabled: true,
      role,
      rolePermissions: undefined as { permissionKey: string; scope: string }[] | undefined
    }))
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/approvals/service", () => ({ canApproveItem: canApproveItemMock }));
vi.mock("@/lib/roles/service", () => ({ resolveRoleUser: resolveRoleUserMock }));
vi.mock("@/server/audit", () => ({ audit: vi.fn(), auditTx: vi.fn() }));
vi.mock("@/server/timeline/record", () => ({ recordTimelineEvent: vi.fn() }));
vi.mock("@/server/intakes/workflow", () => ({
  currentActor: vi.fn(async () => {}),
  assertLiveAssignees: vi.fn(async () => {})
}));
vi.mock("@/server/reminders/escalation", () => ({ escalateOverdueDeadlineToTeamLeaders: vi.fn(async () => []) }));

import { evaluateScheduleReminder, refreshScheduleReminder } from "@/server/reminders/schedule";
import { changeWorkTx } from "@/server/reminders/responsibility";
import { canReceiveScheduleReminder, qualifiedRecipient } from "@/server/reminders/access";
import { visibleNotifications } from "@/server/notifications/visibility";

const NOW = new Date("2026-04-16T02:00:00Z"); // 上海 2026-04-16 10:00
const OWNER = { id: "u_owner", active: true, role: "LAWYER", roleDefinition: null };
const LEAD = { id: "u_lead", active: true, role: "LAWYER", roleDefinition: null };
const MATTER = { id: "m1", internalCode: "LL-2026-S3", title: "阶段三测试案", deletedAt: null, ownerId: "u_owner", owner: OWNER };

beforeEach(() => {
  vi.clearAllMocks();
  db.task.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (cb: (tx: typeof db) => Promise<unknown>) => cb(db));
  db.matter.count.mockImplementation(async (args?: { where?: { status?: string } }) =>
    args?.where?.status === "ARCHIVED" ? 0 : 1
  );
  db.notification.createMany.mockResolvedValue({ count: 1 });
  db.notification.updateMany.mockResolvedValue({ count: 1 });
  db.reminderDelivery.createMany.mockResolvedValue({ count: 1 });
  db.reminderDelivery.updateMany.mockResolvedValue({ count: 0 });
  resolveRoleUserMock.mockImplementation(async (_id: string, role: string) => ({
    enabled: true,
    role,
    rolePermissions: undefined
  }));
});

describe("提醒评估：较早日预警、临期行政配套提示与取消重开停发", () => {
  it("住所未知/在押未知的 PENDING 草稿按 calc.earlyWarnDueAt 较早日预警，并附临期配套提示；确认后不再按较早日触发", async () => {
    // WorkResponsibility 未启用分支（$queryRaw 返回 ready=false）
    db.$queryRaw.mockResolvedValue([{ ready: false }]);

    const pendingDraft = {
      id: "d_foreign",
      title: "涉外当事人上诉期限（甲公司）",
      category: "APPEAL",
      dueAt: new Date("2026-05-01T00:00:00+08:00"), // 距 04-16 还有 15 天，不在 [-10,-3,-1,0,1] 档
      remindDays: 10,
      completed: false,
      confirmStatus: "PENDING",
      calc: {
        originalDueAt: "2026-05-01",
        suggestedDueAt: "2026-05-01",
        parallelDueAt: "2026-04-16",
        earlyWarnDueAt: "2026-04-16" // 境内 15 日今天到期（offset=0）
      },
      procedure: { isExternalLead: false, leadLawyer: LEAD, matter: MATTER }
    };
    db.deadline.findUnique.mockResolvedValueOnce(pendingDraft);

    const ev = await evaluateScheduleReminder("Deadline", "d_foreign", NOW);
    expect(ev.outcome).toBe("DUE");
    if (ev.outcome === "DUE") {
      expect(ev.offset).toBe(0);
      expect(ev.title).toContain("待核期限");
      expect(ev.title).toContain("较早日预警（2026-04-16）");
      expect(ev.content).toContain("上诉用章及诉讼费");
      expect(ev.content).toContain("不自动审批记账");
    }

    // 律师核清确认为涉外 30 日（CONFIRMED）后，04-16 当日不再触发较早日预警
    db.deadline.findUnique.mockResolvedValueOnce({ ...pendingDraft, confirmStatus: "CONFIRMED" });
    const afterConfirm = await evaluateScheduleReminder("Deadline", "d_foreign", NOW);
    expect(afterConfirm).toEqual({ outcome: "SKIP", reason: "NOT_DUE" });
  });

  it("各期限类别与保全续封的临期配套提示完整对应设计稿", () => {
    expect(companionReminderHint({ kind: "DEADLINE", category: "APPEAL" })).toContain("上诉用章及诉讼费");
    expect(companionReminderHint({ kind: "DEADLINE", category: "RESPONSE" })).toContain("答辩/异议用章");
    expect(companionReminderHint({ kind: "DEADLINE", category: "EVIDENCE" })).toContain("举证材料用章");
    expect(companionReminderHint({ kind: "DEADLINE", category: "ENFORCEMENT" })).toContain("申请执行/撤裁用章");
    expect(companionReminderHint({ kind: "PRESERVATION_PROPERTY" })).toContain("续封用章及保全费");
  });

  it("取消（CANCEL）停发并置台账 CANCELLED；同日重开（REOPEN）递增版本并复活台账重新登记", async () => {
    let state: "OPEN" | "CANCELLED" = "OPEN";
    let completed = false;
    let revision = 1;
    const dueToday = new Date("2026-04-16T00:00:00+08:00");

    db.$queryRaw.mockImplementation(async (arg: TemplateStringsArray | { strings?: readonly string[] }) => {
      const parts = "strings" in arg && arg.strings ? arg.strings : (arg as readonly string[]);
      const sql = parts.join(" ");
      if (sql.includes("to_regclass")) return [{ ready: true }];
      if (sql.includes("UNION ALL")) {
        return [
          {
            id: "w1",
            targetId: "d1",
            kind: "Deadline",
            matterId: "m1",
            intakeId: null,
            title: "一审答辩期",
            dueAt: dueToday,
            assigneeId: "u_lead",
            name: "主办甲",
            active: true,
            proposedAssigneeId: null,
            proposedName: null,
            acceptedAt: NOW,
            state,
            revision,
            reason: null
          }
        ];
      }
      if (sql.includes('FROM "WorkResponsibility"')) {
        return [{ assigneeId: "u_lead", state, acceptedAt: NOW, revision }];
      }
      return [{ id: "w1" }];
    });
    db.$executeRaw.mockImplementation(async () => {
      revision++;
      return 1;
    });
    db.deadline.update.mockImplementation(async ({ data }: { data: { completed: boolean } }) => {
      completed = data.completed;
      return {};
    });
    db.user.findUnique.mockResolvedValue(LEAD);
    db.deadline.findUnique.mockImplementation(async () => ({
      id: "d1",
      title: "一审答辩期",
      category: "RESPONSE",
      dueAt: dueToday,
      remindDays: 7,
      completed,
      confirmStatus: "CONFIRMED",
      calc: null,
      procedure: { isExternalLead: false, leadLawyer: LEAD, matter: MATTER }
    }));

    // 1) CANCEL → 置 CANCELLED，评估变为停发
    await changeWorkTx(db as never, "u_lead", { id: "w1", revision: 1, action: "CANCEL", reason: "撤回答辩期限" });
    state = "CANCELLED";
    expect(completed).toBe(true);
    expect(db.reminderDelivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ objectType: "DEADLINE", objectId: "d1", status: "PENDING" }),
        data: expect.objectContaining({ status: "CANCELLED" })
      })
    );
    const whileCancelled = await evaluateScheduleReminder("Deadline", "d1", NOW);
    expect(whileCancelled.outcome).toBe("SKIP");

    // 2) 同日 REOPEN → 台账复活为 PENDING，产生新通知主键
    await changeWorkTx(db as never, "u_lead", { id: "w1", revision, action: "REOPEN", reason: "核实仍需答辩" });
    state = "OPEN";
    expect(completed).toBe(false);
    db.reminderDelivery.createMany.mockResolvedValueOnce({ count: 0 }); // 当日同键已存在
    db.reminderDelivery.updateMany.mockResolvedValueOnce({ count: 1 }); // 复活 CANCELLED/SUPERSEDED 行
    const reopened = await refreshScheduleReminder("Deadline", "d1", NOW);
    expect(reopened?.registered).toBe(true);
  });
});

describe("撤权与个人外发前复查详情及日程权", () => {
  it("撤权后立即失去提醒接收资格；个人外发前复查 DeadlineDraft / ServiceEvent 权限并脱敏", async () => {
    // 自定义角色日程读权限被撤回 → scheduleMatterFilter 匹配 0 条
    resolveRoleUserMock.mockResolvedValueOnce({
      enabled: true,
      role: "CUSTOM",
      rolePermissions: [{ permissionKey: "matters.read", scope: "ALL" }] // 有详情权但无 schedule.read
    });
    db.matter.count.mockResolvedValueOnce(0);
    expect(await canReceiveScheduleReminder(db as never, "m1", { id: "u_custom", role: "CUSTOM", active: true })).toBe(false);
    db.matter.count.mockResolvedValueOnce(0);
    expect(await qualifiedRecipient(db as never, "m1", { id: "u_custom", role: "CUSTOM", active: true })).toBeNull();

    // 历史已入库通知在邮件摘要发送前复核：无详情/日程权时脱敏为「事项权限已变更」
    db.matter.count.mockResolvedValue(0);
    db.deadline.count.mockResolvedValue(0);
    db.serviceEvent.count.mockResolvedValue(0);
    const scrubbed = await visibleNotifications(
      { id: "u_revoked", role: "CUSTOM", rolePermissions: [] },
      [
        {
          title: "待核期限草稿",
          content: "敏感案名与当事人",
          href: "/matters/LL-2026-S3",
          refType: "DeadlineDraft",
          refId: "d1"
        },
        {
          title: "待核文书送达线索",
          content: "敏感快递单号",
          href: null,
          refType: "ServiceEvent",
          refId: "ev1"
        }
      ]
    );
    expect(scrubbed).toEqual([
      { title: "事项权限已变更", content: null, href: null, refType: null, refId: null },
      { title: "事项权限已变更", content: null, href: null, refType: null, refId: null }
    ]);
  });
});

describe("节点配套待办：勾选才建、续封沿用保全到期日、不自动审批记账、三岗各自核验关闭", () => {
  it("勾选生成上诉与续封配套待办：续封直接沿用保全到期日，重复勾选幂等跳过，不建审批或账目", async () => {
    expect(companionItemsForDeadline("APPEAL").map((i) => i.code)).toEqual(["APPEAL_SEAL", "APPEAL_FEE", "APPEAL_RECEIPT"]);
    expect(companionItemsForPreservation().map((i) => i.code)).toEqual(["RENEWAL_SEAL", "RENEWAL_FEE", "RENEWAL_RECEIPT"]);

    const createdTasks: { id: string; dueAt: Date; title: string; description: string }[] = [];
    db.preservationProperty.findUnique.mockResolvedValueOnce({
      id: "prop_1",
      propertyType: "BANK_DEPOSIT",
      propertyDetail: "基本户冻结",
      expiryDate: new Date("2026-08-20T00:00:00+08:00"),
      status: "ACTIVE",
      target: { name: "被申请人乙", case: { matterId: "m1" } }
    });
    db.task.findMany.mockImplementation(async () => createdTasks);
    db.task.create.mockImplementation(async ({ data }: { data: any }) => {
      const row = { id: `task_${createdTasks.length + 1}`, dueAt: data.dueAt, title: data.title, description: data.description };
      createdTasks.push(row);
      return { id: row.id };
    });

    const first = await createCompanionTasksTx(db as never, { id: "u_lead", role: "LAWYER" }, {
      sourceType: "PRESERVATION_PROPERTY",
      sourceId: "prop_1",
      itemCodes: ["RENEWAL_SEAL", "RENEWAL_FEE", "RENEWAL_RECEIPT"]
    });
    expect(first.createdIds).toHaveLength(3);
    expect(first.dueAt).toEqual(new Date("2026-08-20T00:00:00+08:00"));
    expect(createdTasks.every((t) => t.dueAt.getTime() === new Date("2026-08-20T00:00:00+08:00").getTime())).toBe(true);
    expect(parseCompanionMarker(createdTasks[0].description)).toMatchObject({
      code: "RENEWAL_SEAL",
      gate: "SEAL_BACKFILL",
      sourceType: "PRESERVATION_PROPERTY",
      sourceId: "prop_1"
    });

    // 再次勾选相同项：不重复建待办
    db.preservationProperty.findUnique.mockResolvedValueOnce({
      id: "prop_1",
      propertyType: "BANK_DEPOSIT",
      propertyDetail: "基本户冻结",
      expiryDate: new Date("2026-08-20T00:00:00+08:00"),
      status: "ACTIVE",
      target: { name: "被申请人乙", case: { matterId: "m1" } }
    });
    const replay = await createCompanionTasksTx(db as never, { id: "u_lead", role: "LAWYER" }, {
      sourceType: "PRESERVATION_PROPERTY",
      sourceId: "prop_1",
      itemCodes: ["RENEWAL_SEAL", "RENEWAL_FEE"]
    });
    expect(replay.createdIds).toHaveLength(0);
    expect(replay.skippedCodes).toEqual(["RENEWAL_SEAL", "RENEWAL_FEE"]);
  });

  it("用章人回填、财务核付款、经办核回执后各自关闭，越岗或无凭证均被拦截", async () => {
    db.$queryRaw.mockResolvedValue([{ ready: false }]);
    db.task.update.mockResolvedValue({});

    // 1) 用章待办：未盖章回填或非用章人拒绝；用章回填人凭已回填用章单关闭
    db.deadline.findUnique.mockResolvedValue({procedureId:"p1",procedure:{matterId:"m1"}});
    const sealTask = {
      id: "t_seal",
      matterId: "m1",
      title: "申请上诉文书用章",
      completed: false,
      description: "[配套待办:APPEAL_SEAL|gate=SEAL_BACKFILL|source=DEADLINE:d1]\n说明"
    };
    db.task.findUnique.mockResolvedValue(sealTask);
    db.sealRequest.findUnique.mockResolvedValueOnce({
      id: "seal_1",
      code: "SEAL-01",
      matterId: "m1",
      status: "APPROVED", // 尚未回填盖章件
      stampedDocId: null,
      stampedById: null
    });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_stamper", role: "CUSTOM" }, { taskId: "t_seal", sealRequestId: "seal_1" })
    ).rejects.toThrow(/盖章扫描件回填/);

    db.sealRequest.findUnique.mockResolvedValue({
      id: "seal_1",
      code: "SEAL-01",
      matterId: "m1",
      status: "STAMPED",
      stampedDocId: "doc_stamped",stampedDoc:{isLatest:true},draftDoc:{},
      stampedById: "u_stamper"
    });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_other_lawyer", role: "LAWYER" }, { taskId: "t_seal", sealRequestId: "seal_1" })
    ).rejects.toThrow(/用章回填人/);
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_stamper", role: "CUSTOM" }, { taskId: "t_seal", sealRequestId: "seal_1" })
    ).resolves.toEqual({ matterId: "m1", gate: "SEAL_BACKFILL" });

    // 多章申请中夹带合同/财务专用章：即使主章种为上诉章，也不得关闭上诉用章配套
    db.sealRequest.findUnique.mockResolvedValue({
      id: "seal_1",
      code: "SEAL-01",
      matterId: "m1",
      status: "STAMPED",
      stampedDocId: "doc_stamped",
      stampedDoc: { isLatest: true },
      draftDoc: {},
      stampedById: "u_stamper",
      sealType: "APPEAL_SEAL",
      sealTypes: ["APPEAL_SEAL", "CONTRACT_SEAL"],
      documentTitle: "上诉状",
      sealDocTypeLabel: "上诉状",
      purpose: "上诉"
    });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_stamper", role: "CUSTOM" }, { taskId: "t_seal", sealRequestId: "seal_1" })
    ).rejects.toThrow(/用章用途/);

    // 2) 费用待办：普通律师拒绝；财务人员核对支出记录或缴费回执后关闭（不自动建账）
    const feeTask = {
      id: "t_fee",
      matterId: "m1",
      title: "准备并核对上诉诉讼费缴纳",
      completed: false,
      description: "[配套待办:APPEAL_FEE|gate=FINANCE_PAYMENT|source=DEADLINE:d1]\n说明"
    };
    db.task.findUnique.mockResolvedValue(feeTask);
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_lead", role: "LAWYER" }, { taskId: "t_fee", paymentRef: "COURT-PAY-001" })
    ).rejects.toThrow(/财务人员/);
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_fin", role: "FINANCE" }, { taskId: "t_fee" })
    ).rejects.toThrow(/缴费回执编号/);
    db.feeEntry.findUnique.mockResolvedValueOnce({ id: "fe_1", matterId: "m1", type: "COST",expenseEffects:[] });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_fin", role: "FINANCE" }, { taskId: "t_fee", feeEntryId: "fe_1" })
    ).resolves.toEqual({ matterId: "m1", gate: "FINANCE_PAYMENT" });

    const paid = { id:"r1", matterId:"m1", status:"POSTED", paidAt:NOW, reversedAt:null };
    const verifyPaid = () => closeCompanionTaskTx(db as never, {id:"u_fin",role:"FINANCE"}, {taskId:"t_fee", reimbursementId:"r1"});
    for (const change of [{status:"APPROVED"},{matterId:"other"},{paidAt:null},{reversedAt:NOW}]) {
      db.reimbursement.findUnique.mockResolvedValueOnce({...paid,...change});
      await expect(verifyPaid()).rejects.toThrow(/尚未实际付款/);
    }
    db.reimbursement.findUnique.mockResolvedValueOnce(paid);
    await expect(verifyPaid()).resolves.toEqual({matterId:"m1",gate:"FINANCE_PAYMENT"});

    // 已归档案件：先做岗位权限校验，财务调用时拦截归档禁止修改
    db.task.findUnique.mockResolvedValueOnce({ ...feeTask, matter: { deletedAt: null, status: "ARCHIVED" } });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_lead", role: "LAWYER" }, { taskId: "t_fee", paymentRef: "COURT-PAY-002" })
    ).rejects.toThrow(/财务人员/);
    db.task.findUnique.mockResolvedValueOnce({ ...feeTask, matter: { deletedAt: null, status: "ARCHIVED" } });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_fin", role: "FINANCE" }, { taskId: "t_fee", paymentRef: "COURT-PAY-002" })
    ).rejects.toThrow(/案件已归档/);

    // 3) 回执待办：非本案经办拒绝；本案经办核对有效提交事件后关闭
    const receiptTask = {
      id: "t_rec",
      matterId: "m1",
      title: "核对上诉提交回执",
      completed: false,
      description: "[配套待办:APPEAL_RECEIPT|gate=HANDLER_RECEIPT|source=DEADLINE:d1]\n说明"
    };
    db.task.findUnique.mockResolvedValue(receiptTask);
    db.matter.count.mockResolvedValueOnce(0);
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_outsider", role: "LAWYER" }, { taskId: "t_rec", receiptRef: "R-100" })
    ).rejects.toThrow(/本案经办/);

    db.matter.count.mockResolvedValueOnce(1);
    db.serviceEvent.findUnique.mockResolvedValueOnce({
      id: "ev_sub",
      kind: "OUR_SUBMISSION",
      submittedAt: new Date("2026-04-10T08:00:00Z"),
      procedure: { matterId: "m1" },
      meta: {
        subject: { name: "甲公司" },
        method: "POSTAL",
        docType: "APPEAL_COPY",
        source: { type: "EXPRESS", trackingNo: "EMS999" },
        verification: { status: "UNVERIFIED" },
        version: 1,
        versions: []
      }
    });
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_lead", role: "LAWYER" }, { taskId: "t_rec", serviceEventId: "ev_sub" })
    ).resolves.toEqual({ matterId: "m1", gate: "HANDLER_RECEIPT" });
  });
});
