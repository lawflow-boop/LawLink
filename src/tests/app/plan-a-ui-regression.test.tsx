// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { redirectMock, sessionState, db } = vi.hoisted(() => ({
  redirectMock: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  sessionState: {
    user: {
      id: "cpartner00000000000000001",
      name: "周岚",
      role: "PRINCIPAL_LAWYER",
      systemRole: "NONE",
      managerAuthorized: false,
      rolePermissions: undefined as any
    }
  },
  db: {
    user: { findUnique: vi.fn() },
    matter: { findMany: vi.fn(), count: vi.fn(async () => 0) },
    deadline: { count: vi.fn(async () => 0) },
    approvalRequest: { findMany: vi.fn(async () => []) },
    reimbursement: { findFirst: vi.fn() }
  }
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  redirect: redirectMock,
  notFound: vi.fn(() => { throw new Error("NOT_FOUND"); })
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: sessionState }),
  signOut: vi.fn()
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => sessionState),
  requireSession: vi.fn(async () => sessionState)
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/server/reimbursements/actions", () => ({ submitReimbursement: vi.fn() }));
vi.mock("@/server/users/actions", () => ({
  createUser: vi.fn(),
  updateUserRole: vi.fn(),
  updateUserSystemRole: vi.fn(),
  setUserActive: vi.fn(),
  setUserManagerAuthorized: vi.fn(async () => ({ ok: true })),
  setUserConflictReviewer: vi.fn(),
  unlockUserLogin: vi.fn(),
  resetUserPassword: vi.fn(),
  forceEnforceTotp: vi.fn()
}));
vi.mock("@/server/reports/queries", () => ({
  getReportData: vi.fn(async () => ({
    financeReady: true,
    period: { label: "本月", start: new Date(), end: new Date() },
    kpis: { newIntake: 1, inProgress: 1, closed: 0, archived: 0, archiveRate: 0 },
    byCategory: [],
    byLawyer: [],
    byClientReceivable: [],
    byClientSource: []
  })),
  periodPresets: vi.fn(() => ({
    month: { label: "本月" },
    quarter: { label: "本季" },
    year: { label: "本年" },
    lastYear: { label: "去年" }
  }))
}));
vi.mock("@/server/reports/resolve-period", () => ({
  resolveReportPeriod: vi.fn(() => ({
    periodKey: "month",
    period: { label: "本月", start: new Date(), end: new Date() },
    startStr: "",
    endStr: "",
    error: null
  }))
}));
vi.mock("@/server/reports/analytics", () => ({
  getCaseCycleAnalysis: vi.fn(async () => ({ avgDays: 0, buckets: [] }))
}));
vi.mock("@/app/(app)/reports/_components/reports-view", () => ({
  ReportsView: () => <div data-testid="reports-view">律所经营报表</div>
}));
vi.mock("@/server/clients/actions", () => ({
  getClientById: vi.fn(async () => ({
    id: "c1",
    name: "华东实业",
    type: "COMPANY",
    idType: "USCC",
    idNumber: null,
    address: "上海",
    phone: "13800000000",
    email: null,
    source: "老客户",
    tags: [],
    notes: null,
    legalRep: "张总",
    cooperationStatus: "SIGNED",
    industry: null,
    gender: null,
    ethnicity: null,
    createdAt: new Date("2026-01-01"),
    contacts: [],
    matters: []
  })),
  getClientFinanceSummary: vi.fn(async () => ({ contractTotal: 0, receivable: 0, received: 0, allocated: 0, pending: 0 }))
}));
vi.mock("@/server/clients/insights", () => ({
  getClientInsights: vi.fn(async () => ({ suspects: [], matters: [], activity: [], sameSource: 1, totalClients: 1 }))
}));
vi.mock("@/app/(app)/clients/[id]/_components/client-edit-button", () => ({
  ClientEditButton: () => <button type="button">编辑客户</button>
}));
vi.mock("@/app/(app)/clients/[id]/_components/client-detail-parts", () => ({
  AddContactButton: () => <button type="button">新增联系人</button>,
  MergeBanner: () => <button type="button">合并客户</button>
}));
vi.mock("@/components/layout/topbar-link-action", () => ({
  TopbarLinkAction: () => null
}));
vi.mock("@/server/settings/firm-profile", () => ({
  getFirmProfile: vi.fn(async () => ({ firmName: "LawLink", firmSubtitle: "工作台", logoDataUrl: null }))
}));
vi.mock("@/components/layout/admin-shell", () => ({
  adminNavigation: [],
  AdminShell: ({ children }: { children: React.ReactNode }) => <div data-testid="admin-shell">{children}</div>
}));
vi.mock("@/app/(admin)/admin/import/_components/matter-import-view", () => ({
  MatterImportView: ({ previewOnly }: { previewOnly: boolean }) => <div data-testid="import-view" data-preview-only={previewOnly}>批量导入工作区</div>
}));
vi.mock("@/server/navigation/counts", () => ({
  getNavigationCounts: vi.fn(async () => ({}))
}));
vi.mock("@/lib/approvals/service", () => ({
  approvalSettings: vi.fn(async () => ({ enabled: true, allowSelfApproval: false })),
  resolveReimbursementRoute: vi.fn()
}));

