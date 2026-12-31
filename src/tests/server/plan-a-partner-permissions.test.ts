// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canEnterAdminWorkspace } from "@/lib/auth/system-role";
import {
  isManager,
  matterExportFilter,
  matterReadVisibilityFilter,
  grantManagerFilter,
  intakeReadVisibilityFilter,
  matterFinanceVisibilityFilter,
  clientVisibilityFilter
} from "@/lib/permissions";
import { canApproveContext, resolveReimbursementRoute } from "@/lib/approvals/service";
import { submitTx } from "@/server/reimbursements/workflow";

const { db, session } = vi.hoisted(() => {
  const mk = () => ({
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    upsert: vi.fn()
  });
  const db: Record<string, any> = {
    user: mk(),
    team: mk(),
    matter: mk(),
    intake: mk(),
    client: mk(),
    contact: mk(),
    companionEvidenceLink:{findMany:vi.fn(async()=>[]),findFirst:vi.fn(async()=>null),updateMany:vi.fn(),createMany:vi.fn()},
    document: mk(),
    sealRequest: mk(),
    sealTypeConfig: mk(),
    sealPurposeConfig: mk(),
    approvalPermissionRule: mk(),
    reimbursement: mk(),
    systemSetting: mk(),
    auditLog: mk(),
    notification: { createMany: vi.fn(), create: vi.fn() },
    preservationCase: mk(),
    announcement: mk(),
    firmFile: mk(),
    externalContact: mk(),
    smsMessage: mk(),
    feeEntry: mk(),
    invoiceRequest: mk(),
    $queryRaw: vi.fn(),
    $transaction: vi.fn()
  };
  return {
    db,
    session: {
      user: {
        id: "cpartner00000000000000001",
        name: "普通合伙人",
        role: "PRINCIPAL_LAWYER",
        systemRole: "NONE",
        managerAuthorized: false,
        rolePermissions: undefined as any
      }
    }
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(async () => session),
  requireSystemAdmin: vi.fn(async () => session)
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn(), auditTx: vi.fn(), auditStrict: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("@/lib/storage", () => ({ storage: { writeFile: vi.fn(async () => "p"), deleteFile: vi.fn() } }));
vi.mock("@/server/archive/verification", () => ({ assertDocumentNotInPendingArchive: vi.fn() }));
vi.mock("@/lib/archive/guard", () => ({
  assertDocumentWritable: vi.fn(),
  assertMatterWritable: vi.fn()
}));
vi.mock("@/server/reports/weekly-push-core", () => ({
  runWeeklyReportPush: vi.fn(async () => ({ sent: 1 }))
}));

import { audit } from "@/server/audit";
import { storage } from "@/lib/storage";
import { hardDeleteDocument, deleteDocument } from "@/server/documents/actions";
import { updateClient, softDeleteClient, addContact, deleteContact } from "@/server/clients/actions";
import { mergeClients } from "@/server/clients/dedup";
import { listSmsMessages } from "@/server/sms/actions";
import { cancelSealRequest } from "@/server/seals/actions";
import { createInvoiceRequest } from "@/server/finance/actions";
import { deletePreservationCase } from "@/server/preservations/actions-v2";
import { pushWeeklyReportToAll } from "@/server/reports/push-weekly";
import { createAnnouncement } from "@/server/announcements/actions";
import { approveExternalContact, updateExternalContact } from "@/server/external-contacts/actions";
import { setUserManagerAuthorized } from "@/server/users/actions";

const PARTNER_ID = "cpartner00000000000000001";
const ADMIN_LAWYER_ID = "cadminlaw0000000000000001";
const LEADER_ID = "cleader000000000000000001";
const MEMBER_ID = "cmember000000000000000001";
const INDIE_ID = "cindie0000000000000000001";
const DESIG_ID = "cdesig0000000000000000001";

function setSession(patch: Partial<typeof session.user>) {
  Object.assign(session.user, {
    id: PARTNER_ID,
    name: "测试账号",
    role: "PRINCIPAL_LAWYER",
    systemRole: "NONE",
    managerAuthorized: false,
    rolePermissions: undefined,
    ...patch
  });
}

function matches(row: any, filter: any): boolean {
  if (filter == null || typeof filter !== "object" || filter instanceof Date) return row === filter;
  return Object.entries(filter).every(([key, value]: [string, any]) => {
    if (key === "AND") return value.every((v: unknown) => matches(row, v));
    if (key === "OR") return value.some((v: unknown) => matches(row, v));
    if (key === "some") return row?.some((v: unknown) => matches(v, value));
    if (key === "not") return !matches(row, value);
    return matches(row?.[key], value);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setSession({});
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db));
  db.systemSetting.findUnique.mockResolvedValue(null);
  db.user.findUnique.mockResolvedValue({ active: true, role: "LAWYER", managerAuthorized: false });
  db.user.findUniqueOrThrow.mockResolvedValue({ active: true, role: "LAWYER", managerAuthorized: false });
});

describe("方案 A：管理权统一（普通合伙人被拒，具行政职务的非合伙人可用）", () => {
  it("canEnterAdminWorkspace 与 isManager 只认行政职务，不认合伙人岗位", () => {
    expect(isManager({ managerAuthorized: false })).toBe(false);
    expect(canEnterAdminWorkspace({ role: "PRINCIPAL_LAWYER", systemRole: "NONE", managerAuthorized: false })).toBe(false);
    expect(canEnterAdminWorkspace({ role: "INDEPENDENT_LAWYER", systemRole: "NONE", managerAuthorized: true })).toBe(true);
    expect(canEnterAdminWorkspace({ role: "LAWYER", systemRole: "SUPER_ADMIN", managerAuthorized: false })).toBe(true);
  });

  it("全所收案/财务/客户视野不再对普通合伙人放开，仅对行政职务放开", () => {
    expect(intakeReadVisibilityFilter(PARTNER_ID, "PRINCIPAL_LAWYER", undefined, false)).not.toEqual({});
    expect(intakeReadVisibilityFilter(ADMIN_LAWYER_ID, "LAWYER", undefined, true)).toEqual({});
    expect(matterFinanceVisibilityFilter(PARTNER_ID, "PRINCIPAL_LAWYER", undefined, false)).not.toEqual({});
    expect(matterFinanceVisibilityFilter(ADMIN_LAWYER_ID, "LAWYER", undefined, true)).toEqual({});
    expect(clientVisibilityFilter(PARTNER_ID, "PRINCIPAL_LAWYER", undefined, false)).not.toEqual({});
    expect(clientVisibilityFilter(ADMIN_LAWYER_ID, "LAWYER", undefined, true)).toEqual({});
  });

  it("团队合伙人看本队案件详情与单案只读授权管理保持不变", () => {
    expect(JSON.stringify(matterReadVisibilityFilter(PARTNER_ID, "PRINCIPAL_LAWYER"))).toContain("registeredBy");
    expect(JSON.stringify(grantManagerFilter(PARTNER_ID, "PRINCIPAL_LAWYER"))).toContain("registeredBy");
  });

  it("彻底删除时凭证复核失败，不能先移除存储原件", async () => {
    setSession({ id: ADMIN_LAWYER_ID, role: "INDEPENDENT_LAWYER", managerAuthorized: true });
    db.document.findUnique.mockResolvedValueOnce({ id: "d1", matterId: "m1", intakeId: null, path: "p" });
    db.companionEvidenceLink.findMany.mockRejectedValueOnce(new Error("复核失败"));
    await expect(hardDeleteDocument("d1")).rejects.toThrow("复核失败");
    expect(storage.deleteFile).not.toHaveBeenCalled();
  });

  it("数据库提交后存储清理失败，保留清理线索并明确提示", async () => {
    setSession({ id: ADMIN_LAWYER_ID, role: "INDEPENDENT_LAWYER", managerAuthorized: true });
    db.document.findUnique.mockResolvedValueOnce({ id: "d1", matterId: "m1", intakeId: null, path: "p" });
    vi.mocked(storage.deleteFile).mockRejectedValueOnce(new Error("存储不可用"));
    await expect(hardDeleteDocument("d1")).rejects.toThrow("存储文件清理失败");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "DOCUMENT_STORAGE_DELETE_FAILED", detail: expect.objectContaining({ storagePath: "p" })
    }));
  });

  it("高危材料/客户/短信/用章/开票/保全/公告/周报/外部联系人均拒普通合伙人、放行政职务", async () => {
    // 1. 物理删材料 & 软删他人无归属材料
    db.document.findUnique.mockResolvedValue({ id: "d1", matterId: null, intakeId: null, uploadedById: "other", path: "p", name: "n" });
    await expect(hardDeleteDocument("d1")).rejects.toThrow("行政职务");
    await expect(deleteDocument("d1")).rejects.toThrow("只能删除自己上传的材料");

    // 2. 客户维护/删除/联系人/合并
    const cid = "cclient000000000000000001";
    const cid2 = "cclient000000000000000002";
    await expect(updateClient({ id: cid, name: "甲", type: "COMPANY", cooperationStatus: "SIGNED", tags: [], contacts: [] })).rejects.toThrow("行政职务");
    await expect(softDeleteClient(cid)).rejects.toThrow("行政职务");
    await expect(addContact(cid, { name: "乙", isPrimary: false })).rejects.toThrow("行政职务");
    await expect(deleteContact("ccontact00000000000000001")).rejects.toThrow("行政职务");
    await expect(mergeClients({ keepId: cid, mergeId: cid2, basis: "重复" })).rejects.toThrow("行政职务");

    // 3. 全所短信
    await expect(listSmsMessages({ scope: "all" })).rejects.toThrow("行政职务");

    // 4. 撤销他人待审用章
    db.sealRequest.findUnique.mockResolvedValue({ id: "cseal00000000000000000001", status: "PENDING", requestedById: "other", matterId: null });
    await expect(cancelSealRequest({ id: "cseal00000000000000000001" })).rejects.toThrow("行政职务");

    // 5. 无关联案件开票
    await expect(createInvoiceRequest({
      matterId: null, noMatterReason: "杂费", amount: 100,
      invoiceType: "PLAIN", invoiceItem: "LAWYER_FEE", buyerName: "甲公司", evidenceDocIds: []
    })).rejects.toThrow("行政职务");

    // 6. 删除保全
    await expect(deletePreservationCase({ id: "cpres00000000000000000001" })).rejects.toThrow("行政职务");

    // 7. 推送周报 / 发布公告 / 外部联系人审核与编辑他人
    await expect(pushWeeklyReportToAll()).rejects.toThrow("行政职务");
    await expect(createAnnouncement({ title: "通知", content: "正文", pinned: false })).rejects.toThrow("行政职务");
    await expect(approveExternalContact({ id: "cext000000000000000000001" })).rejects.toThrow("仅管理员可审核");
    db.externalContact.findUnique.mockResolvedValue({ createdById: "other" });
    await expect(updateExternalContact({ id: "cext000000000000000000001", name: "张法官", category: "COURT", tags: [] })).rejects.toThrow("无权修改");

    // 切换为具备行政职务的非合伙人（INDEPENDENT_LAWYER + managerAuthorized: true）
    setSession({ id: ADMIN_LAWYER_ID, role: "INDEPENDENT_LAWYER", managerAuthorized: true });
    db.document.delete.mockResolvedValue({});
    await expect(hardDeleteDocument("d1")).resolves.toEqual({ ok: true });
    db.smsMessage.findMany.mockResolvedValue([]);
    await expect(listSmsMessages({ scope: "all" })).resolves.toEqual([]);
    db.sealRequest.update.mockResolvedValue({});
    await expect(cancelSealRequest({ id: "cseal00000000000000000001" })).resolves.toEqual({ ok: true });
    await expect(pushWeeklyReportToAll()).resolves.toEqual({ sent: 1 });
    db.announcement.create.mockResolvedValue({ id: "a1", title: "通知", pinned: false });
    await expect(createAnnouncement({ title: "通知", content: "正文", pinned: false })).resolves.toMatchObject({ id: "a1", title: "通知" });
  });

  it("setUserManagerAuthorized 支持为合伙人授予/撤销行政职务并记录头衔到 SystemSetting", async () => {
    setSession({ id: ADMIN_LAWYER_ID, role: "INDEPENDENT_LAWYER", systemRole: "SUPER_ADMIN", managerAuthorized: true });
    db.user.findUnique.mockResolvedValue({ active: true, systemRole: "SUPER_ADMIN" });
    db.user.findUniqueOrThrow.mockResolvedValue({ managerAuthorized: false });
    db.systemSetting.findUnique.mockResolvedValue({ value: {} });
    const res = await setUserManagerAuthorized({
      id: PARTNER_ID,
      managerAuthorized: true,
      expectedManagerAuthorized: false,
      adminTitle: "管委会主任"
    });
    expect(res).toEqual({ ok: true, managerAuthorized: true, adminTitle: "管委会主任" });
    expect(db.systemSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: "userAdminTitles" },
      update: { value: { [PARTNER_ID]: "管委会主任" } }
    }));
  });
});

