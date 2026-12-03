import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/users/actions", () => ({
  createUser: vi.fn(),
  updateUserRole: vi.fn(),
  updateUserSystemRole: vi.fn(),
  setUserActive: vi.fn(),
  setUserManagerAuthorized: vi.fn(),
  unlockUserLogin: vi.fn(),
  resetUserPassword: vi.fn(),
  forceEnforceTotp: vi.fn(),
}));
vi.mock("@/components/patterns/confirm-dialog", () => ({
  confirmDialog: vi.fn(async () => false),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { UsersView } from "@/app/(admin)/admin/users/_components/users-view";

type Users = React.ComponentProps<typeof UsersView>["users"];

const userBase = {
  email: "user@example.invalid",
  systemRole: "NONE" as const,
  managerAuthorized: false,
  roleDefinitionId: null,
  roleActive: true,
  phone: null,
  active: true,
  openResponsibilityCount: 0,
  lastLoginAt: null,
  lockedUntil: null,
  failedLoginAttempts: 0,
  totpEnabled: false,
  totpEnforced: false,
  createdAt: new Date("2026-12-03T00:00:00.000Z"),
  updatedAt: new Date("2026-12-03T00:00:00.000Z"),
  approvalMemberships: [],
  _count: { ownedMatters: 0, memberships: 0 },
};

const users = [
  {
    ...userBase,
    id: "advisor",
    name: "客户顾问甲",
    email: "advisor@example.invalid",
    role: "CLIENT_ADVISOR",
    roleName: "客户顾问",
  },
  {
    ...userBase,
    id: "lawyer",
    name: "律师乙",
    email: "lawyer@example.invalid",
    role: "LAWYER",
    roleName: "授薪律师",
  },
] satisfies Users;

afterEach(cleanup);

describe("用户管理岗位分配", () => {
  it("客户顾问不显示业务管理权按钮，其他岗位保持原入口", () => {
    render(<UsersView users={users} currentUserId="admin" />);

    const advisorRow = screen.getByText("客户顾问甲").closest("tr");
    const lawyerRow = screen.getByText("律师乙").closest("tr");
    expect(advisorRow).not.toBeNull();
    expect(lawyerRow).not.toBeNull();
    expect(
      within(advisorRow!).queryByRole("button", { name: /授管理权|撤管理权/ }),
    ).not.toBeInTheDocument();
    expect(
      within(lawyerRow!).getByRole("button", { name: "授管理权" }),
    ).toBeVisible();
  });
});
