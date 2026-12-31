// @vitest-environment node
/**
 * 冲突放行复核人指定（2026-12-24）：系统管理员按人指定 / 取消，即时生效并留痕。
 * 系统超级管理员默认具备，无需也不可被「指定」。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, session, requireSystemAdmin, approvalTransaction, approvalAudit } = vi.hoisted(() => {
  const database = {
    user: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
    systemSetting: { findUnique: vi.fn(), upsert: vi.fn() }
  };
  return {
    db: database,
    session: { user: { id: "cadmin0000000000000000001", role: "LAWYER", systemRole: "SUPER_ADMIN" } },
    requireSystemAdmin: vi.fn(),
    approvalTransaction: vi.fn(),
    approvalAudit: vi.fn()
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => session), requireSystemAdmin }));
vi.mock("@/lib/approvals/service", () => ({ approvalTransaction, approvalAudit }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { setUserConflictReviewer } from "@/server/users/actions";

const ADMIN = session.user.id;
const TARGET = "cuser00000000000000000001";
const KEY = "conflictReviewerUserIds";

beforeEach(() => {
  vi.resetAllMocks();
  requireSystemAdmin.mockResolvedValue(session);
  approvalTransaction.mockImplementation(async (work: (db: unknown) => unknown) => work(db));
  db.user.findUnique.mockResolvedValue({ active: true, systemRole: "SUPER_ADMIN" });
  db.user.findUniqueOrThrow.mockResolvedValue({ active: true, systemRole: "NONE" });
  db.systemSetting.findUnique.mockResolvedValue(null);
  db.systemSetting.upsert.mockImplementation(async ({ where, create, update }: { where: { key: string }; create?: { value: string[] }; update?: { value: string[] } }) => ({ key: where.key, value: update?.value ?? create?.value ?? [] }));
});

describe("setUserConflictReviewer", () => {
  it("指定：写入名单并审计", async () => {
    const res = await setUserConflictReviewer({ id: TARGET, designated: true });
    expect(res).toEqual({ ok: true, designated: true });
    expect(db.systemSetting.upsert).toHaveBeenCalledWith({
      where: { key: KEY },
      create: { key: KEY, value: [TARGET] },
      update: { value: [TARGET] }
    });
    expect(approvalAudit).toHaveBeenCalledWith(db, ADMIN, "USER_CONFLICT_REVIEWER_UPDATE", TARGET, { before: false, after: true });
  });

  it("指定时保留名单中的其他复核人", async () => {
    db.systemSetting.findUnique.mockResolvedValue({ key: KEY, value: ["cother0000000000000000001"] });
    await setUserConflictReviewer({ id: TARGET, designated: true });
    expect(db.systemSetting.upsert.mock.calls[0][0].update.value).toEqual(["cother0000000000000000001", TARGET]);
  });

  it("取消：只移除本人，保留其他复核人", async () => {
    db.systemSetting.findUnique.mockResolvedValue({ key: KEY, value: [TARGET, "cother0000000000000000001"] });
    const res = await setUserConflictReviewer({ id: TARGET, designated: false });
    expect(res).toEqual({ ok: true, designated: false });
    expect(db.systemSetting.upsert.mock.calls[0][0].update.value).toEqual(["cother0000000000000000001"]);
    expect(approvalAudit).toHaveBeenCalledWith(db, ADMIN, "USER_CONFLICT_REVIEWER_UPDATE", TARGET, { before: true, after: false });
  });

  it("状态未变化时不重复写入、不重复审计", async () => {
    db.systemSetting.findUnique.mockResolvedValue({ key: KEY, value: [TARGET] });
    await setUserConflictReviewer({ id: TARGET, designated: true });
    db.systemSetting.findUnique.mockResolvedValue({ key: KEY, value: [] });
    await setUserConflictReviewer({ id: TARGET, designated: false });
    expect(db.systemSetting.upsert).not.toHaveBeenCalled();
    expect(approvalAudit).not.toHaveBeenCalled();
  });

  it("名单配置损坏（非数组）按空名单处理", async () => {
    db.systemSetting.findUnique.mockResolvedValue({ key: KEY, value: "cuser00000000000000000001" });
    await setUserConflictReviewer({ id: TARGET, designated: true });
    expect(db.systemSetting.upsert.mock.calls[0][0].update.value).toEqual([TARGET]);
  });

  it("系统超级管理员默认具备，无需指定", async () => {
    db.user.findUniqueOrThrow.mockResolvedValue({ active: true, systemRole: "SUPER_ADMIN" });
    await expect(setUserConflictReviewer({ id: TARGET, designated: true })).rejects.toThrow("无需指定");
    expect(db.systemSetting.upsert).not.toHaveBeenCalled();
  });

  it("不能指定已停用的账号", async () => {
    db.user.findUniqueOrThrow.mockResolvedValue({ active: false, systemRole: "NONE" });
    await expect(setUserConflictReviewer({ id: TARGET, designated: true })).rejects.toThrow("不能指定已停用的账号");
    expect(db.systemSetting.upsert).not.toHaveBeenCalled();
  });

  it("操作者系统管理权限已失效 → 拒绝", async () => {
    db.user.findUnique.mockResolvedValue({ active: true, systemRole: "NONE" });
    await expect(setUserConflictReviewer({ id: TARGET, designated: true })).rejects.toThrow("系统管理权限已失效");
    expect(db.systemSetting.upsert).not.toHaveBeenCalled();
  });

  it("非系统管理员不能进入", async () => {
    requireSystemAdmin.mockRejectedValue(new Error("需要系统超级管理员"));
    await expect(setUserConflictReviewer({ id: TARGET, designated: true })).rejects.toThrow("需要系统超级管理员");
    expect(approvalTransaction).not.toHaveBeenCalled();
  });

  it("非法参数被拒绝", async () => {
    await expect(setUserConflictReviewer({ id: "not-a-cuid", designated: true })).rejects.toThrow();
    expect(approvalTransaction).not.toHaveBeenCalled();
  });
});
