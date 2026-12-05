import { describe, expect, it } from "vitest";
import { normalizeEnterpriseWebsite } from "@/lib/enterprise/website";

describe("企业网站 URL 白名单", () => {
  it.each([
    ["example.com", "https://example.com/"],
    ["example.com:8080", "https://example.com:8080/"],
    ["example.com:8443/path?q=1", "https://example.com:8443/path?q=1"],
    ["localhost:8080", "https://localhost:8080/"],
    ["127.0.0.1:3000", "https://127.0.0.1:3000/"],
    ["www.example.com/path?q=1", "https://www.example.com/path?q=1"],
    ["http://example.com", "http://example.com/"],
    ["https://example.com", "https://example.com/"],
    ["　ＨＴＴＰＳ：／／example.com　", "https://example.com/"],
  ])("安全地址 %s 归一化为 %s", (input, href) => {
    expect(normalizeEnterpriseWebsite(input)).toEqual({
      kind: "safe",
      href,
      display: input.normalize("NFKC").trim(),
    });
  });

  it.each([
    "javascript:alert(1)",
    "javascript:8080",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "mailto:test@example.test",
    "mailto:8080",
    "//evil.example",
    "https://user:pass@example.test",
    "https://",
  ])("危险或无效地址 %s 不返回可跳转 URL", (input) => {
    expect(normalizeEnterpriseWebsite(input)).toEqual({
      kind: "invalid",
      display: input.normalize("NFKC").trim(),
    });
  });

  it("空值不显示地址", () => {
    expect(normalizeEnterpriseWebsite("   ")).toEqual({ kind: "empty" });
    expect(normalizeEnterpriseWebsite(null)).toEqual({ kind: "empty" });
  });
});
