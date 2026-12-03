import { describe, expect, it } from "vitest";
import {
  inferSourceCategory,
  normalizeSourceName,
} from "@/lib/crm/source";

describe("客户来源归一化", () => {
  it("统一全角、空白和大小写", () => {
    expect(normalizeSourceName("  老客户 转介绍 ")).toBe("老客户 转介绍");
    expect(normalizeSourceName("ＡＢＣ")).toBe("abc");
  });

  it("识别常见来源分类", () => {
    expect(inferSourceCategory("老客户转介绍")).toBe("EXISTING_CLIENT");
    expect(inferSourceCategory("朋友介绍")).toBe("REFERRAL");
    expect(inferSourceCategory("抖音咨询")).toBe("SOCIAL");
    expect(inferSourceCategory("官网留资")).toBe("ONLINE");
    expect(inferSourceCategory("行业展会")).toBe("EVENT");
    expect(inferSourceCategory("园区合作")).toBe("PARTNER");
  });

  it("未知来源归入其他", () => {
    expect(inferSourceCategory("路过来访")).toBe("OTHER");
  });
});
