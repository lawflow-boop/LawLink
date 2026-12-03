// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";

const mocks = vi.hoisted(() => ({
  tx: {},
  prisma: {
    $transaction: vi.fn(),
  },
  getSession: vi.fn(),
  crmScopeFor: vi.fn(),
  recordSalesLeadActivityTx: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/roles/catalog", () => ({
  crmScopeFor: mocks.crmScopeFor,
}));
vi.mock("@/server/crm/activity-core", () => ({
  recordSalesLeadActivityTx: mocks.recordSalesLeadActivityTx,
}));

import { POST } from "@/app/api/crm/operations/activity/route";

const BODY = {
  salesLeadId: "cmcrmlead0000000000000001",
  channel: "PHONE",
  direction: "OUTBOUND",
  outcome: "CONNECTED",
  summary: "客户询问代理费",
  occurredAt: "2026-12-03T10:00:00.000Z",
  operationId: "11111111-1111-4111-8111-111111111111",
};

function request(body: unknown = BODY) {
  return new Request("https://firm.test/api/crm/operations/activity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function authenticated(scope: "OWN" | "ALL" | null = "OWN") {
  mocks.getSession.mockResolvedValue({
    user: {
      id: "cmcrmuser0000000000000001",
      role: "CLIENT_ADVISOR",
      rolePermissions: [],
      managerAuthorized: false,
    },
  });
  mocks.crmScopeFor.mockReturnValue(scope);
}

describe("CRM 跟进补交接口", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.recordSalesLeadActivityTx.mockResolvedValue({
      ok: true,
      id: "activity-1",
      effective: true,
    });
  });

  it("未登录返回 401", async () => {
    mocks.getSession.mockResolvedValue(null);

    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mocks.recordSalesLeadActivityTx).not.toHaveBeenCalled();
  });

  it("无客户经营写权限返回 403", async () => {
    authenticated(null);

    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(mocks.recordSalesLeadActivityTx).not.toHaveBeenCalled();
  });

  it("输入不合法返回 400 且不回显内部错误", async () => {
    authenticated();

    const response = await POST(request({ ...BODY, summary: "" }));
    const json = await response.json();
    expect(response.status).toBe(400);
    expect(json.error).toBe("INVALID_INPUT");
  });

  it("使用与在线动作相同的事务核心补交", async () => {
    authenticated();

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      id: "activity-1",
      effective: true,
    });
    expect(mocks.recordSalesLeadActivityTx).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        id: "cmcrmuser0000000000000001",
        role: "CLIENT_ADVISOR",
      }),
      expect.objectContaining({ operationId: BODY.operationId }),
    );
  });

  it("业务冲突返回 409 和可读提示", async () => {
    authenticated();
    mocks.recordSalesLeadActivityTx.mockRejectedValue(
      new ActionError("销售机会已被其他人更新，请刷新后重试"),
    );

    const response = await POST(request());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "销售机会已被其他人更新，请刷新后重试",
    });
  });
});
