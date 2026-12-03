import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { setUserManagerAuthorized } from "@/server/users/actions";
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
  {
    ...userBase,
    id: "custom",
    name: "自定义成员丙",
    email: "custom@example.invalid",
    role: "CUSTOM",
    roleName: "档案专员",
  },
  {
    ...userBase,
    id: "principal",
    name: "合伙人丁",
    email: "principal@example.invalid",
    role: "PRINCIPAL_LAWYER",
    roleName: "合伙人",
  },
  {
    ...userBase,
    id: "stale-advisor",
    name: "历史客户顾问戊",
    email: "stale-advisor@example.invalid",
    role: "CLIENT_ADVISOR",
    roleName: "客户顾问",
    managerAuthorized: true,
  },
  {
    ...userBase,
    id: "stale-custom",
    name: "历史自定义成员己",
    email: "stale-custom@example.invalid",
    role: "CUSTOM",
    roleName: "档案专员",
    managerAuthorized: true,
  },
] satisfies Users;

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(confirmDialog).mockResolvedValue(true);
  vi.mocked(setUserManagerAuthorized).mockResolvedValue({
    ok: true,
    managerAuthorized: false,
  });
});

describe("用户管理岗位分配", () => {
  it("客户顾问、自定义角色和合伙人不显示业务管理权操作", () => {
    render(<UsersView users={users} currentUserId="admin" />);

    for (const name of ["客户顾问甲", "自定义成员丙", "合伙人丁"]) {
      const row = screen.getByText(name).closest("tr");
      expect(row).not.toBeNull();
      expect(
        within(row!).queryByRole("button", {
          name: /授管理权|撤管理权|清除管理权/,
        }),
      ).not.toBeInTheDocument();
    }
    const lawyerRow = screen.getByText("律师乙").closest("tr");
    expect(lawyerRow).not.toBeNull();
    expect(
      within(lawyerRow!).getByRole("button", { name: "授管理权" }),
    ).toBeVisible();
  });

  it("历史无效管理权显示待清理状态并允许清除", async () => {
    render(<UsersView users={users} currentUserId="admin" />);

    for (const name of ["历史客户顾问戊", "历史自定义成员己"]) {
      const row = screen.getByText(name).closest("tr");
      expect(row).not.toBeNull();
      expect(within(row!).getByText("待清理无效管理权")).toBeVisible();
      expect(
        within(row!).queryByText("业务管理权"),
      ).not.toBeInTheDocument();
      expect(
        within(row!).getByRole("button", { name: "清除管理权" }),
      ).toBeVisible();
    }

    const staleAdvisorRow = screen.getByText("历史客户顾问戊").closest("tr");
    fireEvent.click(
      within(staleAdvisorRow!).getByRole("button", { name: "清除管理权" }),
    );

    await waitFor(() =>
      expect(setUserManagerAuthorized).toHaveBeenCalledWith({
        id: "stale-advisor",
        managerAuthorized: false,
        expectedManagerAuthorized: true,
      }),
    );
  });
});
