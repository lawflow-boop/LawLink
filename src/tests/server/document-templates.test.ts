import { describe, expect, it, vi } from "vitest";
import { BUILTIN_TEMPLATES } from "@/lib/template-builder";
import { V1_TEMPLATES } from "@/lib/template-builder-v1";
import { templateCategories } from "@/lib/template-categories";
import { getTemplate, listTemplates, listTemplatesForAdmin, renderTemplate, toggleTemplate } from "@/server/document-templates/actions";

const templates = vi.hoisted(() => ({
  findMany: vi.fn().mockResolvedValue([]),
  findUnique: vi.fn().mockResolvedValue(null),
  update: vi.fn().mockRejectedValue(new Error("没有可用模板"))
}));
vi.mock("@/lib/prisma", () => ({ prisma: { documentTemplate: templates } }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => ({ user: { id: "lawyer" } }),
  requireSystemAdmin: async () => ({ user: { id: "admin" } })
}));
vi.mock("@/lib/archive/guard", () => ({ assertMatterWritable: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCanLeadMatter: vi.fn() }));

describe("行政类文书模板", () => {
  const id = "ctemplate0000000000000001";
  const category = { in: [...templateCategories] };

  it("行政模板覆盖五类，均可生成 DOCX", async () => {
    const builtins = [...BUILTIN_TEMPLATES, ...V1_TEMPLATES];
    expect(new Set(builtins.map(t => t.category))).toEqual(
      new Set(["INTAKE", "RETAINER", "ARCHIVE", "CLOSING", "BLANK"])
    );
    expect(new Set(builtins.map(t => t.name)).size).toBe(12);
    for (const template of builtins) {
      const buffer = await template.buildBuffer();
      expect(buffer.subarray(0, 2).toString()).toBe("PK");
    }
  });

  it("普通列表、后台列表和详情都限定开放分类", async () => {
    await listTemplates();
    await listTemplatesForAdmin();
    await getTemplate(id);
    expect(templates.findMany.mock.calls.map(([q]) => q.where.category)).toEqual([category, category]);
    expect(templates.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id, category } }));
  });

  it("按 ID 生成和启停也须匹配开放分类", async () => {
    await expect(renderTemplate({ matterId: id, templateId: id, folderId: null, overrides: {} }))
      .rejects.toThrow("模板不存在或已禁用");
    expect(templates.findUnique).toHaveBeenLastCalledWith({ where: { id, category }, include: { docxBlob: true } });
    await expect(toggleTemplate({ id, enabled: true })).rejects.toThrow("没有可用模板");
    expect(templates.update).toHaveBeenCalledWith({ where: { id, category }, data: { enabled: true } });
  });
});
