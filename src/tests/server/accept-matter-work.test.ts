import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptMatterWorkTx } from "@/server/reminders/responsibility";
import { auditTx } from "@/server/audit";

vi.mock("@/server/intakes/workflow", () => ({ currentActor: vi.fn(), assertLiveAssignees: vi.fn() }));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn() }));
vi.mock("@/server/reminders/schedule", () => ({ retireScheduleReminders: vi.fn() }));

const base = { matterId: "a", kind: "Task", state: "OPEN", assigneeId: "me", revision: 2, acceptedAt: null };
const items = [{ id: "1", revision: 2 }, { id: "2", revision: 2 }];
const db = {
  matter: { count: vi.fn() },
  task: { update: vi.fn() },
  notification: { updateMany: vi.fn(), create: vi.fn() },
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(async (query: { strings?: string[] } | TemplateStringsArray) => {
    const sql = ("strings" in query ? query.strings : query as TemplateStringsArray)?.join(" ") ?? "";
    if (sql.includes("to_regclass")) return [{ ready: true }];
    if (sql.includes("FOR UPDATE")) return [{ revision: 2 }];
    return [
      { ...base, id: "1", targetId: "own" },
      { ...base, id: "2", targetId: "invited", assigneeId: "other", proposedAssigneeId: "me" },
      { ...base, id: "3", proposedAssigneeId: "other" },
      { ...base, id: "4", acceptedAt: new Date() },
      { ...base, id: "5", matterId: "b" },
      { ...base, id: "6", state: "DONE" }
    ];
  })
};

describe("全部承接本案事项", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.matter.count.mockImplementation(async ({ where }) => where.status === "ARCHIVED" ? 0 : 1);
  });
  it("只接本人未确认和指定给本人的事项，逐项留痕", async () => {
    const result = await acceptMatterWorkTx(db as never, "me", { matterId: "a", items });
    expect(result.map(r => r.targetId)).toEqual(["own", "invited"]);
    expect(db.task.update).toHaveBeenCalledTimes(2);
    expect(auditTx).toHaveBeenCalledTimes(2);
  });
  it("清单遗漏、重复、跨案或版本变化均不写入", async () => {
    for (const input of [items.slice(1), [items[0], items[0]], [items[0], { id: "5", revision: 2 }],
      [items[0], { id: "2", revision: 1 }]]) {
      await expect(acceptMatterWorkTx(db as never, "me", { matterId: "a", items: input })).rejects.toThrow("清单已变化");
    }
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it("失去经办资格或归档时拒绝读取清单", async () => {
    db.matter.count.mockResolvedValueOnce(0);
    await expect(acceptMatterWorkTx(db as never, "me", { matterId: "a", items })).rejects.toThrow("无权");
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
