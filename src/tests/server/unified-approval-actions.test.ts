// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const { db, session } = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn() },
    matter: { findUnique: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    teamMember: { findMany: vi.fn() },
    systemSetting: { findUnique: vi.fn(), upsert: vi.fn() },
    approvalRoute: { findMany: vi.fn() },
    approvalRequest: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    approvalItem: { create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    approvalStep: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    approvalStepAssignee: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    companionEvidenceLink:{findMany:vi.fn(async()=>[]),findFirst:vi.fn(async()=>null),updateMany:vi.fn(),createMany:vi.fn()},
    sealRequest: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    reimbursement: { create: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), count: vi.fn(), update: vi.fn() },
    notification: { createMany: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
    approvalPermissionRule: { findMany: vi.fn() },
    sealTypeConfig: { findUnique: vi.fn() },
    sealPurposeConfig: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn()
  },
  session: {
    user: { id: "u_approver", role: "LAWYER", systemRole: "NONE", managerAuthorized: false, name: "审批人" }
  }
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => session) }));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: vi.fn(async (_id: string, role: string) => ({ role, enabled: true })),
  checkRoleMutation: vi.fn(async () => undefined)
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/notifications/create", () => ({ createNotification: vi.fn() }));
vi.mock("@/server/notifications/approval", () => ({ notifyDirectApprovers: vi.fn() }));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { cancelSealRequest, approveSealRequest, stampSealRequest } from "@/server/seals/actions";
import { decideTx, submitTx } from "@/server/reimbursements/workflow";
import { buildRoutesFromLegacyDb } from "../../../scripts/migrate-approval-routes";

const SEAL_ID = "cseal00000000000000000001";
const REIMB_ID = "creimb0000000000000000001";
const PRIOR_ID = "creimb0000000000000000000";

beforeEach(() => {
  vi.resetAllMocks();
  session.user = { id: "u_approver", role: "LAWYER", systemRole: "NONE", managerAuthorized: false, name: "审批人" };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
  db.$queryRaw.mockResolvedValue([]);
  db.user.findUnique.mockResolvedValue({ active: true, role: "LAWYER" });
  db.user.findUniqueOrThrow.mockResolvedValue({ role: "LAWYER" });
  db.user.findMany.mockResolvedValue([{ id: "u_firm", role: "FINANCE", name: "财务" }]);
  db.systemSetting.findUnique.mockResolvedValue(null);
  db.systemSetting.upsert.mockResolvedValue({});
  db.teamMember.findMany.mockResolvedValue([]);
  db.approvalRequest.create.mockResolvedValue({ id: "req_1", code: "APR-2026-00001" });
  db.approvalStep.create.mockResolvedValue({ id: "step_1" });
  db.auditLog.create.mockResolvedValue({});
  db.notification.createMany.mockResolvedValue({ count: 1 });
});