describe("方案 A：matterExportFilter（按详情可见 ∩ 财务可见，非合伙人限本人经办）", () => {
  const partnerMember = { active: true, userId: PARTNER_ID, user: { active: true, role: "PRINCIPAL_LAWYER" } };
  const leaderMember = { active: true, userId: LEADER_ID, user: { active: true, role: "INDEPENDENT_LAWYER" } };
  const team = { active: true, leaderId: LEADER_ID, members: [partnerMember, leaderMember] };
  const teammate = { teamMemberships: [{ active: true, team }] };
  const teamMatter = { id: "m-team", deletedAt: null, teamAccessRestricted: false, ownerId: MEMBER_ID, members: [], readGrants: [], owner: teammate, registeredBy: null };
  const restrictedTeamMatter = { ...teamMatter, id: "m-rest", teamAccessRestricted: true };
  const ownMatter = { id: "m-own", deletedAt: null, teamAccessRestricted: true, ownerId: PARTNER_ID, members: [], readGrants: [], owner: null, registeredBy: null };
  const leaderOwnMatter = { id: "m-leader-own", deletedAt: null, teamAccessRestricted: false, ownerId: LEADER_ID, members: [], readGrants: [], owner: null, registeredBy: null };

  it("非合伙人团队负责人（即使有行政职务）不可导出本队他人案，仅可导本人经办案", () => {
    const f = matterExportFilter({ id: LEADER_ID, role: "INDEPENDENT_LAWYER", managerAuthorized: true });
    expect(matches(leaderOwnMatter, f)).toBe(true);
    expect(matches(teamMatter, f)).toBe(false);
  });

  it("无行政职务的合伙人受财务可见范围约束，不可导本队他人案，仅可导本人经办案", () => {
    const f = matterExportFilter({ id: PARTNER_ID, role: "PRINCIPAL_LAWYER", managerAuthorized: false });
    expect(matches(ownMatter, f)).toBe(true);
    expect(matches(teamMatter, f)).toBe(false);
  });

  it("有行政职务的合伙人可导本队非受限案，但不可导受限案", () => {
    const f = matterExportFilter({ id: PARTNER_ID, role: "PRINCIPAL_LAWYER", managerAuthorized: true });
    expect(matches(ownMatter, f)).toBe(true);
    expect(matches(teamMatter, f)).toBe(true);
    expect(matches(restrictedTeamMatter, f)).toBe(false);
  });
});

