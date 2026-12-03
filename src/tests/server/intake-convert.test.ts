import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  prismaMock,
  txMock,
  auditMock,
  seedDefaultFoldersMock,
  generateInternalCodeMock,
  generateFirmCaseNoMock
} = vi.hoisted(() => {
  const tx = {
    matter: { create: vi.fn() },
    party: { create: vi.fn() },
    matterProcedure: { create: vi.fn() },
    procedureParty: { createMany: vi.fn() },
    billing: { create: vi.fn() },
    document: { updateMany: vi.fn() },
    intake: { update: vi.fn(), findUniqueOrThrow: vi.fn() },
    salesLead: { update: vi.fn() },
    client: { update: vi.fn() },
    user: { findUnique: vi.fn() },
    systemSetting: { findUnique: vi.fn() },
    approvalPermissionRule: { findMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $queryRaw: vi.fn(),
    timelineEvent: { create: vi.fn() }
  };
  return {
    txMock: tx,
    prismaMock: {
      intake: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
      user: { findUnique: vi.fn() },
      systemSetting: { findUnique: vi.fn() },
      approvalPermissionRule: { findMany: vi.fn() },
      $transaction: vi.fn((fn) => fn(tx))
    },
    auditMock: vi.fn(),
    seedDefaultFoldersMock: vi.fn(),
    generateInternalCodeMock: vi.fn(),
    generateFirmCaseNoMock: vi.fn()
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock
}));

vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn().mockResolvedValue({
    user: { id: "approver-1", role: "LAWYER", systemRole: "SUPER_ADMIN", name: "审批人" }
  })
}));

vi.mock("@/server/audit", () => ({
  audit: auditMock
}));

vi.mock("@/lib/default-folders", () => ({
  seedDefaultFolders: seedDefaultFoldersMock
}));

vi.mock("@/server/notifications/approval", () => ({
  notifyRoleApprovers: vi.fn()
}));

vi.mock("@/server/matters/code-generator", () => ({
  generateInternalCode: generateInternalCodeMock,
  generateFirmCaseNo: generateFirmCaseNoMock
}));

import { convertIntakeToMatter } from "@/server/intakes/actions";

function validConflictChecks() {
  return [
    {
      conclusion: "DIFFERENT",
      note: "未命中历史案件冲突",
      queryPayload: {
        queries: [
          { role: "CLIENT_PARTY", name: "甲公司", idNumber: "91330000123456789X" },
          { role: "OPPOSING_PARTY", name: "乙公司", idNumber: "91330000999999999X" },
          { role: "THIRD_PARTY", name: "丙", idNumber: "330100199001010000" }
        ]
      },
      hits: []
    }
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  txMock.$queryRaw.mockResolvedValue([]);
  // 系统管理身份不提供审批特权，转案仍依赖按事项授权。
  for (const db of [prismaMock, txMock]) {
    db.user.findUnique.mockResolvedValue({ active: true, role: "LAWYER" });
    db.systemSetting.findUnique.mockResolvedValue(null);
    db.approvalPermissionRule.findMany.mockResolvedValue([{ action: "INTAKE_APPROVE", caseScope: "CATEGORIES", categories: ["CIVIL_COMMERCIAL"], allSealPurposes: false, purposeId: null, sealTypes: [] }]);
    db.intake.findUniqueOrThrow.mockImplementation((args) => prismaMock.intake.findUnique(args));
  }
  generateInternalCodeMock.mockResolvedValue("LL-2026-001");
  generateFirmCaseNoMock.mockResolvedValue("YS-2026-民-001");
  txMock.matter.create.mockResolvedValue({ id: "matter-1", internalCode: "LL-2026-001" });
  txMock.matterProcedure.create.mockResolvedValue({ id: "procedure-1" });
  txMock.party.create
    .mockResolvedValueOnce({ id: "party-client" })
    .mockResolvedValueOnce({ id: "party-opponent" })
    .mockResolvedValueOnce({ id: "party-third" });
});

