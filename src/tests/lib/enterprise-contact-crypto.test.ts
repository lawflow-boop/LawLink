// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import {
  blindEnterpriseContact,
  blindEnterpriseIdentifier,
  blindEnterpriseUscc,
  decryptEnterpriseContact,
  decryptEnterpriseIdentifier,
  decryptEnterpriseUscc,
  encryptEnterpriseContact,
  encryptEnterpriseIdentifier,
  encryptEnterpriseUscc,
  enterpriseContactLast4,
  enterpriseIdentifierLast4,
  enterpriseUsccLast4,
  MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH,
  normalizeEnterpriseEmail,
  normalizeEnterpriseIdentifierLabel,
  requireEnterpriseIdentifierLabel,
  sealEnterpriseContact,
  sealEnterpriseIdentifier,
} from "@/lib/enterprise/contact-crypto";

describe("企业联系方式加密", () => {
  beforeAll(() => {
    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString("base64");
  });

  it("电话和邮箱加密后可解密，且每次使用不同 IV", () => {
    const first = encryptEnterpriseContact("PHONE", "138 0000 0000");
    const second = encryptEnterpriseContact("PHONE", "138 0000 0000");

    expect(first).not.toBe(second);
    expect(first).not.toContain("13800000000");
    expect(decryptEnterpriseContact("PHONE", first)).toBe("13800000000");
    expect(decryptEnterpriseContact("PHONE", second)).toBe("13800000000");
  });

  it("盲索引稳定、为 64 位小写 hex，且联系类型使用不同域", () => {
    expect(blindEnterpriseContact("PHONE", "138 0000 0000")).toBe(
      blindEnterpriseContact("PHONE", "138-0000-0000"),
    );
    expect(blindEnterpriseContact("PHONE", "13800000000")).not.toBe(
      blindEnterpriseContact("EMAIL", "13800000000"),
    );
    expect(blindEnterpriseContact("PHONE", "13800000000")).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("USCC、编号类型和 OTHER 标签使用不同域", () => {
    const normalized = "91440300MA5T000001";

    expect(blindEnterpriseUscc(` ${normalized.toLowerCase()} `)).toBe(
      blindEnterpriseUscc(normalized),
    );
    expect(blindEnterpriseUscc(normalized)).not.toBe(
      blindEnterpriseIdentifier("TAXPAYER_ID", normalized),
    );
    expect(blindEnterpriseIdentifier("TAXPAYER_ID", normalized)).not.toBe(
      blindEnterpriseIdentifier("REGISTRATION_NUMBER", normalized),
    );
    expect(
      blindEnterpriseIdentifier(
        "TAXPAYER_ID",
        " 91440300-ma5t-000001 ",
      ),
    ).toBe(blindEnterpriseIdentifier("TAXPAYER_ID", normalized));
    expect(
      blindEnterpriseIdentifier("OTHER", normalized, " ＣＵＳＴＯＭ＿Ａ "),
    ).toBe(blindEnterpriseIdentifier("OTHER", normalized, "custom_a"));
    expect(
      blindEnterpriseIdentifier("OTHER", normalized, "CUSTOM_A"),
    ).not.toBe(blindEnterpriseIdentifier("OTHER", normalized, "CUSTOM_B"));
  });

  it("USCC 与编号密文可解密且不保存明文", () => {
    const uscc = encryptEnterpriseUscc("91440300ma5t000001");
    const identifier = encryptEnterpriseIdentifier(
      "TAXPAYER_ID",
      "91440300-ma5t-000001",
    );

    expect(uscc).not.toContain("91440300MA5T000001");
    expect(identifier).not.toContain("91440300MA5T000001");
    expect(decryptEnterpriseUscc(uscc)).toBe("91440300MA5T000001");
    expect(decryptEnterpriseIdentifier("TAXPAYER_ID", identifier)).toBe(
      "91440300MA5T000001",
    );
  });

  it("电话和邮箱 last4 均取规范化值的 ASCII 字母数字末四位", () => {
    expect(enterpriseContactLast4("PHONE", "+86 138-0000-0000")).toBe("0000");
    expect(
      enterpriseContactLast4("EMAIL", " ＡＤＭＩＮ@EXAMPLE.COM "),
    ).toBe("ecom");
    expect(() => enterpriseContactLast4("EMAIL", "a@b.c")).toThrow("四位");
  });

  it("邮箱按 NFKC 和小写规范化后生成稳定 last4", () => {
    const normalized = normalizeEnterpriseEmail(" ＡＤＭＩＮ@例子.公司 ");

    expect(normalized).toBe("admin@例子.公司");
    expect(enterpriseContactLast4("EMAIL", "admin@例子.公司")).toBe(
      enterpriseContactLast4("EMAIL", "ADMIN@例子.公司"),
    );
    expect(enterpriseContactLast4("EMAIL", "admin@例子.公司")).toBe("dmin");
  });

  it("USCC 与编号 last4 只取 ASCII 字母数字，不足四位拒绝", () => {
    expect(enterpriseUsccLast4("91440300MA5T000001")).toBe("0001");
    expect(enterpriseIdentifierLast4("证书-ＡＢＣＤ")).toBe("ABCD");
    expect(() => enterpriseIdentifierLast4("A-1")).toThrow("四位");
  });

  it("OTHER 标签为空时拒绝生成盲索引", () => {
    expect(normalizeEnterpriseIdentifierLabel("  Ｃｕｓｔｏｍ　Ａ  ")).toBe(
      "CUSTOM A",
    );
    expect(() =>
      blindEnterpriseIdentifier("OTHER", "91440300MA5T000001", "   "),
    ).toThrow("自定义企业编号必须填写编号名称");
  });

  it("共享校验规范化 OTHER label 并限制 40 个 Unicode 字符", () => {
    expect(
      requireEnterpriseIdentifierLabel("  Ｃｕｓｔｏｍ　Ａ  "),
    ).toBe("CUSTOM A");
    expect([
      ...requireEnterpriseIdentifierLabel(
        "😀".repeat(MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH),
      ),
    ]).toHaveLength(MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH);
    expect(() => requireEnterpriseIdentifierLabel("   ")).toThrow(
      "自定义企业编号必须填写编号名称",
    );
    expect(() =>
      requireEnterpriseIdentifierLabel(
        "😀".repeat(MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH + 1),
      ),
    ).toThrow("企业编号名称不能超过 40 个字符");
  });

  it("OTHER 写入 helper 在加密和 HMAC 前拒绝超长 label", () => {
    const identifier = "91440300MA5T000001";
    const label = "😀".repeat(
      MAX_ENTERPRISE_IDENTIFIER_LABEL_LENGTH + 1,
    );

    expect(() =>
      sealEnterpriseIdentifier("OTHER", identifier, label),
    ).toThrow("企业编号名称不能超过 40 个字符");
    expect(() =>
      blindEnterpriseIdentifier("OTHER", identifier, label),
    ).toThrow("企业编号名称不能超过 40 个字符");
  });

  it("损坏密文以通用错误拒绝，不回退为明文", () => {
    expect(() => decryptEnterpriseContact("PHONE", "not-ciphertext")).toThrow(
      "无法解密",
    );
    expect(() =>
      decryptEnterpriseUscc(
        "AAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBB",
      ),
    ).toThrow("无法解密");
  });

  it("密文版本化并绑定字段域，跨字段或跨编号类型解密失败", () => {
    const phone = encryptEnterpriseContact("PHONE", "13800000000");
    const identifier = encryptEnterpriseIdentifier(
      "TAXPAYER_ID",
      "91440300MA5T000001",
    );

    expect(phone).toMatch(/^v1\./);
    expect(() => decryptEnterpriseContact("EMAIL", phone)).toThrow("无法解密");
    expect(() => decryptEnterpriseUscc(phone)).toThrow("无法解密");
    expect(() =>
      decryptEnterpriseIdentifier("REGISTRATION_NUMBER", identifier),
    ).toThrow("无法解密");
    expect(() => decryptEnterpriseUscc("v2.invalid")).toThrow("不支持");
  });

  it("sealed 对象只返回密文、盲索引和安全 last4", () => {
    const phone = "13800000000";
    const identifier = "91440300MA5T000001";
    const sealedContact = sealEnterpriseContact("PHONE", phone);
    const sealedIdentifier = sealEnterpriseIdentifier(
      "OTHER",
      identifier,
      "CUSTOM_A",
    );

    expect(Object.keys(sealedContact).sort()).toEqual([
      "blindIndex",
      "encryptedValue",
      "last4",
    ]);
    expect(Object.keys(sealedIdentifier).sort()).toEqual([
      "blindIndex",
      "encryptedValue",
      "last4",
    ]);
    expect(JSON.stringify(sealedContact)).not.toContain(phone);
    expect(JSON.stringify(sealedIdentifier)).not.toContain(identifier);
  });
});
