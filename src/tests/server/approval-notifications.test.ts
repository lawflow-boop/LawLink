// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, createNotification } = vi.hoisted(() => ({
  db: { user: { findMany: vi.fn() } },
  createNotification: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/server/notifications/create", () => ({ createNotification }));
vi.mock("@/lib/approvals/service", () => ({
  approvalContextFor: vi.fn(),
  approvalRecipients: vi.fn(),
}));

import { MANAGER_AUTHORIZABLE_EXCLUDED_ROLES } from "@/lib/roles/catalog";
import { notifyRoleApprovers } from "@/server/notifications/approval";

beforeEach(() => {
  vi.resetAllMocks();
  db.user.findMany.mockResolvedValue([{ id: "manager-1" }]);
});

describe("审批通知角色收件人", () => {
  it("管理者查询排除 CUSTOM 与客户顾问历史脏值", async () => {
    await notifyRoleApprovers({
      roles: ["PRINCIPAL_LAWYER"],
      title: "新的外部联系人待审批",
      href: "/contacts",
      refType: "ExternalContact",
      refId: "contact-1",
    });

    expect(db.user.findMany).toHaveBeenCalledWith({
      where: {
        active: true,
        role: { notIn: MANAGER_AUTHORIZABLE_EXCLUDED_ROLES },
        OR: [
          { managerAuthorized: true },
          { role: { in: ["PRINCIPAL_LAWYER"] } },
        ],
      },
      select: { id: true },
    });
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "manager-1",
        title: "新的外部联系人待审批",
      }),
    );
  });
});