import { ExpenseForm, type ExpenseRouteHint } from "@/app/(app)/approvals/reimbursements/new/expense-form";
import NewExpense from "@/app/(app)/approvals/reimbursements/new/page";
import { UsersView } from "@/app/(admin)/admin/users/_components/users-view";
import ReportsPage from "@/app/(app)/reports/page";
import ClientDetailPage from "@/app/(app)/clients/[id]/page";
import AdminLayout from "@/app/(admin)/admin/layout";
import MatterImportPage from "@/app/(admin)/admin/import/page";
import { Sidebar } from "@/components/layout/sidebar";
import { resolveReimbursementRoute } from "@/lib/approvals/service";

const partnerWithDuty = {
  id: "cpartner-duty",
  name: "周岚（行政职务）",
  role: "PRINCIPAL_LAWYER",
  systemRole: "NONE",
  managerAuthorized: true,
  rolePermissions: undefined
};
const partnerPlain = {
  id: "cpartner-plain",
  name: "张合伙人（无行政职务）",
  role: "PRINCIPAL_LAWYER",
  systemRole: "NONE",
  managerAuthorized: false,
  rolePermissions: undefined
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionState.user = { ...partnerPlain };
  db.user.findUnique.mockResolvedValue({ avatar: null });
  db.matter.findMany.mockResolvedValue([]);
  db.reimbursement.findFirst.mockResolvedValue(null);
});

