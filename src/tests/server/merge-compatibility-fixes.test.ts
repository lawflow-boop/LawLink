// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  db,
  session,
  roleMutationMock,
  checkRoleMutationMock,
  canApproveItemMock,
  approvalRecipientsMock,
  isUnifiedApprovalEnabledMock,
  resolveApprovalPlanMock,
  canUserStampSealUnifiedMock,
  hasUserDecidedApprovalRequestMock
} = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    matter: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
    companionEvidenceLink:{findMany:vi.fn(async()=>[]),findFirst:vi.fn(async()=>null),updateMany:vi.fn(),createMany:vi.fn()},
    document: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    deadline:{findUnique:vi.fn()},
    sealRequest: { findUnique: vi.fn() },
    invoiceRequest: { findUnique: vi.fn() },
    task: { findUnique: vi.fn(), update: vi.fn() },
    auditLog: { findFirst:vi.fn(),create: vi.fn() },
    notification: { updateMany:vi.fn(),createMany: vi.fn(), create: vi.fn() },
    timelineEvent: { create: vi.fn(), findFirst: vi.fn() },
    approvalItem: { findFirst: vi.fn(), updateMany: vi.fn() },
    approvalRequest: { findUnique: vi.fn(), update: vi.fn() },
    approvalStep: { updateMany: vi.fn() },
    approvalStepAssignee: { updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn()
  },
  session: {
    user: {
      id: "u_lawyer",
      role: "LAWYER",
      systemRole: "NONE",
      managerAuthorized: false,
      name: "主办律师",
      rolePermissions: [] as { permissionKey: string; scope: "OWN" | "TEAM" | "ALL" }[]
    }
  },
  roleMutationMock: vi.fn(),
  checkRoleMutationMock: vi.fn(async () => undefined),
  canApproveItemMock: vi.fn(async () => false),
  approvalRecipientsMock: vi.fn(async () => [] as string[]),
  isUnifiedApprovalEnabledMock: vi.fn(async () => true),
  resolveApprovalPlanMock: vi.fn(),
  canUserStampSealUnifiedMock: vi.fn(async () => false),
  hasUserDecidedApprovalRequestMock: vi.fn(async () => false)
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => session) }));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: vi.fn(async (_id: string, role: string) => ({ role, enabled: true })),
  checkRoleMutation: checkRoleMutationMock,
  roleMutation: roleMutationMock
}));
vi.mock("@/lib/archive/guard", () => ({
  assertDocumentWritable: vi.fn(async () => undefined),
  assertMatterWritable: vi.fn(async () => undefined)
}));
vi.mock("@/server/archive/verification", () => ({
  assertDocumentNotInPendingArchive: vi.fn(async () => undefined)
}));
vi.mock("@/server/archive/closure", () => ({
  closureReady: vi.fn(async () => false),
  closureFacts: vi.fn()
}));
vi.mock("@/server/intakes/workflow", () => ({
  intakeWorkflowReady: vi.fn(async () => false),
  assertIntakeDocumentChange: vi.fn(async () => undefined)
}));
vi.mock("@/server/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditTx: vi.fn(async () => undefined)
}));
vi.mock("@/server/timeline/record", () => ({
  recordTimelineEvent: vi.fn(async () => undefined)
}));
vi.mock("@/server/matters/route", () => ({
  revalidateMatter: vi.fn(async () => undefined)
}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
}));
vi.mock("@/lib/approvals/engine", () => ({
  isUnifiedApprovalEnabled: isUnifiedApprovalEnabledMock,
  resolveApprovalPlan: resolveApprovalPlanMock
}));
vi.mock("@/lib/approvals/service", async (orig) => {
  const actual = await orig<typeof import("@/lib/approvals/service")>();
  return {
    ...actual,
    canApproveItem: canApproveItemMock,
    approvalRecipients: approvalRecipientsMock
  };
});
vi.mock("@/server/approvals/runtime", async (orig) => {
  const actual = await orig<typeof import("@/server/approvals/runtime")>();
  return {
    ...actual,
    canUserStampSealUnified: canUserStampSealUnifiedMock,
    hasUserDecidedApprovalRequest: hasUserDecidedApprovalRequestMock
  };
});

import { deleteDocument } from "@/server/documents/actions";
import { canResolveTermination } from "@/server/approval-permissions/termination";
import { closeCompanionTaskTx } from "@/server/tasks/companion-core";
import { recordTimelineEvent } from "@/server/timeline/record";
import { closeMatter } from "@/server/matters/lifecycle";

const DOC_ID = "c000000000000000000000101";
const MATTER_ID = "c000000000000000000000102";

