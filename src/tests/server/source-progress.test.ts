// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sourceProgress } from "@/server/events/source-progress";

const { db, permission } = vi.hoisted(() => ({
  permission: vi.fn(),
  db: {
    matter: { findMany: vi.fn() },
    smsSuggestion: { findMany: vi.fn() },
    serviceEvent: { findMany: vi.fn() },
    deadline: { findMany: vi.fn() }
  }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/roles/catalog", () => ({ hasCustomPermission: permission }));
vi.mock("@/lib/permissions", () => ({
  scheduleMatterFilter: () => ({ deletedAt: null }),
  matterAssociationFilter: (ownerId: string) => ({ ownerId })
}));

const user = { id: "u", role: "LAWYER" };
const sources = [{ id: "s1", matterId: "m1", generatedDeadlineId: "d1" }];
const first = {
  id: "d1", procedure: { matterId: "m1" }, title: "缴费", confirmStatus: "PENDING",
  dueAt: new Date("2026-12-02T16:00:00Z"), completed: false, calc: null,
  responsibility: { state: "ACTIVE", assignee: { name: "经办人", active: true } }
};

describe("快递和短信中的关联期限", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permission.mockReturnValue(true);
    db.matter.findMany.mockResolvedValue([{ id: "m1" }]);
    db.serviceEvent.findMany.mockResolvedValue([]);
    db.smsSuggestion.findMany.mockResolvedValue([]);
  });

  it("没有日程权限时不查询案件和期限", async () => {
    permission.mockReturnValue(false);
    expect((await sourceProgress(user, "SMS", sources)).size).toBe(0);
    expect(permission).toHaveBeenCalledWith(user, "schedule.read");
    expect(db.matter.findMany).not.toHaveBeenCalled();
    expect(db.deadline.findMany).not.toHaveBeenCalled();
  });

  it("收发权限不扩大可见范围，案件同时满足日程与经办条件才取进度", async () => {
    db.matter.findMany.mockResolvedValue([]);
    expect((await sourceProgress(user, "EXPRESS", sources)).size).toBe(0);
    expect(db.matter.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["m1"] }, AND: [{ deletedAt: null }, { ownerId: "u" }] }
    }));
    expect(db.serviceEvent.findMany).not.toHaveBeenCalled();
  });

  it("同一来件多条已采纳期限按上海日期排列，首条去重，错案关联不显示", async () => {
    db.smsSuggestion.findMany.mockResolvedValue(["d1", "d2", "d3"].map(targetId => ({ smsId: "s1", targetId })));
    db.deadline.findMany.mockResolvedValue([
      first,
      { ...first, id: "d2", dueAt: new Date("2026-12-01T17:03:00Z"), calc: { recheck: {} } },
      { ...first, id: "d3", procedure: { matterId: "m2" } }
    ]);
    const progress = await sourceProgress(user, "SMS", sources);
    expect(db.deadline.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["d1", "d2", "d3"] }, procedure: { matterId: { in: ["m1"] } } }
    }));
    expect(progress.get("s1")?.deadlines).toEqual([
      { title: "缴费", due: "2026-12-02", status: "待复核", owner: "经办人" },
      { title: "缴费", due: "2026-12-03", status: "待确认", owner: "经办人" }
    ]);
  });
});