describe("方案 A：报销审批三种路由、自审拦截与无指定人员阻断", () => {
  const caseRule = { action: "REIMBURSE_APPROVE", caseScope: "ALL_CASES", categories: [], allSealPurposes: false, purposeId: null, sealTypes: [] };
  const nonCaseRule = { action: "REIMBURSE_APPROVE", caseScope: "NON_CASE", categories: [], allSealPurposes: false, purposeId: null, sealTypes: [] };

  beforeEach(() => {
    db.systemSetting.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve(where.key === "approvalAuthorization" ? { value: { enabled: true, allowSelfApproval: true } } : null)
    );
  });

  it("路由 1：团队成员案件报销仅路由给团队负责人（同队普通合伙人被拒）", async () => {
    db.user.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve({ active: true, role: where.id === DESIG_ID ? "FINANCE" : "LAWYER", managerAuthorized: false })
    );
    db.team.findMany.mockResolvedValue([
      { id: "t1", leaderId: LEADER_ID, leader: { id: LEADER_ID, name: "团队负责人", active: true, role: "LAWYER" } }
    ]);
    db.user.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve({ active: true, role: where.id === PARTNER_ID ? "PRINCIPAL_LAWYER" : "LAWYER", managerAuthorized: false })
    );
    db.approvalPermissionRule.findMany.mockResolvedValue([caseRule]);

    const ctx = { action: "REIMBURSE_APPROVE" as const, category: "CIVIL_COMMERCIAL" as const, requesterId: MEMBER_ID };
    expect(await canApproveContext(LEADER_ID, ctx, db as any)).toBe(true);
    expect(await canApproveContext(PARTNER_ID, ctx, db as any)).toBe(false);
    expect(await canApproveContext(MEMBER_ID, ctx, db as any)).toBe(false);

    const route = await resolveReimbursementRoute(MEMBER_ID, "CIVIL_COMMERCIAL", db as any);
    expect(route.route).toBe("TEAM_LEADER");
    expect(route.approvers).toEqual([{ id: LEADER_ID, name: "团队负责人" }]);
    expect(route.blockCode).toBeNull();
  });

  it("路由 1 缺权：团队负责人未获对应案类报销审批规则时阻断", async () => {
    db.team.findMany.mockResolvedValue([
      { id: "t1", leaderId: LEADER_ID, leader: { id: LEADER_ID, name: "周岚", active: true, role: "PRINCIPAL_LAWYER" } }
    ]);
    db.approvalPermissionRule.findMany.mockResolvedValue([]);
    const route = await resolveReimbursementRoute(MEMBER_ID, "CRIMINAL", db as any);
    expect(route.blockCode).toBe("NO_TEAM_LEADER_AUTH");
    expect(route.blockMessage).toContain("周岚");
  });

  it("路由 2：独立律师（无有效团队）案件报销路由给所级指定审批组（REIMBURSE_APPROVE + NON_CASE）", async () => {
    db.team.findMany.mockResolvedValue([]);
    db.approvalPermissionRule.findMany.mockImplementation(({ select }: any) =>
      select
        ? Promise.resolve([{ group: { members: [{ user: { id: DESIG_ID, name: "管委会指定人", role: "LAWYER" } }] } }])
        : Promise.resolve([nonCaseRule])
    );

    const ctx = { action: "REIMBURSE_APPROVE" as const, category: "CIVIL_COMMERCIAL" as const, requesterId: INDIE_ID };
    expect(await canApproveContext(DESIG_ID, ctx, db as any)).toBe(true);
    expect(await canApproveContext(INDIE_ID, ctx, db as any)).toBe(false);

    const route = await resolveReimbursementRoute(INDIE_ID, "CIVIL_COMMERCIAL", db as any);
    expect(route.route).toBe("DESIGNATED");
    expect(route.reason).toBe("NO_TEAM");
    expect(route.approvers).toEqual([{ id: DESIG_ID, name: "管委会指定人" }]);
  });

  it("路由 3：团队负责人本人案件报销不走本队自审，改路由给所级指定审批组", async () => {
    db.user.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve({ active: true, role: where.id === DESIG_ID ? "FINANCE" : "LAWYER", managerAuthorized: false })
    );
    db.team.findMany.mockResolvedValue([
      { id: "t1", leaderId: LEADER_ID, leader: { id: LEADER_ID, name: "团队负责人", active: true, role: "LAWYER" } }
    ]);
    db.approvalPermissionRule.findMany.mockImplementation(({ select }: any) =>
      select
        ? Promise.resolve([{ group: { members: [{ user: { id: DESIG_ID, name: "所级审批人", role: "FINANCE" } }] } }])
        : Promise.resolve([nonCaseRule])
    );

    const ctx = { action: "REIMBURSE_APPROVE" as const, category: "CIVIL_COMMERCIAL" as const, requesterId: LEADER_ID };
    expect(await canApproveContext(LEADER_ID, ctx, db as any)).toBe(false);
    expect(await canApproveContext(DESIG_ID, ctx, db as any)).toBe(true);

    const route = await resolveReimbursementRoute(LEADER_ID, "CIVIL_COMMERCIAL", db as any);
    expect(route.route).toBe("DESIGNATED");
    expect(route.reason).toBe("TEAM_LEADER_SELF");
    expect(route.approvers).toEqual([{ id: DESIG_ID, name: "所级审批人" }]);
  });

  it("公共费用不要求合伙人或团队负责人，命中 NON_CASE 指定组即可审批", async () => {
    db.user.findUnique.mockResolvedValue({ active: true, role: "ASSISTANT", managerAuthorized: false });
    db.approvalPermissionRule.findMany.mockResolvedValue([nonCaseRule]);
    expect(await canApproveContext(DESIG_ID, { action: "REIMBURSE_APPROVE", category: null, requesterId: MEMBER_ID }, db as any)).toBe(true);
    expect(await canApproveContext(MEMBER_ID, { action: "REIMBURSE_APPROVE", category: null, requesterId: MEMBER_ID }, db as any)).toBe(false);
  });

  it("找不到指定人员时区分「未配置所级指定审批组」和「指定人员只有申请人本人」，submitTx 拦截且不落库", async () => {
    db.team.findMany.mockResolvedValue([]);
    db.matter.findFirst.mockResolvedValue({ category: "CIVIL_COMMERCIAL" });
    db.user.findUnique.mockResolvedValue({ active: true, role: "INDEPENDENT_LAWYER", managerAuthorized: false });
    db.user.findUniqueOrThrow.mockResolvedValue({ role: "INDEPENDENT_LAWYER" });
    const baseInput = { matterId: "cmatter000000000000000001", priorId: "", category: "交通", amount: "88.00", spent: "2026-01-01", note: "打车", voucher: "" };
    const files = [{ name: "票.pdf", path: "p", mimeType: "application/pdf", hash: "h", iv: "i", tag: "t" }];

    // 情况 A：未配置所级指定审批组
    db.approvalPermissionRule.findMany.mockResolvedValue([]);
    const rEmpty = await resolveReimbursementRoute(INDIE_ID, "CIVIL_COMMERCIAL", db as any);
    expect(rEmpty.blockCode).toBe("NO_DESIGNATED_GROUP");
    expect(rEmpty.blockMessage).toContain("未配置所级指定审批组");
    await expect(submitTx(db as any, INDIE_ID, baseInput, files)).rejects.toThrow("未配置所级指定审批组");
    expect(db.reimbursement.create).not.toHaveBeenCalled();

    // 情况 B：指定人员只有申请人本人
    db.approvalPermissionRule.findMany.mockResolvedValue([
      { group: { members: [{ user: { id: INDIE_ID, name: "独立律师", role: "INDEPENDENT_LAWYER" } }] } }
    ]);
    const rSelf = await resolveReimbursementRoute(INDIE_ID, "CIVIL_COMMERCIAL", db as any);
    expect(rSelf.blockCode).toBe("ONLY_SELF_DESIGNATED");
    expect(rSelf.blockMessage).toContain("仅有你本人");
    await expect(submitTx(db as any, INDIE_ID, baseInput, files)).rejects.toThrow("仅有你本人");
    expect(db.reimbursement.create).not.toHaveBeenCalled();
  });
});
