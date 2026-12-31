// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const {
  db,
  session,
  generateInternalCodeMock,
  generateFirmCaseNoMock,
  checkRoleMutationMock,
  assertIntakeDocumentChangeMock,
  intakeWorkflowReadyMock,
  verifyArchiveSnapshotDocumentsMock,
  storageWriteFileMock,
  storageDeleteFileMock,
  canUserStampSealUnifiedMock
} = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    matter: { findUnique: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    intake: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    intakeRevision: { findFirst: vi.fn() },
    document: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    archiveRecord: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    invoiceRequest: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    sealRequest: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    reimbursement: { findMany: vi.fn(), count: vi.fn() },
    auditLog: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    notification: { createMany: vi.fn(), create: vi.fn() },
    systemSetting: { findUnique: vi.fn(), upsert: vi.fn() },
    teamMember: { findMany: vi.fn() },
    team: { findMany: vi.fn() },
    approvalRoute: { findMany: vi.fn() },
    approvalRequest: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    approvalItem: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    approvalStep: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    approvalStepAssignee: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn()
  },
  session: {
    user: {
      id: "u_actor",
      role: "LAWYER",
      systemRole: "NONE",
      managerAuthorized: false,
      name: "经办人",
      rolePermissions: [] as { permissionKey: string; scope: "OWN" | "TEAM" | "ALL" }[]
    }
  },
  generateInternalCodeMock: vi.fn(async () => "LL-2026-CC-0001"),
  generateFirmCaseNoMock: vi.fn(async () => "2026-民-001"),
  checkRoleMutationMock: vi.fn(async () => undefined),
  assertIntakeDocumentChangeMock: vi.fn(async () => undefined),
  intakeWorkflowReadyMock: vi.fn(async () => false),
  verifyArchiveSnapshotDocumentsMock: vi.fn(async () => undefined),
  storageWriteFileMock: vi.fn(async () => "invoice_1/tmp_enc.bin"),
  storageDeleteFileMock: vi.fn(async () => undefined),
  canUserStampSealUnifiedMock: vi.fn(async () => true)
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => session) }));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: vi.fn(async (_id: string, role: string) => ({ role, enabled: true })),
  checkRoleMutation: checkRoleMutationMock,
  roleMutation: vi.fn(async (_u: unknown, _p: string, fn: (tx: typeof db) => Promise<unknown>) => fn(db))
}));
vi.mock("@/server/matters/code-generator", () => ({
  generateInternalCode: generateInternalCodeMock,
  generateFirmCaseNo: generateFirmCaseNoMock
}));
vi.mock("@/server/intakes/workflow", async (orig) => {
  const actual = await orig<typeof import("@/server/intakes/workflow")>();
  return {
    ...actual,
    intakeWorkflowReady: intakeWorkflowReadyMock,
    assertIntakeDocumentChange: assertIntakeDocumentChangeMock
  };
});
vi.mock("@/server/archive/verification", async (orig) => {
  const actual = await orig<typeof import("@/server/archive/verification")>();
  return {
    ...actual,
    assertDocumentNotInPendingArchive: vi.fn(async () => undefined),
    verifyArchivePolicySource: vi.fn(async () => undefined),
    verifyArchiveSnapshotDocuments: verifyArchiveSnapshotDocumentsMock
  };
});
vi.mock("@/server/approval-permissions/termination", () => ({
  assertExecutionOpen: vi.fn(async () => undefined),
  executionTerminations: vi.fn(async () => []),
  canResolveTermination: vi.fn(async () => false)
}));
vi.mock("@/lib/storage", () => ({
  storage: {
    writeFile: storageWriteFileMock,
    deleteFile: storageDeleteFileMock,
    readFile: vi.fn()
  }
}));
vi.mock("@/lib/storage/file-validator", () => ({
  validateUploadedFile: vi.fn(() => ({ mimeType: "application/pdf" }))
}));
vi.mock("@/lib/approvals/self-confirm", () => ({
  selfConfirmEligible: vi.fn(async () => false)
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/notifications/create", () => ({ createNotification: vi.fn() }));
vi.mock("@/server/notifications/approval", () => ({
  notifyDirectApprovers: vi.fn(),
  notifyRoleApprovers: vi.fn()
}));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/approvals/history-access", () => ({ hasHandledApproval: vi.fn(async () => false) }));
vi.mock("@/lib/archive/borrow-access", () => ({ mayBorrowDocument: vi.fn(async () => false) }));
vi.mock("@/server/finance/ledger-storage", () => ({ financeLedgerReady: vi.fn(async () => false) }));
vi.mock("@/server/approvals/runtime", async (orig) => {
  const actual = await orig<typeof import("@/server/approvals/runtime")>();
  return {
    ...actual,
    canUserStampSealUnified: canUserStampSealUnifiedMock
  };
});

import { convertIntakeToMatter } from "@/server/intakes/actions";
import { submitDocumentForReview, approveDocument, deleteDocument } from "@/server/documents/actions";
import { approveArchiveRecord } from "@/server/archive/actions";
import { approveInvoiceRequest } from "@/server/invoices/actions";
import { loadApprovalRecords, approvalRecordAccess } from "@/server/approval-permissions/records";
import { previewApprovalChain } from "@/server/approvals/route-actions";
import { canReadDocument } from "@/lib/approvals/documents";

const CUID_1 = "c000000000000000000000001";
const CUID_2 = "c000000000000000000000002";

beforeEach(() => {
  vi.resetAllMocks();
  session.user = {
    id: "u_actor",
    role: "LAWYER",
    systemRole: "NONE",
    managerAuthorized: false,
    name: "经办人",
    rolePermissions: []
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
  db.$queryRaw.mockResolvedValue([{ count: BigInt(0) }]);
  db.user.findUnique.mockResolvedValue({ active: true, role: "LAWYER" });
  db.user.findMany.mockResolvedValue([{ id: "u_firm", name: "所级审批人", role: "FINANCE" }]);
  db.systemSetting.findUnique.mockResolvedValue(null);
  db.teamMember.findMany.mockResolvedValue([]);
  db.team.findMany.mockResolvedValue([]);
  db.auditLog.create.mockResolvedValue({});
  db.auditLog.findMany.mockResolvedValue([]);
  db.auditLog.findFirst.mockResolvedValue(null);
  db.notification.createMany.mockResolvedValue({ count: 1 });
  db.approvalRequest.create.mockResolvedValue({ id: "req_new", code: "APR-2026-00001" });
  db.approvalStep.create.mockResolvedValue({ id: "step_new" });
  db.approvalItem.create.mockResolvedValue({ id: "item_new" });
  db.approvalStepAssignee.create.mockResolvedValue({ id: "asg_new" });
  intakeWorkflowReadyMock.mockResolvedValue(false);
  checkRoleMutationMock.mockResolvedValue(undefined);
  assertIntakeDocumentChangeMock.mockResolvedValue(undefined);
  storageWriteFileMock.mockResolvedValue("invoice_1/tmp_enc.bin");
  storageDeleteFileMock.mockResolvedValue(undefined);
  canUserStampSealUnifiedMock.mockResolvedValue(true);
});

describe("盲审回归：阻塞缺陷 2、5、6、8 与非阻塞观察 1-5", () => {
  it("回归 2：convertIntakeToMatter 统一单未鉴权时直接拒绝，绝不空耗 generateInternalCode", async () => {
    db.intakeRevision.findFirst.mockResolvedValue({ approvalRequestId: "req_intake_1" });
    // 当前用户不在 ACTIVE 步骤的 PENDING 指派中
    db.approvalStepAssignee.findFirst.mockResolvedValue(null);

    await expect(convertIntakeToMatter(CUID_1)).rejects.toThrow("当前未轮到你审批");
    expect(generateInternalCodeMock).not.toHaveBeenCalled();
    expect(db.intake.findUnique).not.toHaveBeenCalled();
  });

  it("回归 5：submitDocumentForReview 统一分支必须校验 checkRoleMutation 与收案材料变更守卫", async () => {
    db.document.findUnique.mockResolvedValue({
      id: CUID_1, name: "起诉状.docx", status: "DRAFT", uploadedById: "u_actor",
      matterId: null, intakeId: CUID_2, deletedAt: null, updatedAt: new Date("2026-12-20")
    });
    db.document.findUniqueOrThrow.mockResolvedValue({
      uploadedById: "u_actor", matter: null, intake: { category: "CIVIL_COMMERCIAL" }
    });
    db.approvalRoute.findMany.mockResolvedValue([
      { id: "rt_doc", action: "DOCUMENT_APPROVE", name: "默认", priority: 9999, isDefault: true, sealTypes: [], sealDocTypeIds: [], matterCategories: [], isTeamAffair: null, signMode: "OR", approverUserIds: ["u_firm"], useDirectorDefault: false, active: true }
    ]);
    intakeWorkflowReadyMock.mockResolvedValue(true);
    assertIntakeDocumentChangeMock.mockRejectedValueOnce(new Error("收案已送审，不可变更材料"));

    await expect(submitDocumentForReview(CUID_1)).rejects.toThrow("收案已送审，不可变更材料");
    expect(checkRoleMutationMock).toHaveBeenCalledWith(db, session.user, "documents.write");
    expect(assertIntakeDocumentChangeMock).toHaveBeenCalledWith(db, "u_actor", CUID_2, CUID_1);
    expect(db.document.update).not.toHaveBeenCalled();
  });

  it("回归 6：loadApprovalRecords 对报销查询附加统一审批历史处理人条件，非终审步骤审批人终审后仍可见", async () => {
    db.reimbursement.findMany.mockResolvedValue([
      {
        id: CUID_1, category: "差旅", amount: new Prisma.Decimal("200.00"), status: "APPROVED",
        submittedAt: new Date("2026-12-20"), applicantId: "u_member", approvalRequestId: "req_r1",
        applicant: { name: "成员" }, matter: { title: "案件甲" }
      }
    ]);
    db.approvalRequest.findMany.mockResolvedValue([
      {
        id: "req_r1",
        steps: [
          { stepOrder: 1, signMode: "SERIAL", status: "APPROVED", assignees: [{ userId: "u_actor", status: "APPROVED" }] },
          { stepOrder: 2, signMode: "OR", status: "APPROVED", assignees: [{ userId: "u_firm", status: "APPROVED" }] }
        ]
      }
    ]);

    const rows = await loadApprovalRecords(
      { id: "u_actor", role: "LAWYER", enabled: true } as never,
      { action: "REIMBURSE_APPROVE", id: CUID_1 }
    );
    expect(db.reimbursement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          expect.objectContaining({
            approvalRequest: {
              steps: {
                some: {
                  assignees: {
                    some: { userId: "u_actor", status: { in: ["APPROVED", "REJECTED", "RETURNED"] } }
                  }
                }
              }
            }
          })
        ])
      })
    }));
    expect(rows[0].participantIds).toContain("u_actor");
  });

  it("回归 8（工作台 + 附件访问）：自确认用章单（approvalRequestId=null 但含 sealDocTypeId）走统一 SEAL_STAMP 权限判定", async () => {
    const access = await approvalRecordAccess(
      { id: "u_stamper", role: "ADMIN_STAFF", systemRole: "NONE", managerAuthorized: false },
      {
        id: CUID_1, action: "SEAL_APPROVE", approvalRequestId: null,
        sealMeta: {
          sealType: "OFFICIAL_SEAL", sealTypes: ["OFFICIAL_SEAL"], sealDocTypeId: "sdt_lawyer_letter",
          matterId: null, matterCategory: null, requestedById: "u_req"
        },
        title: "律师函", status: "WAITING_STAMP", submittedAt: new Date(), processedAt: null, processor: null,
        requesterId: "u_req", requester: "申请人", matter: "非案件事项", history: [], participantIds: []
      }
    );
    expect(canUserStampSealUnifiedMock).toHaveBeenCalled();
    expect(access).toEqual({ task: "stamp", readable: true });

    db.sealRequest.findFirst.mockResolvedValue({
      id: CUID_1, requestedById: "u_req", approvedById: null, stampedById: null, status: "APPROVED",
      approvalRequestId: null, sealType: "OFFICIAL_SEAL", sealTypes: ["OFFICIAL_SEAL"],
      sealDocTypeId: "sdt_lawyer_letter", matterId: null, matter: null
    });
    const canRead = await canReadDocument("u_stamper", {
      id: CUID_2, uploadedById: "u_req", matterId: null, intakeId: null, deletedAt: null
    });
    expect(canRead).toBe(true);
  });

  it("回归观察 1：具备行政职务（managerAuthorized=true）但非 SUPER_ADMIN 可查阅他人待审用章单以代撤，不放宽其他事项", async () => {
    db.approvalStepAssignee.findFirst.mockResolvedValue(null);
    const adminUser = { id: "u_manager", role: "PRINCIPAL_LAWYER", systemRole: "NONE", managerAuthorized: true };
    const sealAccess = await approvalRecordAccess(adminUser, {
      id: CUID_1, action: "SEAL_APPROVE", approvalRequestId: "req_s1",
      title: "他人待审用章", status: "PENDING", submittedAt: new Date(), processedAt: null, processor: null,
      requesterId: "u_other", requester: "他人", matter: "非案件事项", history: [], participantIds: []
    });
    expect(sealAccess).toEqual({ task: null, readable: true });

    const docAccess = await approvalRecordAccess(adminUser, {
      id: CUID_2, action: "DOCUMENT_APPROVE", approvalRequestId: "req_d1",
      title: "他人待审文书", status: "PENDING", submittedAt: new Date(), processedAt: null, processor: null,
      requesterId: "u_other", requester: "他人", matter: "非案件事项", history: [], participantIds: []
    });
    expect(docAccess).toEqual({ task: null, readable: false });
  });

  it("回归观察 2：approveArchiveRecord 统一单非当前待审人前置拒绝，不触发磁盘文件哈希计算", async () => {
    db.archiveRecord.findUnique.mockResolvedValue({
      id: CUID_1, matterId: CUID_2, status: "PENDING_REVIEW", completedAt: new Date(),
      archiveNo: "ARC-1", coverDocId: null, catalogDocId: null, checklistJson: {},
      archivedById: "u_req", approvalRequestId: "req_arc_1"
    });
    db.approvalStepAssignee.findFirst.mockResolvedValue(null);

    await expect(approveArchiveRecord({
      archiveId: CUID_1, verificationIds: [], exceptionApproved: false, note: ""
    })).rejects.toThrow("当前未轮到你审批");
    expect(verifyArchiveSnapshotDocumentsMock).not.toHaveBeenCalled();
  });

  it("回归观察 3：previewApprovalChain 对无权访问的受限案件或他人收案拒绝预演，防越权探测团队与负责人", async () => {
    db.matter.findFirst.mockResolvedValue(null);
    const matterRes = await previewApprovalChain({
      action: "REIMBURSE_APPROVE",
      matterId: CUID_1
    });
    expect(matterRes).toMatchObject({ ok: false, error: "关联案件不存在或无权访问" });

    db.intake.findFirst.mockResolvedValue(null);
    const intakeRes = await previewApprovalChain({
      action: "INTAKE_APPROVE",
      intakeId: CUID_2
    });
    expect(intakeRes).toMatchObject({ ok: false, error: "关联收案不存在或无权访问" });
  });

  it("回归观察 5a/5c：approveDocument 中间步返回 pendingNextStep=true；软删除待审文书同步取消在途审批单", async () => {
    db.document.findUnique.mockResolvedValue({
      id: CUID_1, name: "代理词.docx", status: "PENDING_REVIEW", uploadedById: "u_actor",
      matterId: null, intakeId: null, deletedAt: null, updatedAt: new Date("2026-12-20")
    });
    db.approvalItem.findFirst.mockResolvedValue({ requestId: "req_doc_1" });
    db.approvalRequest.findUnique.mockResolvedValue({
      id: "req_doc_1", code: "APR-1", title: "文书审批", requesterId: "u_req", status: "PENDING",
      items: [{ id: "it1", action: "DOCUMENT_APPROVE" }],
      steps: [
        { id: "s1", stepOrder: 1, stage: "TEAM_LEADER", signMode: "SERIAL", itemIds: ["it1"], status: "ACTIVE", assignees: [{ id: "a1", userId: "u_actor", status: "PENDING" }] },
        { id: "s2", stepOrder: 2, stage: "FIRM", signMode: "OR", itemIds: ["it1"], status: "WAITING", assignees: [{ id: "a2", userId: "u_firm", status: "PENDING" }] }
      ]
    });

    const res = await approveDocument(CUID_1, "初审通过");
    expect(res).toEqual({ ok: true, pendingNextStep: true });

    // 软删除待审文书时同步取消审批单
    db.approvalRequest.findUnique.mockResolvedValue({
      id: "req_doc_1", code: "APR-1", title: "文书审批", requesterId: "u_actor", status: "PENDING",
      steps: [{ id: "s1", status: "ACTIVE", assignees: [{ userId: "u_firm", status: "PENDING" }] }]
    });
    await deleteDocument(CUID_1);
    expect(db.approvalRequest.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "req_doc_1" },
      data: expect.objectContaining({ status: "CANCELLED" })
    }));
  });

  it("回归观察 5b（服务端）：approveInvoiceRequest 事务失败时自动清理已落盘临时密文文件", async () => {
    db.invoiceRequest.findUnique.mockResolvedValue({
      id: CUID_1, matterId: null, status: "PENDING", updatedAt: new Date("2026-12-20"),
      evidenceDocIds: [], contractScanId: null, invoiceFileId: null,
      approvalRequestId: "req_inv_1", requestedById: "u_req", buyerName: "甲公司", amount: new Prisma.Decimal("1000")
    });
    db.approvalStepAssignee.findFirst.mockResolvedValue({ id: "asg_1" });
    db.approvalRequest.findUnique.mockResolvedValue({
      id: "req_inv_1", code: "APR-INV", title: "开票", requesterId: "u_req", status: "PENDING",
      items: [{ id: "it1", action: "INVOICE_APPROVE" }],
      steps: [
        { id: "s1", stepOrder: 1, stage: "TEAM_LEADER", signMode: "SERIAL", itemIds: ["it1"], status: "ACTIVE", assignees: [{ id: "a1", userId: "u_actor", status: "PENDING" }] },
        { id: "s2", stepOrder: 2, stage: "FIRM", signMode: "OR", itemIds: ["it1"], status: "WAITING", assignees: [{ id: "a2", userId: "u_firm", status: "PENDING" }] }
      ]
    });

    const fd = new FormData();
    fd.set("requestId", CUID_1);
    fd.set("invoiceNo", "INV-2026-001");
    fd.set("invoiceFile", new File([new Uint8Array([1, 2, 3, 4])], "invoice.pdf", { type: "application/pdf" }));

    await expect(approveInvoiceRequest(fd)).rejects.toThrow("尚有后续审批步骤");
    expect(storageWriteFileMock).toHaveBeenCalledTimes(1);
    expect(storageDeleteFileMock).toHaveBeenCalledWith("invoice_1/tmp_enc.bin");
  });
});