describe("convertIntakeToMatter", () => {
  it("转案时关闭来源销售机会并更新客户合作状态", async () => {
    prismaMock.intake.findUnique.mockResolvedValue({
      id: "intake-crm",
      status: "PENDING_CONFIRMATION",
      title: "CRM 转化测试",
      category: "CIVIL_COMMERCIAL",
      causeId: null,
      causeFreeText: null,
      clientId: "client-1",
      client: {
        id: "client-1",
        name: "甲公司",
        type: "COMPANY",
        idNumber: "91330000123456789X",
        phone: null,
        address: null,
        legalRep: null
      },
      receivedAt: new Date("2026-06-01T00:00:00Z"),
      ownerUserId: "lawyer-1",
      createdById: "registrar-1",
      coUserIds: [],
      firstProcedureType: "FIRST_INSTANCE",
      firstAgency: null,
      jurisdiction: null,
      ourStanding: null,
      claimAmount: null,
      counterclaim: false,
      barFiling: null,
      businessType: null,
      serviceScope: null,
      deliverables: null,
      counselType: null,
      serviceStart: null,
      serviceEnd: null,
      feeAmount: null,
      feeType: null,
      feeSchedule: null,
      contactName: null,
      parties: [],
      conflictChecks: validConflictChecks(),
      documents: [],
      salesLeadId: "lead-1"
    });

    await convertIntakeToMatter("intake-crm");

    expect(txMock.salesLead.update).toHaveBeenCalledWith({
      where: { id: "lead-1" },
      data: expect.objectContaining({
        stage: "CONVERTED",
        poolStatus: "CLOSED",
        ownerAssignedAt: null,
        firstFollowUpDueAt: null,
        revision: { increment: 1 }
      })
    });
    expect(txMock.client.update).toHaveBeenCalledWith({
      where: { id: "client-1" },
      data: { cooperationStatus: "SIGNED" }
    });
  });

  it("共同诉讼人也必须完成带身份的检索，不能漏查后转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue({ id: "intake-1", category: "CIVIL_COMMERCIAL", createdById: "applicant", status: "PENDING_CONFIRMATION", client: null,
      parties: [{ role: "CO_LITIGANT", name: "测试共同诉讼人", idNumber: null }], conflictChecks: validConflictChecks(), documents: [] });
    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow("共同诉讼人「测试共同诉讼人」");
    expect(txMock.matter.create).not.toHaveBeenCalled();
  });
  it("未配置事项权限时，普通律师不能转案", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ active: true, role: "LAWYER" });
    prismaMock.intake.findUnique.mockResolvedValue({ id: "intake-1", category: "CIVIL_COMMERCIAL", createdById: "applicant" });
    prismaMock.approvalPermissionRule.findMany.mockResolvedValue([]);
    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow("未获授此事项");
    expect(txMock.matter.create).not.toHaveBeenCalled();
  });
  it("获事项授权的系统管理员可按收案当前程序转案，并同步当事人诉讼地位", async () => {
    prismaMock.intake.findUnique.mockResolvedValue({
      id: "intake-1",
      status: "PENDING_CONFIRMATION",
      title: "甲与乙合同纠纷",
      category: "CIVIL_COMMERCIAL",
      causeId: null,
      causeFreeText: null,
      clientId: "client-1",
      client: {
        id: "client-1",
        name: "甲公司",
        type: "COMPANY",
        idNumber: "91330000123456789X",
        phone: "13800000000",
        address: "杭州",
        legalRep: "张三"
      },
      receivedAt: new Date("2026-06-01T00:00:00Z"),
      ownerUserId: "lawyer-1",
      createdById: "original-registrar",
      coUserIds: [],
      firstProcedureType: "FIRST_INSTANCE",
      firstAgency: "杭州市西湖区人民法院",
      jurisdiction: "浙江省杭州市西湖区",
      ourStanding: "PLAINTIFF",
      claimAmount: 100000,
      counterclaim: false,
      barFiling: "NONE",
      businessType: null,
      serviceScope: null,
      deliverables: null,
      counselType: null,
      serviceStart: null,
      serviceEnd: null,
      feeAmount: null,
      feeType: null,
      feeSchedule: null,
      contactName: "李四",
      parties: [
        {
          role: "OPPOSING_PARTY",
          standing: "DEFENDANT",
          ordinal: 1,
          name: "乙公司",
          partyType: "COMPANY",
          idNumber: null,
          phone: null,
          address: null,
          legalRep: "王五",
          contactName: null,
          enterpriseSocialCode: "91330000999999999X",
          enterpriseName: "乙公司",
          notes: null
        },
        {
          role: "THIRD_PARTY",
          standing: "THIRD_PARTY",
          ordinal: 2,
          name: "丙",
          partyType: "NATURAL_PERSON",
          idNumber: "330100199001010000",
          phone: null,
          address: null,
          legalRep: null,
          contactName: null,
          enterpriseSocialCode: null,
          enterpriseName: null,
          notes: null
        }
      ],
      conflictChecks: validConflictChecks(),
      documents: []
    });

    await convertIntakeToMatter("intake-1");
    expect(txMock.matter.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ registeredById: "original-registrar", ownerId: "lawyer-1" })
    }));

    expect(txMock.matterProcedure.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          matterId: "matter-1",
          type: "FIRST_INSTANCE",
          handlingAgency: "杭州市西湖区人民法院",
          jurisdiction: "浙江省杭州市西湖区",
          ourStanding: "PLAINTIFF"
        })
      })
    );
    expect(txMock.procedureParty.createMany).toHaveBeenCalledWith({
      data: [
        {
          procedureId: "procedure-1",
          partyId: "party-client",
          standing: "PLAINTIFF",
          ordinal: 1
        },
        {
          procedureId: "procedure-1",
          partyId: "party-opponent",
          standing: "DEFENDANT",
          ordinal: 2
        },
        {
          procedureId: "procedure-1",
          partyId: "party-third",
          standing: "THIRD_PARTY",
          ordinal: 3
        }
      ],
      skipDuplicates: true
    });
  });

  it("未运行利益冲突检索时拒绝转正式案件", async () => {
    prismaMock.intake.findUnique.mockResolvedValue({
      id: "intake-1",
      category: "CIVIL_COMMERCIAL",
      createdById: "applicant",
      status: "PENDING_CONFIRMATION",
      client: { name: "甲公司", idNumber: null },
      parties: [],
      conflictChecks: [],
      documents: []
    });

    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow(
      "转为正式案件前必须先运行利益冲突检索"
    );
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("高风险命中没有备注排除理由时拒绝转正式案件", async () => {
    prismaMock.intake.findUnique.mockResolvedValue({
      id: "intake-1",
      category: "CIVIL_COMMERCIAL",
      createdById: "applicant",
      status: "PENDING_CONFIRMATION",
      client: { name: "甲公司", idNumber: null },
      parties: [],
      conflictChecks: [
        {
          conclusion: "DIFFERENT",
          note: null,
          queryPayload: { queries: [{ role: "CLIENT_PARTY", name: "甲公司" }] },
          hits: [{ severity: "HIGH" }]
        }
      ],
      documents: []
    });

    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow(
      "存在高风险或阻塞命中"
    );
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
