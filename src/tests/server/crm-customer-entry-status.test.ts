import { describe, expect, expectTypeOf, it } from "vitest";
import { resolveCustomerRelation } from "../../server/crm/customer-entry/status";

const userId = "cmcrmuser0000000000000001";

type CustomerRelationOwnerId =
  Parameters<
    typeof resolveCustomerRelation
  >[0][number]["salesLeads"][number]["ownerId"];

function lead(
  ownerId: string | null,
  closedAt: Date | null = null,
  id = "cmcrmlead0000000000000001",
) {
  return {
    id,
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

  it("未分配负责人的开放机会归为他人机会", () => {
    expectTypeOf<CustomerRelationOwnerId>().toEqualTypeOf<string | null>();

    expect(
      resolveCustomerRelation(
        [{ id: "c1", deletedAt: null, salesLeads: [lead(null)] }],
        userId,
      ),
    ).toStrictEqual({ status: "OTHER_OPEN" });
  });

  it("停用客户即使存在开放机会也只返回裸状态", () => {
    expect(
      resolveCustomerRelation(
        [
          {
            id: "c1",
            deletedAt: new Date("2026-12-01T00:00:00Z"),
            salesLeads: [
              lead(userId, null, "cmcrmlead0000000000000001"),
              lead("other", null, "cmcrmlead0000000000000002"),
              lead(null, null, "cmcrmlead0000000000000003"),
            ],
          },
        ],
        userId,
      ),
    ).toStrictEqual({ status: "INACTIVE" });
  });

  it("多客户即使存在开放机会也只返回裸状态", () => {
    expect(
      resolveCustomerRelation(
        [
          {
            id: "c1",
            deletedAt: null,
            salesLeads: [
              lead(userId, null, "cmcrmlead0000000000000001"),
              lead(null, null, "cmcrmlead0000000000000002"),
            ],
          },
          {
            id: "c2",
            deletedAt: null,
            salesLeads: [
              lead("other", null, "cmcrmlead0000000000000003"),
            ],
          },
        ],
        userId,
      ),
    ).toStrictEqual({ status: "MULTIPLE_CLIENTS" });
  });

  it("重复机会行的开放记录覆盖已关闭记录", () => {
    const closedLead = lead(
      "other",
      new Date("2026-12-01T00:00:00Z"),
      "cmcrmlead0000000000000001",
    );
    const openLead = {
      ...closedLead,
      ownerId: userId,
      closedAt: null,
    };

    expect(
      resolveCustomerRelation(
        [
          { id: "c1", deletedAt: null, salesLeads: [closedLead] },
          { id: "c1", deletedAt: null, salesLeads: [openLead] },
        ],
        userId,
      ),
    ).toStrictEqual({
      status: "OWN_OPEN",
      clientId: "c1",
      leadId: openLead.id,
    });
  });
});
