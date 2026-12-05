// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  matterFindFirst: vi.fn(),
  archiveBorrowFindFirst: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    matter: { findFirst: mocks.matterFindFirst },
    archiveBorrowRequest: { findFirst: mocks.archiveBorrowFindFirst },
  },
}));

import {
  assertCanReadMatter,
  clientVisibilityFilter,
  hasMatterBusinessAccess,
  intakeReadVisibilityFilter,
  intakeVisibilityFilter,
  matterFinanceVisibilityFilter,
  matterReadVisibilityFilter,
  matterVisibilityFilter,
} from "@/lib/permissions";
import { reportAccess } from "@/lib/roles/report-scope";

const ownedIntakeFilter = {
  OR: [
    { createdById: "case-consultant-1" },
    { ownerUserId: "case-consultant-1" },
    { coUserIds: { has: "case-consultant-1" } },
    { intakeAdvisorId: "case-consultant-1" },
    { caseConsultantId: "case-consultant-1" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.matterFindFirst.mockResolvedValue({ id: "matter-1" });
  mocks.archiveBorrowFindFirst.mockResolvedValue({ id: "borrow-1" });
});

describe("谈案助理可见性", () => {
  it("正式案件正文与案件财务范围恒为空", () => {
    expect(
      matterVisibilityFilter("case-consultant-1", "CASE_CONSULTANT"),
    ).toEqual({ id: { in: [] } });
    expect(
      matterReadVisibilityFilter("case-consultant-1", "CASE_CONSULTANT"),
    ).toEqual({ id: { in: [] } });
    expect(
      matterFinanceVisibilityFilter("case-consultant-1", "CASE_CONSULTANT"),
    ).toEqual({ id: { in: [] } });
  });

  it("收案可见范围覆盖创建、主办、协办和两个业绩归属字段", () => {
    expect(
      intakeVisibilityFilter("case-consultant-1", "CASE_CONSULTANT"),
    ).toEqual(ownedIntakeFilter);
    expect(
      intakeReadVisibilityFilter("case-consultant-1", "CASE_CONSULTANT"),
    ).toEqual(ownedIntakeFilter);
  });

  it("客户只通过本人销售线索或本人可见收案关联", () => {
    expect(
      clientVisibilityFilter("case-consultant-1", "CASE_CONSULTANT"),
    ).toEqual({
      OR: [
        { salesLeads: { some: { ownerId: "case-consultant-1" } } },
        { intakes: { some: ownedIntakeFilter } },
      ],
    });
  });

  it("报表无法恢复案件或财务范围", () => {
    expect(
      reportAccess({ id: "case-consultant-1", role: "CASE_CONSULTANT" }),
    ).toEqual({
      matters: { id: { in: [] } },
      finance: { id: { in: [] } },
    });
  });

  it("归档借阅不能绕过谈案助理的案件禁入", async () => {
    await expect(
      assertCanReadMatter(
        "case-consultant-1",
        "CASE_CONSULTANT",
        "matter-1",
      ),
    ).rejects.toThrow("案件不存在");
    expect(mocks.matterFindFirst).not.toHaveBeenCalled();
    expect(mocks.archiveBorrowFindFirst).not.toHaveBeenCalled();
  });

  it("案件业务访问直接拒绝且不查询案件", async () => {
    await expect(
      hasMatterBusinessAccess(
        "case-consultant-1",
        "CASE_CONSULTANT",
        "matter-1",
      ),
    ).resolves.toBe(false);
    expect(mocks.matterFindFirst).not.toHaveBeenCalled();
  });
});
