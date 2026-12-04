import { render, screen } from "@testing-library/react";
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
  requireCrmSession: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: mocks.redirect,
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    salesLead: {
      findFirst: mocks.findFirst,
    },
  },
}));

vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));

vi.mock("@/app/(app)/crm/_components/call-outcome-sheet", () => ({
  CallOutcomeSheet: () => null,
}));

vi.mock("@/app/(app)/crm/_components/follow-up-composer", () => ({
  FollowUpComposer: () => null,
}));

vi.mock("@/app/(app)/crm/_components/handoff-lead-button", () => ({
  HandoffLeadButton: () => null,
}));

import CrmLeadDetailPage from "@/app/(app)/crm/leads/[id]/page";

const CLIENT_ID = "cmcrmclient0000000000000001";
const LEAD_ID = "cmcrmlead0000000000000001";
const OWNER_ID = "cmcrmuser0000000000000001";
const OTHER_OWNER_ID = "cmcrmuser0000000000000002";

function session({
  readScope = "OWN",
  writeScope = "OWN",
}: {
  readScope?: "OWN" | "ALL";
  writeScope?: "OWN" | "ALL";
} = {}) {
  return {
    session: {
      user: {
        id: OWNER_ID,
        role: "CUSTOM",
        rolePermissions: [
          { permissionKey: "crm.read", scope: readScope },
          { permissionKey: "crm.write", scope: writeScope },
        ],
        managerAuthorized: false,
      },
    },
    scope: readScope,
  };
}

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: LEAD_ID,
    title: "劳动争议咨询",
    clientId: CLIENT_ID,
    contactName: "王经理",
    contactPhone: "13900000000",
    ownerId: OWNER_ID,
    stage: "NEW",
    intentLevel: "A",
    nextFollowUpAt: null,
    poolStatus: "OWNED",
    closedAt: null,
    client: {
      name: "某企业有限公司",
      phone: "13800000000",
    },
    owner: {
      id: OWNER_ID,
      name: "销售甲",
    },
    source: null,
    intake: null,
    activities: [],
    followUps: [],
    ...overrides,
  };
}

async function renderDetail(
  nextLead = lead(),
  nextSession = session(),
) {
  mocks.requireCrmSession.mockResolvedValue(nextSession);
  mocks.findFirst.mockResolvedValue(nextLead);
  const page = await CrmLeadDetailPage({
    params: Promise.resolve({ id: LEAD_ID }),
  });
  render(page);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  });
  mocks.notFound.mockImplementation(() => {
    throw new Error("NOT_FOUND");
  });
});

describe("销售机会详情联系人快照", () => {
  it("优先显示并拨打本次联系人快照电话", async () => {
    await renderDetail(
      lead({ contactPhone: "010 12345678 转123" }),
    );

    expect(screen.getByText("王经理")).toBeVisible();
    expect(screen.getByText("010 12345678 转123")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute("href", "tel:01012345678;ext=123");
    expect(screen.queryByText("13800000000")).not.toBeInTheDocument();
  });

  it("联系人快照电话为空时回退客户电话", async () => {
    await renderDetail(lead({ contactPhone: null }));

    expect(screen.getByText("13800000000")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute("href", "tel:13800000000");
  });

  it("联系人快照电话为空字符串时仍回退客户电话", async () => {
    await renderDetail(lead({ contactPhone: "" }));

    expect(screen.getByText("13800000000")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /打电话/ }),
    ).toHaveAttribute("href", "tel:13800000000");
  });

  it("非法电话保留授权文本但不生成 tel 链接", async () => {
    await renderDetail(lead({ contactPhone: "待确认" }));

    expect(screen.getByText("待确认")).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("电话格式不可拨"),
    ).toBeVisible();
  });

  it("已授权但完全没有电话时显示未留电话", async () => {
    await renderDetail(
      lead({
        contactPhone: null,
        client: {
          name: "某企业有限公司",
          phone: null,
        },
      }),
    );

    expect(screen.getByText("未留电话")).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
  });

  it("read=ALL/write=OWN 查看他人已领取机会时隐藏全部联系方式与 tel", async () => {
    await renderDetail(
      lead({
        ownerId: OTHER_OWNER_ID,
        owner: { id: OTHER_OWNER_ID, name: "销售乙" },
      }),
      session({ readScope: "ALL", writeScope: "OWN" }),
    );

    expect(
      screen.getByRole("heading", { name: "某企业有限公司" }),
    ).toBeVisible();
    expect(screen.queryByText("王经理")).not.toBeInTheDocument();
    expect(screen.queryByText("13900000000")).not.toBeInTheDocument();
    expect(screen.queryByText("13800000000")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
  });

  it("read=ALL/write=OWN 查看公海未领取机会时隐藏联系方式", async () => {
    await renderDetail(
      lead({
        ownerId: null,
        owner: null,
        poolStatus: "POOL",
      }),
      session({ readScope: "ALL", writeScope: "OWN" }),
    );

    expect(screen.queryByText("王经理")).not.toBeInTheDocument();
    expect(screen.queryByText("13900000000")).not.toBeInTheDocument();
    expect(screen.queryByText("13800000000")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /打电话/ }),
    ).not.toBeInTheDocument();
  });
});
