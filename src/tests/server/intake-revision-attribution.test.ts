// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = vi.hoisted(() => {
  const db = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    intake: {
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    client: {
      count: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    party: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
  };

  return {
    db,
    session: {
      user: {
        id: "cmcrmuser0000000000000001",
        role: "LAWYER",
        rolePermissions: [],
      },
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(async () => session),
}));
vi.mock("@/lib/approvals/service", () => ({
  approvalTransaction: vi.fn(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db)),
}));
vi.mock("@/lib/roles/catalog", () => ({
  hasCustomPermission: vi.fn(() => false),
}));
vi.mock("@/lib/clients/id-number-crypto", () => ({
  decryptIdNumber: vi.fn(() => null),
  sealIdNumber: vi.fn(() => ({})),
}));
vi.mock("@/server/reminders/responsibility", () => ({
  readWorkRows: vi.fn(async () => []),
}));
vi.mock("@/lib/china-regions", () => ({
  assertAgencyAllowedForProcedure: vi.fn(),
  normalizeJurisdictionForAgency: vi.fn((_agency, jurisdiction) => jurisdiction),
}));
vi.mock("@/server/causes/validation", () => ({
  assertCauseAllowedForSelection: vi.fn(),
}));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  clientVisibilityFilter: vi.fn(() => ({})),
}));
vi.mock("@/lib/clients/identity", () => ({
  normalizeIdNumber: vi.fn(() => null),
  duplicateWhereInput: vi.fn(),
  suggestIdType: vi.fn(() => "ID_CARD"),
}));
vi.mock("@/server/intakes/workflow", () => ({
  intakeWorkflowReady: vi.fn(async () => true),
  assertIntakeEditor: vi.fn(async () => ({})),
  assertLiveAssignees: vi.fn(async () => undefined),
  withdrawIntakeTx: vi.fn(),
  intakeState: vi.fn(),
  intakeFields: [
    "title",
    "category",
    "causeId",
    "causeFreeText",
    "description",
    "receivedAt",
    "clientId",
    "clientType",
    "contactName",
    "contactPhone",
    "firstProcedureType",
    "firstAgency",
    "jurisdiction",
    "ourStanding",
    "claimAmount",
    "claimDescription",
    "barFiling",
    "counterclaim",
    "businessType",
    "serviceScope",
    "deliverables",
    "counselType",
    "serviceStart",
    "serviceEnd",
    "feeType",
    "feeAmount",
    "contingencyTerms",
    "feeSchedule",
    "feeNote",
    "ownerUserId",
    "coUserIds",
    "intakeAdvisorId",
    "caseConsultantId",
  ],
}));

import { saveIntakeRevision } from "@/server/intakes/revision-actions";

const INTAKE_ID = "cintake000000000000000001";
const CLIENT_ID = "cclient000000000000000001";
const CONSULTANT_ID = "cmcrmuser0000000000000002";

describe("收案补正保存业绩归属", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$queryRaw.mockResolvedValue([{ revision: 0 }]);
    db.$executeRaw.mockResolvedValue(1);
    db.intake.findUniqueOrThrow.mockResolvedValue({
      id: INTAKE_ID,
      createdById: session.user.id,
      ownerUserId: session.user.id,
      coUserIds: [],
      caseConsultantId: null,
      status: "NEEDS_REVISION",
      clientId: CLIENT_ID,
      feeType: null,
      feeAmount: null,
      contingencyTerms: null,
      feeSchedule: null,
      feeNote: null,
    });
    db.intake.update.mockResolvedValue({ id: INTAKE_ID });
    db.client.count.mockResolvedValue(1);
    db.client.findUniqueOrThrow.mockResolvedValue({
      id: CLIENT_ID,
      name: "测试客户",
      type: "INDIVIDUAL",
      idNumber: null,
    });
    db.client.findUnique.mockResolvedValue({ name: "测试客户" });
    db.party.deleteMany.mockResolvedValue({ count: 0 });
    db.party.create.mockResolvedValue({ id: "party-1" });
  });

  it("把接案顾问和谈案助理清空时写入数据库空值", async () => {
    await saveIntakeRevision(INTAKE_ID, 0, {
      category: "NON_LITIGATION",
      clientId: CLIENT_ID,
      clientName: "测试客户",
      clientType: "INDIVIDUAL",
      intakeAdvisorId: "",
      caseConsultantId: "",
      parties: [],
    });

    expect(db.intake.update).toHaveBeenCalledTimes(1);
    expect(db.intake.update.mock.calls[0][0].data).toMatchObject({
      intakeAdvisorId: null,
      caseConsultantId: null,
    });
  });

  it("同一谈案助理同时承担两项职责时保留其用户 ID", async () => {
    db.user.findMany.mockResolvedValue([
      { id: CONSULTANT_ID, role: "CASE_CONSULTANT" },
    ]);

    await saveIntakeRevision(INTAKE_ID, 0, {
      category: "NON_LITIGATION",
      clientId: CLIENT_ID,
      clientName: "测试客户",
      clientType: "INDIVIDUAL",
      intakeAdvisorId: CONSULTANT_ID,
      caseConsultantId: CONSULTANT_ID,
      parties: [],
    });

    expect(db.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: [CONSULTANT_ID] }, active: true },
      select: { id: true, role: true },
    });
    expect(db.intake.update.mock.calls[0][0].data).toMatchObject({
      intakeAdvisorId: CONSULTANT_ID,
      caseConsultantId: CONSULTANT_ID,
    });
  });
});
