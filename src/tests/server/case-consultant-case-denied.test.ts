// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  matterFindFirst: vi.fn(),
  intakeFindUnique: vi.fn(),
  documentFindUnique: vi.fn(),
  sealFindFirst: vi.fn(),
  invoiceFindMany: vi.fn(),
  archiveFindMany: vi.fn(),
  resolveRoleUser: vi.fn(),
  canApproveItem: vi.fn(),
  canExecuteInvoice: vi.fn(),
  financeLedgerReady: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    matter: { findFirst: mocks.matterFindFirst },
    intake: { findUnique: mocks.intakeFindUnique },
    document: { findUnique: mocks.documentFindUnique },
    sealRequest: { findFirst: mocks.sealFindFirst },
    invoiceRequest: { findMany: mocks.invoiceFindMany },
    archiveRecord: { findMany: mocks.archiveFindMany },
  },
}));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: mocks.resolveRoleUser,
}));
vi.mock("@/lib/approvals/service", () => ({
  canApproveItem: mocks.canApproveItem,
  canExecuteInvoice: mocks.canExecuteInvoice,
}));
vi.mock("@/lib/approvals/history-access", () => ({
  hasHandledApproval: vi.fn(async () => false),
}));
vi.mock("@/server/finance/ledger-storage", () => ({
  financeLedgerReady: mocks.financeLedgerReady,
}));

import { canReadDocument } from "@/lib/approvals/documents";
import { assertCanHandleMatter } from "@/lib/permissions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.userFindUnique.mockResolvedValue({
    active: true,
    role: "CASE_CONSULTANT",
  });
  mocks.matterFindFirst.mockResolvedValue({ id: "matter-1" });
  mocks.resolveRoleUser.mockResolvedValue({
    role: "CASE_CONSULTANT",
    enabled: true,
    managerAuthorized: false,
    rolePermissions: [],
  });
  mocks.documentFindUnique.mockResolvedValue({
    status: "APPROVED",
    approvedById: "lawyer-1",
  });
  mocks.sealFindFirst.mockResolvedValue(null);
  mocks.invoiceFindMany.mockResolvedValue([]);
  mocks.archiveFindMany.mockResolvedValue([]);
  mocks.canApproveItem.mockResolvedValue(false);
  mocks.canExecuteInvoice.mockResolvedValue(false);
  mocks.financeLedgerReady.mockResolvedValue(false);
});

describe("谈案助理材料访问", () => {
  it("案件办理断言直接拒绝，不因历史成员关系放行", async () => {
    await expect(
      assertCanHandleMatter(
        { id: "case-consultant-1", role: "CASE_CONSULTANT" },
        "matter-1",
      ),
    ).rejects.toThrow("无权");
    expect(mocks.matterFindFirst).not.toHaveBeenCalled();
  });

  it("即使本人历史上传过材料，也不能读取案件材料", async () => {
    await expect(
      canReadDocument("case-consultant-1", {
        id: "matter-doc",
        uploadedById: "case-consultant-1",
        matterId: "matter-1",
        intakeId: null,
        deletedAt: null,
      }),
    ).resolves.toBe(false);
  });

  it("可读取由其被分配的收案附件", async () => {
    mocks.intakeFindUnique.mockResolvedValue({
      createdById: "advisor-1",
      ownerUserId: "lawyer-1",
      coUserIds: [],
      intakeAdvisorId: "advisor-1",
      caseConsultantId: "case-consultant-1",
      status: "INTAKE",
    });

    await expect(
      canReadDocument("case-consultant-1", {
        id: "intake-doc",
        uploadedById: "advisor-1",
        matterId: null,
        intakeId: "intake-1",
        deletedAt: null,
      }),
    ).resolves.toBe(true);
  });
});
