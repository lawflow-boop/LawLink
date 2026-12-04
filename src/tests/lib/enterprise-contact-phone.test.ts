import { describe, expect, it } from "vitest";
import {
  normalizeDialableContactPhone,
  toTelHref,
} from "@/lib/enterprise/contact-phone";

describe("联系人电话扩展号归一化与拨号", () => {
  it.each([
    [
      "010-12345678-123",
      "01012345678;ext=123",
    ],
    [
      "010 12345678 转123",
      "01012345678;ext=123",
    ],
    [
      "+86 (010) 1234-5678 ext 123",
      "+861012345678;ext=123",
    ],
    [
      "+86 138 0000 0000 x9",
      "+8613800000000;ext=9",
    ],
    [
      "010 12345678 分机 00123",
      "01012345678;ext=00123",
    ],
  ])("保留扩展号：%s", (input, expected) => {
    expect(normalizeDialableContactPhone(input)).toBe(expected);
  });

  it("无扩展号时使用主号码规范形式", () => {
    expect(normalizeDialableContactPhone("+86 138 0000 0000")).toBe(
      "+8613800000000",
    );
    expect(normalizeDialableContactPhone("138-0000-0000")).toBe(
      "13800000000",
    );
  });

  it.each([
    "123-45",
    "138000",
    "123-45 ext 123",
    "010 12345678 ext 1234567",
    "010 12345678\u0000转123",
    "待确认",
  ])("主号码或扩展号无效时拒绝：%s", (input) => {
    expect(normalizeDialableContactPhone(input)).toBeNull();
    expect(toTelHref(input)).toBeNull();
  });

  it.each([
    [
      "010-12345678-123",
      "tel:01012345678;ext=123",
    ],
    [
      "01012345678;ext=123",
      "tel:01012345678;ext=123",
    ],
    [
      "+86 (010) 1234-5678 ext 123",
      "tel:+861012345678;ext=123",
    ],
  ])("toTelHref 只解析主号码并保留扩展：%s", (input, expected) => {
    expect(toTelHref(input)).toBe(expected);
  });
});
