// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { leadPoolRuleSchema } from "@/server/crm/schemas";

const mocks = vi.hoisted(() => {
  const tx = {
    leadPoolRule: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  };
  const prisma = {
    leadPoolRule: {
      upsert: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    salesLead: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return {
    tx,
    prisma,
    requireCrmSession: vi.fn(),
    revalidatePath: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/crm/session", () => ({
  requireCrmSession: mocks.requireCrmSession,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  getLeadPoolRule,
  previewLeadPoolRule,
  saveLeadPoolRule,
} from "@/server/crm/rules";

const USER_ID = "cmcrmuser0000000000000001";
const NOW = new Date("2026-12-20T09:00:00+08:00");

function session() {
  return {
    session: {
      user: {
        id: USER_ID,
        role: "PRINCIPAL_LAWYER",
        rolePermissions: [],
        managerAuthorized: false,
      },
    },
    scope: "ALL" as const,
  };
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: "default",
    version: 4,
    enabled: true,
    warningDays: 7,
    graceDays: 3,
    firstFollowUpHours: 24,
    maxActiveLeads: null,
    timezone: "Asia/Shanghai",
    lastScannedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00+08:00"),
    updatedAt: new Date("2026-12-01T00:00:00+08:00"),
    ...overrides,
  };
}

function lead(
  id: string,
  ownerAssignedAt: Date,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    ownerAssignedAt,
    lastEffectiveFollowUpAt: null,
    nextFollowUpAt: null,
    protectionUntil: null,
    firstFollowUpDueAt: null,
    poolStatus: "OWNED",
    closedAt: null,
    intake: null,
    ...overrides,
  };
}

describe("公海规则输入", () => {
  it("接受默认规则", () => {
    expect(
      leadPoolRuleSchema.safeParse({
        version: 1,
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 24,
        maxActiveLeads: null,
      }).success,
    ).toBe(true);
  });

  it("拒绝 0 天和超上限的首跟时长", () => {
    expect(
      leadPoolRuleSchema.safeParse({
        version: 1,
        enabled: true,
        warningDays: 0,
        graceDays: 3,
        firstFollowUpHours: 24,
      }).success,
    ).toBe(false);
    expect(
      leadPoolRuleSchema.safeParse({
        version: 1,
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 721,
      }).success,
    ).toBe(false);
  });
});

describe("公海规则服务端行为", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.setSystemTime(NOW);
    mocks.requireCrmSession.mockResolvedValue(session());
    mocks.prisma.$transaction.mockImplementation(async (callback) =>
      callback(mocks.tx),
    );
    mocks.prisma.leadPoolRule.upsert.mockResolvedValue(rule());
    mocks.tx.leadPoolRule.findUnique.mockResolvedValue(rule());
    mocks.tx.leadPoolRule.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.auditLog.create.mockResolvedValue({});
    mocks.prisma.salesLead.findMany.mockResolvedValue([]);
  });

  it("默认规则不存在时创建单例", async () => {
    await expect(getLeadPoolRule()).resolves.toMatchObject({
      id: "default",
      version: 4,
    });

    expect(mocks.prisma.leadPoolRule.upsert).toHaveBeenCalledWith({
      where: { id: "default" },
      create: { id: "default" },
      update: {},
    });
  });

  it("版本过期时拒绝覆盖并保留新版本", async () => {
    mocks.tx.leadPoolRule.findUnique.mockResolvedValue(rule({ version: 5 }));

    await expect(
      saveLeadPoolRule({
        version: 4,
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 24,
        maxActiveLeads: null,
      }),
    ).rejects.toThrow("规则已被其他人更新，请刷新后重试");
    expect(mocks.tx.leadPoolRule.updateMany).not.toHaveBeenCalled();
  });

  it("保存时递增版本并写前后值审计", async () => {
    await expect(
      saveLeadPoolRule({
        version: 4,
        enabled: false,
        warningDays: 10,
        graceDays: 5,
        firstFollowUpHours: 48,
        maxActiveLeads: 80,
      }),
    ).resolves.toEqual({ ok: true, version: 5 });

    expect(mocks.tx.leadPoolRule.updateMany).toHaveBeenCalledWith({
      where: { id: "default", version: 4 },
      data: {
        enabled: false,
        warningDays: 10,
        graceDays: 5,
        firstFollowUpHours: 48,
        maxActiveLeads: 80,
        updatedById: USER_ID,
        version: { increment: 1 },
      },
    });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "CRM_POOL_RULE_UPDATE",
        targetType: "LeadPoolRule",
        targetId: "default",
        detail: {
          before: {
            version: 4,
            enabled: true,
            warningDays: 7,
            graceDays: 3,
            firstFollowUpHours: 24,
            maxActiveLeads: null,
          },
          after: {
            version: 5,
            enabled: false,
            warningDays: 10,
            graceDays: 5,
            firstFollowUpHours: 48,
            maxActiveLeads: 80,
          },
        },
      }),
    });
  });

  it("预览按同一规则分类且不写数据库", async () => {
    mocks.prisma.salesLead.findMany.mockResolvedValue([
      lead("lead-owned", new Date("2026-12-18T09:00:00+08:00")),
      lead("lead-warning", new Date("2026-12-12T09:00:00+08:00")),
      lead("lead-pool", new Date("2026-12-09T09:00:00+08:00")),
      lead("lead-protected", new Date("2026-12-01T09:00:00+08:00"), {
        protectionUntil: new Date("2026-12-21T09:00:00+08:00"),
      }),
      lead("lead-scheduled", new Date("2026-12-01T09:00:00+08:00"), {
        nextFollowUpAt: new Date("2026-12-22T09:00:00+08:00"),
      }),
      lead("lead-intake", new Date("2026-12-01T09:00:00+08:00"), {
        intake: { status: "INTAKE", matter: null },
      }),
    ]);

    await expect(
      previewLeadPoolRule({
        version: 4,
        enabled: true,
        warningDays: 7,
        graceDays: 3,
        firstFollowUpHours: 24,
        maxActiveLeads: null,
      }),
    ).resolves.toEqual({
      OWNED: 1,
      WARNING: 1,
      POOL: 1,
      PROTECTED: 1,
      SCHEDULED: 1,
      EXCLUDED: 1,
    });

    expect(mocks.prisma.salesLead.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.leadPoolRule.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.auditLog.create).not.toHaveBeenCalled();
  });
});
