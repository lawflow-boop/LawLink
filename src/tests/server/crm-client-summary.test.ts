import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getClientCrmSummary } from "@/server/crm/client-summary";

const NOW = new Date("2026-12-04T08:00:00.000Z");

function session(role: "PRINCIPAL_LAWYER" | "CLIENT_ADVISOR") {
  return {
    session: {
      user: {
        id: "user-1",
        role,
        rolePermissions: [],
        managerAuthorized: false,
      },
    },
    scope: role === "PRINCIPAL_LAWYER" ? "ALL" : "OWN",
  } as const;
}

describe("客户详情销售机会摘要", () => {
  it("返回当前销售机会、负责人、阶段和待办跟进", async () => {
    const findFirst = vi.fn().mockResolvedValue({
      id: "lead-1",
      title: "劳动争议咨询",
      stage: "NEED_CONFIRMED",
      intentLevel: "A",
      poolStatus: "OWNED",
      nextFollowUpAt: NOW,
      lastEffectiveFollowUpAt: NOW,
      owner: { name: "销售甲" },
      followUps: [
        {
          id: "follow-1",
          title: "发送材料清单",
          type: "MATERIAL",
          dueAt: NOW,
          status: "PENDING",
        },
      ],
      activities: [
        {
          summary: "客户确认本周到所",
          outcome: "VISIT_BOOKED",
          occurredAt: NOW,
        },
      ],
    });
    const requireCrmSession = vi
      .fn()
      .mockResolvedValue(session("PRINCIPAL_LAWYER"));

    const result = await getClientCrmSummary("client-1", {
      requireCrmSession,
      db: {
        salesLead: { findFirst },
      } as unknown as Pick<PrismaClient, "salesLead">,
    });

    expect(requireCrmSession).toHaveBeenCalledWith("crm.read");
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{}, { clientId: "client-1", closedAt: null }],
        },
      }),
    );
    expect(result).toEqual({
      id: "lead-1",
      title: "劳动争议咨询",
      stage: "NEED_CONFIRMED",
      intentLevel: "A",
      poolStatus: "OWNED",
      ownerName: "销售甲",
      nextFollowUpAt: NOW,
      lastEffectiveFollowUpAt: NOW,
      followUps: [
        {
          id: "follow-1",
          title: "发送材料清单",
          type: "MATERIAL",
          dueAt: NOW,
          status: "PENDING",
        },
      ],
      latestActivity: {
        summary: "客户确认本周到所",
        outcome: "VISIT_BOOKED",
        occurredAt: NOW,
      },
    });
  });

  it("客户顾问查询时同时应用本人或公海机会的可见范围", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const requireCrmSession = vi
      .fn()
      .mockResolvedValue(session("CLIENT_ADVISOR"));

    await expect(
      getClientCrmSummary("client-1", {
        requireCrmSession,
        db: {
          salesLead: { findFirst },
        } as unknown as Pick<PrismaClient, "salesLead">,
      }),
    ).resolves.toBeNull();

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              OR: [
                { ownerId: "user-1" },
                { poolStatus: "POOL", closedAt: null },
              ],
            },
            { clientId: "client-1", closedAt: null },
          ],
        },
      }),
    );
  });
});
