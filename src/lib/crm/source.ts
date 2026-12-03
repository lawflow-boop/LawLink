import type { LeadSourceCategory } from "@prisma/client";

/** 来源名称的稳定比较键：全角转半角、折叠空白并忽略大小写。 */
export function normalizeSourceName(name: string): string {
  return name
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("zh-CN");
}

/** 首次录入来源时自动归类；已有来源仍可在管理界面人工调整。 */
export function inferSourceCategory(name: string): LeadSourceCategory {
  const value = normalizeSourceName(name);
  if (/老客户|复购|续聘/.test(value)) return "EXISTING_CLIENT";
  if (/介绍|推荐|转介|转介绍/.test(value)) return "REFERRAL";
  if (/抖音|小红书|微信|微博|视频号|快手/.test(value)) return "SOCIAL";
  if (/官网|网站|公众号|搜索|百度|知乎/.test(value)) return "ONLINE";
  if (/活动|展会|讲座|沙龙/.test(value)) return "EVENT";
  if (/合作|协会|机构|园区/.test(value)) return "PARTNER";
  return "OTHER";
}
