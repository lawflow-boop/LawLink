// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { requireSystemAdmin, requireSystemAdminPage } from "@/lib/auth/session";
import { withDocumentExtension } from "@/lib/storage/file-validator";

const auth = vi.hoisted(() => ({ admin: false, manager: false, active: true }));
vi.mock("next-auth", () => ({ getServerSession: async () => ({ user: { id: "tester" } }) }));
vi.mock("next/navigation", () => ({ redirect: (href: string) => { throw new Error(href); } }));
vi.mock("@/lib/auth/options", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: async () => ({
      active: auth.active,
      role: "LAWYER",
      systemRole: auth.admin ? "SUPER_ADMIN" : "NONE"
    }) }
  }
}));
vi.mock("@/lib/roles/service", () => ({
  resolveRoleUser: async () => ({ enabled: true, managerAuthorized: auth.manager })
}));

beforeEach(() => {
  Object.assign(auth, { admin: false, manager: false, active: true });
});

it("行政职务人员直达专属页返回日常维护，操作仍不得执行", async () => {
  auth.manager = true;
  await expect(requireSystemAdminPage()).rejects.toThrow(/^\/admin$/);
  await expect(requireSystemAdmin()).rejects.toThrow("仅系统超级管理员可执行");
});

it("普通用户无法进入系统设置，停用账号须重新登录", async () => {
  await expect(requireSystemAdminPage()).rejects.toThrow("/settings/profile");
  auth.active = false;
  await expect(requireSystemAdminPage()).rejects.toThrow("/login");
});

it("超级管理员可进入设置页面", async () => {
  auth.admin = true;
  expect((await requireSystemAdminPage()).user.systemRole).toBe("SUPER_ADMIN");
});

it.each([
  ["结案证明", "application/pdf", "结案证明.pdf"],
  ["合同.PDF", "application/pdf", "合同.PDF"],
  ["证据.扫描", "IMAGE/JPEG", "证据.扫描.jpg"],
  ["目录", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "目录.docx"],
  ["材料", "text/plain; charset=utf-8", "材料.txt"],
  ["材料", "application/octet-stream", "材料"],
  ["历史", null, "历史"]
])("导出名 %s 使用快照类型 %s", (name, mime, expected) => {
  expect(withDocumentExtension(name, mime)).toBe(expected);
});