describe("跨支线合并兼容性与盲审遗留缺陷回归", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.user = {
      id: "u_lawyer",
      role: "LAWYER",
      systemRole: "NONE",
      managerAuthorized: false,
      name: "主办律师",
      rolePermissions: []
    };
    // 故意让 roleMutation 模拟真实内置角色的非事务行为（不走 $transaction），验证 deleteDocument 不依赖它保证原子性
    roleMutationMock.mockImplementation(async (_u: unknown, _k: string, fn: (tx: typeof db) => Promise<unknown>) => fn(db));
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
    db.$queryRaw.mockResolvedValue([{ locked: 1, ready: false }]);
    db.auditLog.create.mockResolvedValue({});
    db.notification.createMany.mockResolvedValue({ count: 1 });
    isUnifiedApprovalEnabledMock.mockResolvedValue(true);
    canApproveItemMock.mockResolvedValue(false);
    canUserStampSealUnifiedMock.mockResolvedValue(false);
    hasUserDecidedApprovalRequestMock.mockResolvedValue(false);
  });

  it("1) 内置岗位软删非收案 PENDING_REVIEW 文书：强制走 approvalTransaction 保证软删与取消审批单同事务原子性", async () => {
    db.document.findUnique.mockResolvedValue({
      id: DOC_ID,
      name: "上诉状.docx",
      status: "PENDING_REVIEW",
      uploadedById: "u_lawyer",
      matterId: MATTER_ID,
      intakeId: null,
      deletedAt: null
    });
    db.approvalItem.findFirst.mockResolvedValue({ requestId: "req_doc_tx" });
    db.approvalRequest.findUnique.mockResolvedValue({
      id: "req_doc_tx",
      code: "APR-2026-00101",
      title: "文书审批 · 上诉状.docx",
      requesterId: "u_lawyer",
      status: "PENDING",
      steps: [{ id: "s1", status: "ACTIVE", assignees: [{ userId: "u_approver", status: "PENDING" }] }]
    });

    await deleteDocument(DOC_ID);

    expect(roleMutationMock).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.$transaction.mock.calls[0][1]).toMatchObject({ isolationLevel: "Serializable" });
    expect(checkRoleMutationMock).toHaveBeenCalledWith(db, session.user, "documents.write");
    expect(db.document.update).toHaveBeenCalledTimes(1);
    expect(db.approvalRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "req_doc_tx" },
        data: expect.objectContaining({ status: "CANCELLED" })
      })
    );
  });

  it("2) termination.ts：自确认用章单（approvalRequestId=null 但含 sealDocTypeId）同步走统一 SEAL_STAMP 权限判定", async () => {
    db.sealRequest.findUnique.mockResolvedValue({
      approvalRequestId: null,
      sealType: "OFFICIAL_SEAL",
      sealTypes: ["OFFICIAL_SEAL"],
      sealDocTypeId: "sdt_lawyer_letter",
      matterId: MATTER_ID,
      requestedById: "u_lawyer",
      matter: { category: "CIVIL" }
    });

    canUserStampSealUnifiedMock.mockResolvedValueOnce(true);
    expect(await canResolveTermination(db as never, "u_stamper", "SEAL", "seal_self_1")).toBe(true);
    expect(canUserStampSealUnifiedMock).toHaveBeenCalledWith(
      "u_stamper",
      expect.objectContaining({ sealDocTypeId: "sdt_lawyer_letter", approvalRequestId: null }),
      db
    );
    expect(canApproveItemMock).not.toHaveBeenCalled();

    // 统一开关开启但无 SEAL_STAMP 资格的人员返回 false，不穿透到旧权限组
    canUserStampSealUnifiedMock.mockResolvedValueOnce(false);
    expect(await canResolveTermination(db as never, "u_outsider", "SEAL", "seal_self_1")).toBe(false);
    expect(canApproveItemMock).not.toHaveBeenCalled();

    // 统一开关关闭（应急回退）时回落旧权限组判定
    isUnifiedApprovalEnabledMock.mockResolvedValueOnce(false);
    canApproveItemMock.mockResolvedValueOnce(true);
    expect(await canResolveTermination(db as never, "u_legacy_stamper", "SEAL", "seal_self_1")).toBe(true);
    expect(canApproveItemMock).toHaveBeenCalledWith("u_legacy_stamper", "SEAL_STAMP", "seal_self_1", db);
  });

  it("3) companion-core.ts：统一审批用章单（含自确认单）允许 SEAL_STAMP 路由授权同事关闭用章配套待办", async () => {
    db.deadline.findUnique.mockResolvedValue({procedureId:"p1",procedure:{matterId:MATTER_ID}});
    db.task.findUnique.mockResolvedValue({
      id: "task_seal_1",
      matterId: MATTER_ID,
      title: "申请上诉文书用章",
      completed: false,
      description: "[配套待办:APPEAL_SEAL|gate=SEAL_BACKFILL|source=DEADLINE:d1]\n说明"
    });
    db.sealRequest.findUnique.mockResolvedValue({
      id: "seal_uni_1",
      code: "SEAL-2026-0009",
      matterId: MATTER_ID,
      status: "STAMPED",
      stampedDocId: "doc_stamped_9",stampedDoc:{isLatest:true},draftDoc:{},
      stampedById: "u_stamper_a",
      requestedById: "u_lawyer",
      sealType: "OFFICIAL_SEAL",
      sealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"],
      sealDocTypeId: "sdt_complaint",
      approvalRequestId: null,
      matter: { category: "CIVIL" }
    });

    // 无统一 SEAL_STAMP 权限者拒绝
    canUserStampSealUnifiedMock.mockResolvedValueOnce(false);
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_random", role: "LAWYER" }, { taskId: "task_seal_1", sealRequestId: "seal_uni_1" })
    ).rejects.toThrow(/盖章回填权限/);
    expect(canApproveItemMock).not.toHaveBeenCalled();

    // 具统一 SEAL_STAMP 路由资格的另一位印章管理员可核验关闭
    canUserStampSealUnifiedMock.mockResolvedValueOnce(true);
    db.task.update.mockResolvedValue({});
    await expect(
      closeCompanionTaskTx(db as never, { id: "u_stamper_b", role: "CUSTOM" }, { taskId: "task_seal_1", sealRequestId: "seal_uni_1" })
    ).resolves.toEqual({ matterId: MATTER_ID, gate: "SEAL_BACKFILL" });
  });

  it("缺少证明或证明不属于本案时不得结案", async () => {
    await expect(closeMatter({ id: MATTER_ID, proofDocumentId: "", summary: "结案" })).rejects.toThrow();
    db.matter.findFirst.mockResolvedValueOnce({ id: MATTER_ID });
    db.document.findFirst.mockResolvedValueOnce(null);
    await expect(closeMatter({ id: MATTER_ID, proofDocumentId: DOC_ID, summary: "结案" })).rejects.toThrow(/结案证明/);
    expect(db.document.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ matterId: MATTER_ID, id: DOC_ID, deletedAt: null, isLatest: true })
    }));
    expect(db.matter.update).not.toHaveBeenCalled();
  });

  it("4) lifecycle.ts：结案归档验收通知在统一审批开启时按 ARCHIVE_APPROVE 统一路由解析接收人（受限案件不跨经办广播）", async () => {
    db.matter.findFirst.mockResolvedValue({ id: MATTER_ID });
    db.matter.update.mockResolvedValueOnce({
      id: MATTER_ID,
      internalCode: "LL-2026-CC-0102",
      firmCaseNo: "2026-民-102",
      title: "甲诉乙买卖合同纠纷",
      category: "CIVIL",
      teamAccessRestricted: false
    });
    db.user.findMany.mockResolvedValueOnce([{ id: "u_archivist" }]);
    resolveApprovalPlanMock.mockResolvedValueOnce({
      steps: [
        { status: "SKIPPED", userIds: ["u_lawyer"] },
        { status: "ACTIVE", userIds: ["u_team_leader"] },
        { status: "WAITING", userIds: ["u_director", "u_lawyer"] }
      ]
    });

    db.document.findFirst.mockResolvedValueOnce({ id: DOC_ID });
    await closeMatter({ id: MATTER_ID, proofDocumentId: DOC_ID, summary: "一审调解结案" });
    expect(recordTimelineEvent).toHaveBeenCalledWith(db, expect.objectContaining({
      eventType: "MATTER_CLOSED", refType: "Document", refId: DOC_ID
    }));

    expect(resolveApprovalPlanMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        requesterId: "u_lawyer",
        matterId: MATTER_ID,
        items: [expect.objectContaining({ action: "ARCHIVE_APPROVE", matterCategory: "CIVIL" })]
      })
    );
    expect(approvalRecipientsMock).not.toHaveBeenCalled();
    expect(db.notification.createMany).toHaveBeenCalledTimes(1);
    const notifiedIds = db.notification.createMany.mock.calls[0][0].data.map((n: { userId: string }) => n.userId).sort();
    expect(notifiedIds).toEqual(["u_archivist", "u_director", "u_team_leader"]);

    // 受限案件不跨经办广播
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
    db.matter.findFirst.mockResolvedValue({ id: MATTER_ID });
    db.matter.update.mockResolvedValueOnce({
      id: MATTER_ID,
      internalCode: "LL-2026-CC-0103",
      firmCaseNo: "2026-民-103",
      title: "受限案件",
      category: "CIVIL",
      teamAccessRestricted: true
    });
    db.document.findFirst.mockResolvedValueOnce({ id: DOC_ID });
    await closeMatter({ id: MATTER_ID, proofDocumentId: DOC_ID, summary: "结案" });
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });
});
