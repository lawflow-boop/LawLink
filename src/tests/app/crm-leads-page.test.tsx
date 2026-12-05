import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listSalesLeads: vi.fn(),
  requireCrmSession: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));

vi.mock("@/server/crm/leads", () => ({
  listSalesLeads: mocks.listSalesLeads,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@/server/crm/activities", () => ({
  recordSalesLeadActivity: vi.fn(),
}));

vi.mock("@/lib/crm/outbox", () => ({
  queueCrmActivity: vi.fn(),
}));

import CrmLeadsPage from "@/app/(app)/crm/leads/page";

afterEach(cleanup);

describe("CRM 销售机会页面", () => {
  it("标题和空状态统一使用销售机会，不再把机会称作客户", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "user-1",
          role: "PRINCIPAL_LAWYER",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(
      screen.getByRole("heading", { name: "销售机会" }),
    ).toBeVisible();
    expect(screen.getByText("共 0 个销售机会")).toBeVisible();
    expect(screen.getByText("没有符合条件的销售机会")).toBeVisible();
  });

  it("CLIENT_ADVISOR 有 crm.write 时显示新增客户入口", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "advisor-1",
          role: "CLIENT_ADVISOR",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    const link = screen.getByRole("link", { name: "新增客户" });
    expect(link).toBeVisible();
    expect(link).toHaveAttribute("href", "/crm/customers/new");
  });

  it("没有 crm.write 时不显示新增客户入口", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "custom-reader-1",
          role: "CUSTOM",
          rolePermissions: [
            { permissionKey: "crm.read", scope: "ALL" },
          ],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(
      screen.getByRole("heading", { name: "销售机会" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "新增客户" }),
    ).not.toBeInTheDocument();
  });

  it("managerAuthorized=true 且仅 crm.read=ALL 时不显示新增客户入口", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "manager-reader-1",
          role: "LAWYER",
          rolePermissions: [
            { permissionKey: "crm.read", scope: "ALL" },
          ],
          managerAuthorized: true,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(
      screen.getByRole("heading", { name: "销售机会" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "新增客户" }),
    ).not.toBeInTheDocument();
  });

  it("已领取机会按 contactPhone 优先、client.phone 回退并展示联系人姓名", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "advisor-1",
          role: "CLIENT_ADVISOR",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [
        {
          id: "cmcrmlead0000000000000001",
          title: "劳动争议咨询",
          contactName: "王经理",
          contactPhone: "+86 139 0000 0000 ext 123",
          ownerId: "advisor-1",
          stage: "NEW",
          intentLevel: "A",
          nextFollowUpAt: null,
          lastEffectiveFollowUpAt: null,
          poolStatus: "OWNED",
          client: {
            id: "cmcrmclient0000000000000001",
            name: "某企业有限公司",
            type: "COMPANY",
            phone: "13800000000",
          },
          source: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(screen.getByText("王经理")).toBeVisible();
    expect(
      screen.getByText("+86 139 0000 0000 ext 123"),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute(
      "href",
      "tel:+8613900000000;ext=123",
    );
    expect(screen.queryByText("13800000000")).not.toBeInTheDocument();
  });

  it("公海或无权联系人 DTO 字段缺失时页面不渲染姓名、电话或 tel", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "advisor-1",
          role: "CLIENT_ADVISOR",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [
        {
          id: "cmcrmlead0000000000000002",
          title: "公海咨询",
          ownerId: null,
          stage: "NEW",
          intentLevel: null,
          nextFollowUpAt: null,
          lastEffectiveFollowUpAt: null,
          poolStatus: "POOL",
          client: {
            id: "cmcrmclient0000000000000002",
            name: "公海企业有限公司",
            type: "COMPANY",
          },
          source: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({ scope: "all" }),
    });
    render(page);

    expect(
      screen.getByRole("link", { name: "公海企业有限公司" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/13900000000|13800000000/)).not.toBeInTheDocument();
  });

  it("联系人快照电话为空字符串时列表回退客户电话", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "advisor-1",
          role: "CLIENT_ADVISOR",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [
        {
          id: "cmcrmlead0000000000000003",
          title: "空快照电话",
          contactName: "赵经理",
          contactPhone: "",
          ownerId: "advisor-1",
          stage: "NEW",
          intentLevel: null,
          nextFollowUpAt: null,
          lastEffectiveFollowUpAt: null,
          poolStatus: "OWNED",
          client: {
            id: "cmcrmclient0000000000000003",
            name: "回退企业有限公司",
            type: "COMPANY",
            phone: "13800000000",
          },
          source: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(screen.getByText("13800000000")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute("href", "tel:13800000000");
  });

  it("列表对已存但不可拨的电话显示格式提示且不生成 tel", async () => {
    mocks.requireCrmSession.mockResolvedValue({
      session: {
        user: {
          id: "advisor-1",
          role: "CLIENT_ADVISOR",
          rolePermissions: [],
          managerAuthorized: false,
        },
      },
    });
    mocks.listSalesLeads.mockResolvedValue({
      items: [
        {
          id: "cmcrmlead0000000000000004",
          title: "不可拨电话",
          contactName: "钱经理",
          contactPhone: "待确认",
          ownerId: "advisor-1",
          stage: "NEW",
          intentLevel: null,
          nextFollowUpAt: null,
          lastEffectiveFollowUpAt: null,
          poolStatus: "OWNED",
          client: {
            id: "cmcrmclient0000000000000004",
            name: "不可拨企业有限公司",
            type: "COMPANY",
            phone: "13800000000",
          },
          source: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
    });

    const page = await CrmLeadsPage({
      searchParams: Promise.resolve({}),
    });
    render(page);

    expect(screen.getByText("待确认")).toBeVisible();
    expect(
      screen.getByText("电话格式不可拨"),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
  });
});