describe("用章代撤与旧单走旧链", () => {
  it("非申请人代撤用章必须填写原因，且仅限当前待审人或具管理权管理员", async () => {
    db.sealRequest.findUnique.mockResolvedValue({
      id: SEAL_ID, code: "SEAL-1", documentTitle: "合同", status: "PENDING",
      requestedById: "u_applicant", matterId: null, approvalRequestId: "req_1"
    });
    // 未填原因直接拒绝
    await expect(cancelSealRequest({ id: SEAL_ID, reason: "" })).rejects.toThrow("必须填写原因");

    // 既非当前待审人也非具备行政职务人员 → 拒绝
    db.approvalStepAssignee.findFirst.mockResolvedValue(null);
    await expect(cancelSealRequest({ id: SEAL_ID, reason: "信息错误" })).rejects.toThrow("仅申请人、当前待审人或具备行政职务人员可撤销");

    // 是当前待审人 → 允许代撤，写入审计并通知申请人
    db.approvalStepAssignee.findFirst.mockResolvedValue({ id: "asg_1" });
    db.approvalRequest.findUnique.mockResolvedValue({
      id: "req_1", code: "APR-1", title: "合同", requesterId: "u_applicant", status: "PENDING",
      steps: [{ id: "s1", status: "ACTIVE", assignees: [{ userId: "u_approver", status: "PENDING" }] }]
    });
    await expect(cancelSealRequest({ id: SEAL_ID, reason: "附件有误退回重提" })).resolves.toEqual({ ok: true });
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "SEAL_CANCELLED", detail: { reason: "附件有误退回重提", onBehalfOf: true } })
    }));
  });

  it("没有 approvalRequestId 的存量旧用章单走旧权限组逻辑完成审批，不要求审批单", async () => {
    db.sealRequest.findUnique.mockResolvedValue({
      id: SEAL_ID, code: "SEAL-OLD", documentTitle: "旧申请", status: "PENDING",
      sealType: "OFFICIAL_SEAL", sealTypes: ["OFFICIAL_SEAL"], sealDocTypeId: null,
      matterId: null, requestedById: "u_applicant", updatedAt: new Date("2026-09-01"),
      approvalRequestId: null, matter: null
    });
    db.sealRequest.findUniqueOrThrow.mockResolvedValue({
      requestedById: "u_applicant", sealType: "OFFICIAL_SEAL", purposeConfigId: "p1", matter: null
    });
    db.sealTypeConfig.findUnique.mockResolvedValue({ enabled: true, requiresLegalRep: false });
    db.sealPurposeConfig.findUnique.mockResolvedValue({ active: true, allowedSealTypes: ["OFFICIAL_SEAL"] });
    db.approvalPermissionRule.findMany.mockResolvedValue([
      { action: "SEAL_APPROVE", caseScope: "NON_CASE", categories: [], allSealPurposes: true, purposeId: null, sealTypes: ["OFFICIAL_SEAL"] }
    ]);
    await expect(approveSealRequest({ id: SEAL_ID, note: "同意" })).resolves.toEqual({ ok: true, pendingNextStep: false });
    expect(db.sealRequest.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "APPROVED" })
    }));
  });

  it("回归 8：自确认用章单（approvalRequestId 为空但含 sealDocTypeId）盖章回填走统一 SEAL_STAMP 路由而非旧链", async () => {
    db.sealRequest.findUnique.mockResolvedValue({
      id: SEAL_ID, status: "APPROVED", sealType: "OFFICIAL_SEAL", sealTypes: ["OFFICIAL_SEAL"],
      sealDocTypeId: "sdt_lawyer_letter", matterId: null, requestedById: "u_applicant",
      approvalRequestId: null, matter: null
    });
    db.approvalRoute.findMany.mockResolvedValue([
      { id: "rt_stamp", action: "SEAL_STAMP", name: "盖章回填默认", priority: 9999, isDefault: true, sealTypes: [], sealDocTypeIds: [], matterCategories: [], isTeamAffair: null, signMode: "OR", approverUserIds: ["u_other_stamper"], useDirectorDefault: false, active: true }
    ]);
    const fd = new FormData();
    fd.set("id", SEAL_ID);
    fd.set("stampedDoc", new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "stamped.pdf", { type: "application/pdf" }));
    // 非统一回填路由指定人 → 被统一 SEAL_STAMP 门禁拦截（不会退回旧权限组）
    await expect(stampSealRequest(fd)).rejects.toThrow("未获授此用章的盖章回填权限");
    expect(db.approvalPermissionRule.findMany).not.toHaveBeenCalled();
  });
});

