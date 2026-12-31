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
      conflictHit: { findMany: vi.fn() },
      matter: { findMany: vi.fn() },
      conflictWaiver: { findMany: vi.fn() },
      document: { findFirst: vi.fn() },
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
      id: "check-1",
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
  // P2 豁免门禁默认无高风险命中（count=0），既有转案用例不受影响
  prismaMock.conflictHit.findMany.mockResolvedValue([]);
  prismaMock.matter.findMany.mockResolvedValue([]);
  prismaMock.conflictWaiver.findMany.mockResolvedValue([]);
  prismaMock.document.findFirst.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id }));
  txMock.matter.create.mockResolvedValue({ id: "matter-1", internalCode: "LL-2026-001" });
  txMock.matterProcedure.create.mockResolvedValue({ id: "procedure-1" });
  txMock.party.create
    .mockResolvedValueOnce({ id: "party-client" })
    .mockResolvedValueOnce({ id: "party-opponent" })
    .mockResolvedValueOnce({ id: "party-third" });
});

describe("convertIntakeToMatter", () => {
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

describe("转案豁免门禁（P2 分级审批）", () => {
  function highRiskIntake() {
    return {
      id: "intake-1",
      title: "甲与乙合同纠纷",
      category: "CIVIL_COMMERCIAL",
      createdById: "applicant",
      ownerUserId: "lawyer-1",
      coUserIds: [],
      status: "PENDING_CONFIRMATION",
      firstProcedureType: "FIRST_INSTANCE",
      clientId: "client-1",
      client: { id: "client-1", name: "甲公司", type: "COMPANY", idNumber: null },
      parties: [],
      conflictChecks: [
        {
          id: "check-1",
          conclusion: "DIFFERENT",
          note: "已披露冲突并取得当事人书面知情同意",
          queryPayload: { queries: [{ role: "CLIENT_PARTY", name: "甲公司" }] },
          hits: [{ severity: "BLOCKING" }]
        }
      ],
      documents: []
    };
  }
  // 仅复核人 partner-1 按用例设定在职/停用；会话用户 approver-1 保持默认（在职 LAWYER），
  // 避免全局覆盖 user.findUnique 误伤转案前置的事项审批校验。
  function approverLookup(partnerActive: boolean) {
    return ({ where }: { where: { id: string } }) =>
      where.id === "partner-1"
        ? { active: partnerActive, role: "PRINCIPAL_LAWYER", managerAuthorized: false, systemRole: "SUPER_ADMIN" }
        : { active: true, role: "LAWYER" };
  }

  it("BLOCKING 命中无书面豁免 → 拒绝转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.conflictWaiver.findMany.mockResolvedValue([]);
    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow("存在高风险或阻塞冲突命中，须由律所指定的冲突放行复核人处理");
    expect(txMock.matter.create).not.toHaveBeenCalled();
  });

  it("BLOCKING 命中有有效豁免（指定复核人 + 书面附件）→ 放行转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.conflictWaiver.findMany.mockResolvedValue([{ approverId: "partner-1", documentId: "doc-1", kind: "WAIVER", hitId: null }]);
    prismaMock.user.findUnique.mockImplementation(approverLookup(true));
    await convertIntakeToMatter("intake-1");
    expect(txMock.matter.create).toHaveBeenCalled();
  });

  it("豁免复核人已停用 → 豁免失效，拒绝转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.conflictWaiver.findMany.mockResolvedValue([{ approverId: "partner-1", documentId: "doc-1", kind: "WAIVER", hitId: null }]);
    prismaMock.user.findUnique.mockImplementation(approverLookup(false));
    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow("签核书面豁免");
    expect(txMock.matter.create).not.toHaveBeenCalled();
  });

  it("豁免附件已被删除 → 豁免失效，拒绝转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.conflictWaiver.findMany.mockResolvedValue([{ approverId: "partner-1", documentId: "doc-1", kind: "WAIVER", hitId: null }]);
    prismaMock.user.findUnique.mockImplementation(approverLookup(true));
    prismaMock.document.findFirst.mockResolvedValue(null);
    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow("签核书面豁免");
    expect(txMock.matter.create).not.toHaveBeenCalled();
  });

  it("豁免缺少书面附件 → 豁免无效，拒绝转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.conflictWaiver.findMany.mockResolvedValue([{ approverId: "partner-1", documentId: null, kind: "WAIVER", hitId: null }]);
    prismaMock.user.findUnique.mockImplementation(approverLookup(true));
    await expect(convertIntakeToMatter("intake-1")).rejects.toThrow("签核书面豁免");
    expect(txMock.matter.create).not.toHaveBeenCalled();
  });
  it("仅名称命中已认定为非同一主体 → 放行转案（无须书面附件）", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.conflictWaiver.findMany.mockResolvedValue([{ approverId: "partner-1", documentId: null, kind: "NOT_SAME_SUBJECT", hitId: "hit-1" }]);
    prismaMock.user.findUnique.mockImplementation(approverLookup(true));
    await convertIntakeToMatter("intake-1");
    expect(txMock.matter.create).toHaveBeenCalled();
  });

  it("命中案件已结案或归档满一年 → 不受原案件限制，放行转案", async () => {
    prismaMock.intake.findUnique.mockResolvedValue(highRiskIntake());
    prismaMock.conflictHit.findMany.mockResolvedValue([{ id: "hit-1", targetType: "Matter", targetId: "matter-x", severity: "BLOCKING", matchedField: "name", matchedName: "乙公司", matchedValue: "乙公司", reason: "历史案件当事人命中" }]);
    prismaMock.matter.findMany.mockResolvedValue([{ id: "matter-x", status: "CLOSED", closedAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000), archivedAt: null }]);
    await convertIntakeToMatter("intake-1");
    expect(txMock.matter.create).toHaveBeenCalled();
    expect(prismaMock.conflictWaiver.findMany).not.toHaveBeenCalled();
  });

});
