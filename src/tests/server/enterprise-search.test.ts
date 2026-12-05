// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  classifyEnterpriseQuery,
  legalRepresentativeFallbackRank,
  legalRepresentativeRank,
  mergeEnterpriseSearchResults,
} from "@/server/enterprise/search";

describe("classifyEnterpriseQuery", () => {
  it("识别并规范化 18 位统一社会信用代码", () => {
    expect(
      classifyEnterpriseQuery(" 9144-0300 ma5t-000001 "),
    ).toEqual({
      kind: "USCC",
      normalized: "91440300MA5T000001",
    });
  });

  it("识别带分隔符的国内手机号", () => {
    expect(classifyEnterpriseQuery("138-0000-0000")).toEqual({
      kind: "PHONE",
      normalized: "13800000000",
    });
  });

  it("识别并规范化邮箱", () => {
    expect(classifyEnterpriseQuery(" ＡＤＭＩＮ@EXAMPLE.COM ")).toEqual({
      kind: "EMAIL",
      normalized: "admin@example.com",
    });
  });

  it("识别带字母和数字的备用企业编号", () => {
    expect(classifyEnterpriseQuery("9135-0211 m00010")).toEqual({
      kind: "IDENTIFIER",
      normalized: "91350211M00010",
    });
  });

  it("文本查询按企业名称规则归一且至少保留两个字符", () => {
    expect(classifyEnterpriseQuery(" 上海　示例 有限公司 ")).toEqual({
      kind: "TEXT",
      normalized: "上海示例有限公司",
    });
  });

  it("拒绝空查询和只有一个字符的文本查询", () => {
    expect(classifyEnterpriseQuery(" \t ")).toEqual({
      kind: "EMPTY",
      normalized: "",
    });
    expect(classifyEnterpriseQuery("甲")).toEqual({
      kind: "TOO_SHORT",
      normalized: "甲",
    });
  });
});

describe("mergeEnterpriseSearchResults", () => {
  it("按排名降序返回精确结果", () => {
    const merged = mergeEnterpriseSearchResults([
      { id: "fuzzy", rank: 70 },
      { id: "exact", rank: 100 },
    ]);

    expect(merged.map((item) => item.id)).toEqual(["exact", "fuzzy"]);
  });

  it("同一企业只保留最高分命中", () => {
    const merged = mergeEnterpriseSearchResults([
      { id: "enterprise-1", rank: 400, source: "legal" },
      { id: "enterprise-1", rank: 950, source: "identifier" },
      { id: "enterprise-2", rank: 800, source: "name" },
    ]);

    expect(merged).toEqual([
      { id: "enterprise-1", rank: 950, source: "identifier" },
      { id: "enterprise-2", rank: 800, source: "name" },
    ]);
  });

  it("相同分数保持首次出现顺序", () => {
    const merged = mergeEnterpriseSearchResults([
      { id: "first", rank: 700 },
      { id: "second", rank: 700 },
    ]);

    expect(merged.map((item) => item.id)).toEqual(["first", "second"]);
  });

  it("最多返回 30 个唯一企业", () => {
    const merged = mergeEnterpriseSearchResults(
      Array.from({ length: 35 }, (_, index) => ({
        id: `enterprise-${index}`,
        rank: 100 - index,
      })),
    );

    expect(merged).toHaveLength(30);
    expect(merged[0]?.id).toBe("enterprise-0");
    expect(merged[29]?.id).toBe("enterprise-29");
  });
});

describe("legalRepresentativeRank", () => {
  it("法人相似度低于 0.35 不计分", () => {
    expect(legalRepresentativeRank(0.34)).toBe(0);
  });

  it("法人相似度达到 0.35 时按 400 × similarity 计分", () => {
    expect(legalRepresentativeRank(0.35)).toBeCloseTo(140);
  });

  it("两字受限 fallback 对任意正 similarity 仍按 400 × similarity 计分", () => {
    expect(legalRepresentativeFallbackRank(0.2)).toBeCloseTo(80);
  });
});