describe("报销统一审批：改额重报溯源与多步流转", () => {
  it("改额重报挂载 priorRequestId 并生成新统一审批单", async () => {
    db.reimbursement.findFirst.mockResolvedValue({ id: PRIOR_ID, approvalRequestId: "req_old" });
    db.reimbursement.count.mockResolvedValue(0);
    db.reimbursement.create.mockResolvedValue({ id: REIMB_ID });
    db.approvalRoute.findMany.mockResolvedValue([
      { id: "rt_reimb", action: "REIMBURSE_APPROVE", name: "报销默认", priority: 9999, isDefault: true, sealTypes: [], sealDocTypeIds: [], matterCategories: [], isTeamAffair: null, signMode: "OR", approverUserIds: ["u_firm"], useDirectorDefault: false, active: true }
    ]);

    const id = await submitTx(
      db as unknown as Prisma.TransactionClient,
      "u_applicant",
      { matterId: "", priorId: PRIOR_ID, category: "交通", amount: "88.50", spent: "2026-12-20", note: "更正金额重报", voucher: "V002" },
      [{ name: "ticket.pdf", path: "private/t.pdf", mimeType: "application/pdf", iv: "iv", tag: "tag", hash: "hash_new" }]
    );
    expect(id).toBe(REIMB_ID);
    expect(db.approvalRequest.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ priorRequestId: "req_old", requesterId: "u_applicant" })
    }));
    expect(db.reimbursement.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: REIMB_ID },
      data: { approvalRequestId: "req_1" }
    }));
  });

  it("报销两步串行：第 1 步团队负责人通过后仍保持 PENDING 并通知第 2 步所级审批人", async () => {
    db.reimbursement.findUniqueOrThrow.mockResolvedValue({
      id: REIMB_ID, applicantId: "u_applicant", matterId: null, status: "PENDING",
      amount: new Prisma.Decimal("88.50"), category: "交通", spentAt: new Date("2026-12-20"),
      approvalRequestId: "req_1", applicant: { name: "经办人" }
    });
    db.approvalRequest.findUnique.mockResolvedValue({
      id: "req_1", code: "APR-1", title: "报销", requesterId: "u_applicant", status: "PENDING",
      items: [{ id: "it1", action: "REIMBURSE_APPROVE" }],
      steps: [
        { id: "s1", stepOrder: 1, stage: "TEAM_LEADER", signMode: "SERIAL", itemIds: ["it1"], status: "ACTIVE", assignees: [{ id: "a1", userId: "u_approver", status: "PENDING" }] },
        { id: "s2", stepOrder: 2, stage: "FIRM", signMode: "OR", itemIds: ["it1"], status: "WAITING", assignees: [{ id: "a2", userId: "u_firm", status: "PENDING" }] }
      ]
    });

    await decideTx(db as unknown as Prisma.TransactionClient, "u_approver", { id: REIMB_ID, action: "APPROVE", note: "团队同意" });
    // 不应提前把 Reimbursement 置为 APPROVED
    expect(db.reimbursement.update).not.toHaveBeenCalled();
    expect(db.approvalStep.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "s2" }, data: expect.objectContaining({ status: "ACTIVE" }) }));
    expect(db.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ userId: "u_firm", title: "有报销申请待审批" })]
    }));
  });

  it("团队成员提交公共费用报销（无案件）直接走所级指定审批人，不经过团队负责人", async () => {
    db.teamMember.findMany.mockResolvedValue([
      { teamId: "team_1", team: { id: "team_1", name: "一队", leaderId: "u_leader", leader: { name: "队长", role: "PRINCIPAL_LAWYER" } } }
    ]);
    db.reimbursement.count.mockResolvedValue(0);
    db.reimbursement.create.mockResolvedValue({ id: REIMB_ID });
    db.approvalRoute.findMany.mockResolvedValue([
      { id: "rt_reimb", action: "REIMBURSE_APPROVE", name: "报销默认", priority: 9999, isDefault: true, sealTypes: [], sealDocTypeIds: [], matterCategories: [], isTeamAffair: null, signMode: "OR", approverUserIds: ["u_firm"], useDirectorDefault: false, active: true }
    ]);

    await submitTx(
      db as unknown as Prisma.TransactionClient,
      "u_member",
      { matterId: "", priorId: "", category: "办公", amount: "120.00", spent: "2026-12-20", note: "公共耗材", voucher: "V003" },
      [{ name: "receipt.pdf", path: "private/r.pdf", mimeType: "application/pdf", iv: "iv", tag: "tag", hash: "hash_pub" }]
    );
    expect(db.approvalRequest.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ isTeamAffair: false, teamId: null })
    }));
    expect(db.approvalStep.create).toHaveBeenCalledTimes(1);
    expect(db.approvalStep.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ stage: "FIRM" })
    }));
  });
});

