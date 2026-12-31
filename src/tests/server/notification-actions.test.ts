// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getNotificationPage, markNotificationRead } from "@/server/notifications/actions";

const { notification, revalidate } = vi.hoisted(() => ({
  notification: { updateMany: vi.fn(), count: vi.fn(), findMany: vi.fn() }, revalidate: vi.fn()
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { notification, $transaction: (run: (tx: unknown) => unknown) => run({ notification }) }
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({ user: { id: "me" } }) }));
vi.mock("@/server/notifications/visibility", () => ({ visibleNotifications: (_: unknown, rows: unknown[]) => rows }));

describe("通知中心", () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it("重复打开不覆盖首次阅读时间，也不再次刷新计数", async () => {
    notification.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    notification.count.mockResolvedValue(1);
    expect((await markNotificationRead("n")).changed).toBe(true);
    expect((await markNotificationRead("n")).changed).toBe(false);
    expect(notification.updateMany).toHaveBeenLastCalledWith({
      where: { id: "n", userId: "me", read: false }, data: { read: true, readAt: expect.any(Date) }
    });
    expect(revalidate).toHaveBeenCalledTimes(1);
  });
  it("他人的消息不能标记已读", async () => {
    notification.updateMany.mockResolvedValue({ count: 0 });
    notification.count.mockResolvedValue(0);
    await expect(markNotificationRead("other")).rejects.toThrow("通知不存在");
    expect(notification.count).toHaveBeenCalledWith({ where: { userId: "me", id: "other" } });
    expect(revalidate).not.toHaveBeenCalled();
  });
  it("在本人所有记录内筛重要通知，越界页回落到该组末页", async () => {
    notification.count.mockResolvedValueOnce(180).mockResolvedValueOnce(17).mockResolvedValueOnce(26);
    notification.findMany.mockResolvedValue([]);
    const result = await getNotificationPage("important", 9);
    expect(result).toMatchObject({ all: 180, unread: 17, total: 26, page: 2, pages: 2 });
    expect(notification.findMany).toHaveBeenCalledWith({
      where: { userId: "me", priority: { in: ["URGENT", "HIGH"] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: 25, take: 25
    });
  });
});