describe("合成会话页面回归：有行政职务合伙人 vs 无行政职务合伙人", () => {
  it("侧栏入口：有行政职务合伙人可见「报表」，无行政职务合伙人不可见「报表」", () => {
    const firm = { name: "LawLink", subtitle: "工作台", logoDataUrl: null };
    sessionState.user = { ...partnerWithDuty };
    const { unmount } = render(<Sidebar firm={firm} />);
    expect(screen.getByText("报表")).toBeTruthy();
    unmount();

    sessionState.user = { ...partnerPlain };
    render(<Sidebar firm={firm} />);
    expect(screen.queryByText("报表")).toBeNull();
  });

  it("报表页：有行政职务合伙人正常渲染，无行政职务合伙人重定向回首页", async () => {
    sessionState.user = { ...partnerWithDuty };
    const okNode = await ReportsPage({ searchParams: Promise.resolve({}) });
    render(okNode);
    expect(screen.getByTestId("reports-view")).toBeTruthy();
    expect(db.deadline.count).toHaveBeenCalledTimes(2);
    expect(db.approvalRequest.findMany).toHaveBeenCalledTimes(1);

    sessionState.user = { ...partnerPlain };
    await expect(ReportsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT:/");
    expect(db.deadline.count).toHaveBeenCalledTimes(2);
    expect(db.approvalRequest.findMany).toHaveBeenCalledTimes(1);
  });

  it("客户详情维护入口：有行政职务合伙人可见编辑/合并/新增联系人，无行政职务合伙人全部隐藏", async () => {
    sessionState.user = { ...partnerWithDuty };
    const withDutyView = await ClientDetailPage({ params: Promise.resolve({ id: "c1" }) });
    const { unmount } = render(withDutyView);
    expect(screen.getByRole("button", { name: "编辑客户" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "合并客户" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "新增联系人" })).toBeTruthy();
    unmount();

    sessionState.user = { ...partnerPlain };
    const plainView = await ClientDetailPage({ params: Promise.resolve({ id: "c1" }) });
    render(plainView);
    expect(screen.queryByRole("button", { name: "编辑客户" })).toBeNull();
    expect(screen.queryByRole("button", { name: "合并客户" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新增联系人" })).toBeNull();
  });

  it("后台保留项（AdminLayout 与批量导入页）：有行政职务合伙人可进入，无行政职务合伙人被重定向", async () => {
    sessionState.user = { ...partnerWithDuty };
    const layoutNode = await AdminLayout({ children: <span>ok</span> });
    const importNode = await MatterImportPage();
    const { unmount } = render(<>{layoutNode}{importNode}</>);
    expect(screen.getByTestId("admin-shell")).toBeTruthy();
    expect(screen.getByTestId("import-view")).toHaveAttribute("data-preview-only", "true");
    unmount();

    sessionState.user = { ...partnerPlain };
    await expect(AdminLayout({ children: <span>no</span> })).rejects.toThrow("REDIRECT:/settings/profile");
    await expect(MatterImportPage()).rejects.toThrow("REDIRECT:/settings/profile");
  });
});

describe("报销送审页路由提示与阻断（NewExpense + ExpenseForm）", () => {
  const matters = [{ id: "m1", internalCode: "LL-01", title: "甲诉乙合同案" }];

  it("服务端页 NewExpense 预计算路由并在页面顶部明示审批人，切换费用归属时动态更新", async () => {
    db.matter.findMany.mockResolvedValue([{ id: "m1", internalCode: "LL-01", title: "甲诉乙合同案", category: "CIVIL_COMMERCIAL" }]);
    vi.mocked(resolveReimbursementRoute).mockImplementation(async (_uid, cat) =>
      cat
        ? { route: "TEAM_LEADER", reason: "TEAM_MEMBER", leaderNames: ["周岚"], approvers: [{ id: "u2", name: "周岚" }], blockCode: null, blockMessage: null }
        : { route: "DESIGNATED", reason: "PUBLIC_EXPENSE", leaderNames: [], approvers: [{ id: "u1", name: "叶森" }, { id: "u2", name: "周岚" }], blockCode: null, blockMessage: null }
    );
    const page = await NewExpense({ searchParams: Promise.resolve({ matterId: "m1" }) });
    render(page);
    expect(screen.getByRole("status").textContent).toContain("所属团队负责人：周岚");
    expect((screen.getByRole("button", { name: "提交报销" }) as HTMLButtonElement).disabled).toBe(false);

    const matterSelect = screen.getByLabelText("费用归属");
    fireEvent.keyDown(matterSelect, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "所级公共费用" }));
    expect(screen.getByRole("status").textContent).toContain("所级指定审批人：叶森、周岚");
  });

  it("未配置所级指定审批组与仅申请人本人时均显示红框并禁用提交", () => {
    const emptyHints: Record<string, ExpenseRouteHint> = {
      public: { route: "DESIGNATED", reason: "PUBLIC_EXPENSE", approverNames: [], blockMessage: "未配置所级指定审批组" },
      m1: { route: "DESIGNATED", reason: "NO_TEAM", approverNames: [], blockMessage: "未配置所级指定审批组" }
    };
    const { rerender } = render(
      <ExpenseForm matters={matters} initialSelection="m1" routeHints={emptyHints}>
        <div />
      </ExpenseForm>
    );
    expect(screen.getByRole("alert").textContent).toContain("未配置所级指定审批组");
    expect((screen.getByRole("button", { name: "提交报销" }) as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <ExpenseForm
        matters={matters}
        initialSelection="m1"
        routeHints={{
          public: { route: "DESIGNATED", reason: "PUBLIC_EXPENSE", approverNames: [], blockMessage: "所级指定报销审批人仅有你本人，报销禁止自审" },
          m1: { route: "DESIGNATED", reason: "TEAM_LEADER_SELF", approverNames: [], blockMessage: "所级指定报销审批人仅有你本人，报销禁止自审" }
        }}
      >
        <div />
      </ExpenseForm>
    );
    expect(screen.getByRole("alert").textContent).toContain("仅有你本人");
    expect((screen.getByRole("button", { name: "提交报销" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("用户管理页行政职务展示（UsersView）", () => {
  it("合伙人不再显示「岗位自带」，按 managerAuthorized 与 adminTitle 单行展示行政职务并在操作菜单可设置", async () => {
    const now = new Date();
    render(
      <UsersView
        currentUserId="admin-1"
        users={[
          {
            id: "partner-plain", name: "普通合伙人", email: "p1@lawlink.local",
            role: "PRINCIPAL_LAWYER", systemRole: "NONE", managerAuthorized: false, adminTitle: "",
            phone: null, active: true, lastLoginAt: null, createdAt: now, updatedAt: now,
            approvalMemberships: [], _count: { ownedMatters: 0, memberships: 0 }
          },
          {
            id: "partner-chair", name: "周岚", email: "zhoulan@lawlink.local",
            role: "PRINCIPAL_LAWYER", systemRole: "NONE", managerAuthorized: true, adminTitle: "管委会主任",
            phone: null, active: true, lastLoginAt: null, createdAt: now, updatedAt: now,
            approvalMemberships: [], _count: { ownedMatters: 0, memberships: 0 }
          }
        ]}
      />
    );
    expect(screen.queryByText("岗位自带")).toBeNull();
    expect(screen.queryByText("无行政职务")).toBeNull();
    expect(screen.getByText("行政职务 · 管委会主任")).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("button", { name: "更多操作：普通合伙人" }), { key: "ArrowDown" });
    const grantItem = await screen.findByRole("menuitem", { name: "授行政职务" });
    expect(grantItem).toBeTruthy();
    fireEvent.keyDown(grantItem, { key: "Escape" });

    fireEvent.keyDown(screen.getByRole("button", { name: "更多操作：周岚" }), { key: "ArrowDown" });
    expect(await screen.findByRole("menuitem", { name: "行政职务" })).toBeTruthy();
  });
});
