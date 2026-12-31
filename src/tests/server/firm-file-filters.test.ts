// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import FirmResourcesPage from "@/app/(app)/firm-resources/page";
import PolicyPage from "@/app/(app)/policy/page";
import { uploadFirmFile } from "@/server/firm-files/actions";

const db = vi.hoisted(() => ({
  findMany: vi.fn().mockResolvedValue([]),
  findUnique: vi.fn(),
  create: vi.fn().mockResolvedValue({ id: "new", name: "新版.pdf" }),
  updateMany: vi.fn()
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { firmFile: db, $transaction: (fn: (tx: { firmFile: typeof db }) => unknown) => fn({ firmFile: db }) }
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ user: { id: "reader" } }),
  requireSession: async () => ({ user: { id: "manager", managerAuthorized: true } })
}));
vi.mock("@/lib/storage", () => ({ storage: { writeFile: vi.fn().mockResolvedValue("test") } }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/archive/verification", () => ({ assertFirmFileNotUsedByArchivePolicy: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/app/(app)/firm-resources/_components/firm-files-view", () => ({ FirmFilesView: () => null }));

beforeEach(() => vi.clearAllMocks());

it("律所文书按地址中的分类和关键词查询，默认只取没有后继版本的有效记录", async () => {
  const view = await FirmResourcesPage({
    searchParams: Promise.resolve({ category: ["LETTER", "LICENSE"], q: [" 回函 ", "其他"] })
  });
  expect(view.props).toMatchObject({ currentCategory: "LETTER", currentSearch: "回函", includeSuperseded: false });
  expect(db.findMany.mock.calls[0][0].where).toEqual({
    category: "LETTER", archivedAt: null, supersededById: null,
    OR: [
      { name: { contains: "回函", mode: "insensitive" } },
      { description: { contains: "回函", mode: "insensitive" } },
      { tags: { has: "回函" } }
    ]
  });
});

it("空搜索、无效分类和非 1 的旧版参数沿用默认条件", async () => {
  await FirmResourcesPage({ searchParams: Promise.resolve({ category: "unknown", q: "  ", includeOld: "0" }) });
  expect(db.findMany.mock.calls[0][0].where).toEqual({ archivedAt: null, supersededById: null });
});

it("制度查询固定分类，包含旧版时仍排除已删除文件", async () => {
  const view = await PolicyPage({
    searchParams: Promise.resolve({ category: "CONTRACT", q: "制度", includeOld: ["1", "0"] })
  });
  expect(view.props).toMatchObject({ currentCategory: "POLICY", currentSearch: "制度", includeSuperseded: true });
  expect(db.findMany.mock.calls[0][0].where).toEqual({ category: "POLICY", archivedAt: null, OR: expect.any(Array) });
});

function upload(category: string, replace = false) {
  const data = new FormData();
  data.set("file", new File(["%PDF-1.4\n%%EOF"], "新版.pdf", { type: "application/pdf" }));
  data.set("name", "新版");
  data.set("category", category);
  if (replace) data.set("supersedesId", "old");
  return uploadFirmFile(data);
}

it.each(["CONTRACT", "LETTER", "LICENSE", "OTHER_FIRM", "POLICY"])("允许上传 %s 分类", async (category) => {
  await upload(category);
  expect(db.create.mock.calls[0][0].data.category).toBe(category);
});

it("拒绝无效分类和跨分类替代", async () => {
  await expect(upload("BAD")).rejects.toThrow("无效分类");
  db.findUnique.mockResolvedValue({ category: "LETTER" });
  await expect(upload("POLICY", true)).rejects.toThrow("同分类");
  expect(db.create).not.toHaveBeenCalled();
});

it("并发替代时，旧版已变更则不得覆盖已生效的版本关系", async () => {
  db.findUnique.mockResolvedValue({ category: "POLICY" });
  db.updateMany.mockResolvedValue({ count: 0 });
  await expect(upload("POLICY", true)).rejects.toThrow("状态已变更");
  expect(db.updateMany.mock.calls[0][0].where).toEqual({
    id: "old", category: "POLICY", archivedAt: null, supersededById: null
  });
});
