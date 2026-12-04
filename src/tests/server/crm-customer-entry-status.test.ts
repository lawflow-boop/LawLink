import { describe, expect, it } from "vitest";
import { resolveCustomerRelation } from "@/server/crm/customer-entry/status";

const userId = "cmcrmuser0000000000000001";

function lead(ownerId: string, closedAt: Date | null = null) {
  return {
    id: "cmcrmlead0000000000000001",
    ownerId,
    closedAt,
  };
}

describe("销售客户关系状态", () => {
  it("区分本人机会、他人机会、可复用、无档案、停用和多档案", () => {
    expect(
      resolveCustomerRelation(
        [{ id: "c1", deletedAt: null, salesLeads: [lead(userId)] }],
        userId,
      ),
    ).toEqual({
      status: "OWN_OPEN",
      clientId: "c1",
      leadId: "cmcrmlead0000000000000001",
    });

    expect(
      resolveCustomerRelation(
        [{ id: "c1", deletedAt: null, salesLeads: [lead("other")] }],
        userId,
      ),
    ).toEqual({ status: "OTHER_OPEN" });

    expect(
      resolveCustomerRelation(
        [{ id: "c1", deletedAt: null, salesLeads: [] }],
        userId,
      ),
    ).toEqual({ status: "REUSE", clientId: "c1" });

    expect(resolveCustomerRelation([], userId)).toEqual({ status: "NEW" });

    expect(
      resolveCustomerRelation(
        [{ id: "c1", deletedAt: new Date(), salesLeads: [] }],
        userId,
      ),
    ).toEqual({ status: "INACTIVE" });

    expect(
      resolveCustomerRelation(
        [
          { id: "c1", deletedAt: null, salesLeads: [] },
          { id: "c2", deletedAt: null, salesLeads: [] },
        ],
        userId,
      ),
    ).toEqual({ status: "MULTIPLE_CLIENTS" });
  });

  it("按客户 ID 去重并合并重复行中的开放机会", () => {
    expect(
      resolveCustomerRelation(
        [
          { id: "c1", deletedAt: null, salesLeads: [] },
          { id: "c1", deletedAt: null, salesLeads: [lead(userId)] },
        ],
        userId,
      ),
    ).toEqual({
      status: "OWN_OPEN",
      clientId: "c1",
      leadId: "cmcrmlead0000000000000001",
    });
  });

  it("已关闭机会不阻止复用客户", () => {
    expect(
      resolveCustomerRelation(
        [
          {
            id: "c1",
            deletedAt: null,
            salesLeads: [lead("other", new Date("2026-12-01T00:00:00Z"))],
          },
        ],
        userId,
      ),
    ).toEqual({ status: "REUSE", clientId: "c1" });
  });

  it("同一客户同时存在本人和他人开放机会时返回本人机会", () => {
    const ownLead = lead(userId);
    const otherLead = {
      ...lead("other"),
      id: "cmcrmlead0000000000000002",
    };

    const relation = resolveCustomerRelation(
      [
        {
          id: "c1",
          deletedAt: null,
          salesLeads: [otherLead, ownLead],
        },
      ],
      userId,
    );

    expect(relation).toEqual({
      status: "OWN_OPEN",
      clientId: "c1",
      leadId: ownLead.id,
    });
    expect(JSON.stringify(relation)).not.toContain("other");
  });
});
