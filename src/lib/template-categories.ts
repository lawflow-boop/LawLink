import type { TemplateCategory } from "@prisma/client";

// 数据库还保留历史分类。选用、上传和生成文书只开放以下行政类模板。
export const templateCategories = [
  "INTAKE", "RETAINER", "ARCHIVE", "CLOSING", "BLANK"
] as const satisfies readonly TemplateCategory[];

export type ActiveTemplateCategory = (typeof templateCategories)[number];

export const templateCategoryLabel: Record<ActiveTemplateCategory, string> = {
  INTAKE: "收案文书",
  RETAINER: "委托文书",
  ARCHIVE: "卷宗文书",
  CLOSING: "结案文书",
  BLANK: "空白文档"
};