describe("动态路由迁移脚本（兼容方案 A 报销组与缺失报销组场景）", () => {
  it("业务库已建方案 A 报销权限组（NON_CASE 所级指定组 + CATEGORIES 团队负责人组）时，所级默认仅取 NON_CASE 成员", async () => {
    const fakeDb = {
      approvalPermissionGroup: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "g_firm_reimb",
            active: true,
            members: [
              { userId: "u_firm1", active: true, user: { id: "u_firm1", active: true, name: "所级甲" } },
              { userId: "u_firm2", active: true, user: { id: "u_firm2", active: true, name: "所级乙" } }
            ],
            rules: [{ action: "REIMBURSE_APPROVE", caseScope: "NON_CASE", categories: [], active: true }]
          },
          {
            id: "g_team_reimb",
            active: true,
            members: [
              { userId: "u_leader", active: true, user: { id: "u_leader", active: true, name: "队长" } }
            ],
            rules: [{ action: "REIMBURSE_APPROVE", caseScope: "CATEGORIES", categories: ["CIVIL_COMMERCIAL"], active: true }]
          }
        ])
      },
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      user: { findMany: vi.fn().mockResolvedValue([{ id: "u_admin", name: "超管" }]) }
    };

    const plan = await buildRoutesFromLegacyDb(fakeDb as never);
    const reimbRoutes = plan.routes.filter((r) => r.action === "REIMBURSE_APPROVE");
    expect(reimbRoutes).toHaveLength(1);
    expect(reimbRoutes[0]).toMatchObject({
      isDefault: true,
      approverUserIds: ["u_firm1", "u_firm2"],
      useDirectorDefault: false
    });
  });

  it("回归 7b：业务库缺失 REIMBURSE_APPROVE+NON_CASE（或仅有 ALL_CASES/CATEGORIES）时，绝不混入无关审批人并输出人工复核告警", async () => {
    const fakeDb = {
      approvalPermissionGroup: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "g_general",
            active: true,
            members: [{ userId: "u_doc_reviewer", active: true, user: { id: "u_doc_reviewer", active: true, name: "文书审" } }],
            rules: [{ action: "DOCUMENT_APPROVE", caseScope: "ALL_CASES", categories: [], active: true }]
          },
          {
            id: "g_reimb_cases_only",
            active: true,
            members: [{ userId: "u_team_leader", active: true, user: { id: "u_team_leader", active: true, name: "队长" } }],
            rules: [{ action: "REIMBURSE_APPROVE", caseScope: "ALL_CASES", categories: [], active: true }]
          }
        ])
      },
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      user: { findMany: vi.fn().mockResolvedValue([{ id: "u_admin", name: "超管" }]) }
    };

    const plan = await buildRoutesFromLegacyDb(fakeDb as never);
    const reimbRoutes = plan.routes.filter((r) => r.action === "REIMBURSE_APPROVE");
    expect(reimbRoutes).toHaveLength(1);
    expect(reimbRoutes[0]).toMatchObject({
      isDefault: true,
      useDirectorDefault: true,
      approverUserIds: []
    });
    expect(plan.warnings.some((w) => w.includes("报销审批") && w.includes("人工复核告警"))).toBe(true);
  });

  it("回归 7a：SEAL_APPROVE 与 SEAL_STAMP 按 rule.sealTypes 分桶生成带 sealTypes 条件的路由，严禁跨章扩权", async () => {
    const fakeDb = {
      approvalPermissionGroup: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "g_contract_seal",
            active: true,
            members: [{ userId: "u_contract_only", active: true, user: { id: "u_contract_only", active: true, name: "合同章审" } }],
            rules: [
              { action: "SEAL_APPROVE", caseScope: "ALL_CASES", categories: [], allSealPurposes: true, sealTypes: ["CONTRACT_SEAL"], active: true },
              { action: "SEAL_STAMP", caseScope: "ALL_CASES", categories: [], allSealPurposes: true, sealTypes: ["CONTRACT_SEAL"], active: true }
            ]
          },
          {
            id: "g_official_seal",
            active: true,
            members: [{ userId: "u_official_only", active: true, user: { id: "u_official_only", active: true, name: "公章审" } }],
            rules: [
              { action: "SEAL_APPROVE", caseScope: "ALL_CASES", categories: [], allSealPurposes: true, sealTypes: ["OFFICIAL_SEAL"], active: true }
            ]
          }
        ])
      },
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      user: { findMany: vi.fn().mockResolvedValue([{ id: "u_admin", name: "超管" }]) }
    };

    const plan = await buildRoutesFromLegacyDb(fakeDb as never);
    const sealApproveRoutes = plan.routes.filter((r) => r.action === "SEAL_APPROVE");
    const contractRoute = sealApproveRoutes.find((r) => r.sealTypes.includes("CONTRACT_SEAL"));
    const officialRoute = sealApproveRoutes.find((r) => r.sealTypes.includes("OFFICIAL_SEAL"));
    const defaultSealRoute = sealApproveRoutes.find((r) => r.isDefault);
    expect(contractRoute?.approverUserIds).toEqual(["u_contract_only"]);
    expect(officialRoute?.approverUserIds).toEqual(["u_official_only"]);
    // 默认规则不把部分章种成员扩权到未授权章种（如财务章），由主任/超管兜底
    expect(defaultSealRoute).toMatchObject({ useDirectorDefault: true, approverUserIds: [] });

    const sealStampRoutes = plan.routes.filter((r) => r.action === "SEAL_STAMP");
    expect(sealStampRoutes.find((r) => r.sealTypes.includes("CONTRACT_SEAL"))?.approverUserIds).toEqual(["u_contract_only"]);
    expect(sealStampRoutes.find((r) => r.isDefault)).toMatchObject({ useDirectorDefault: true, approverUserIds: [] });
  });
});
