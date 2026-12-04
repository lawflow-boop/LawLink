import { describe, expect, it } from "vitest";
import {
  normalizeIndividualInputPhone,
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
    [
      "010 12345678 123",
      "01012345678;ext=123",
    ],
    [
      "010 12345678 (123)",
      "01012345678;ext=123",
    ],
    [
      "13800000000 (123)",
      "13800000000;ext=123",
    ],
  ])("保留扩展号：%s", (input, expected) => {
    expect(normalizeDialableContactPhone(input)).toBe(expected);
  });

  it.each([
    ["+86 138 0000 0000", "+8613800000000"],
    ["138-0000-0000", "13800000000"],
    ["138 0000 0000", "13800000000"],
    ["010 1234 5678", "01012345678"],
    ["010 12345678", "01012345678"],
    ["+1 415 555 2671", "+14155552671"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("完整分组主号码不误拆为扩展：%s", (input, expected) => {
    expect(normalizeDialableContactPhone(input)).toBe(expected);
  });

  it.each([
    "123-45",
    "138000",
    "123-45 ext 123",
    "010 12345678 ext 1234567",
    "010 12345678\u0000转123",
    "01012345678123",
    "13800000000123",
    "010 12345678\r\n123",
    "010 12345678\u2028123",
    "javascript:alert(1)",
    "tel:+8613800000000",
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
    [
      "010 12345678 123",
      "tel:01012345678;ext=123",
    ],
    [
      "13800000000 (123)",
      "tel:13800000000;ext=123",
    ],
  ])("toTelHref 只解析主号码并保留扩展：%s", (input, expected) => {
    expect(toTelHref(input)).toBe(expected);
  });
});

describe("个人输入电话严格语义", () => {
  it.each([
    "13800000000 ext123",
    "13800000000 转123",
    "13800000000 (123)",
    "13800000000-123",
    "13800000000 123",
    "13800000000\u0000",
    "javascript:alert(1)",
  ])("个人输入拒绝任何扩展、控制或 URI 注入：%s", (input) => {
    expect(normalizeIndividualInputPhone(input)).toBeNull();
  });

  it.each([
    ["13800000000", "13800000000"],
    ["138 0000 0000", "13800000000"],
    ["138-0000-0000", "13800000000"],
    ["+86 138 0000 0000", "+8613800000000"],
    ["010 12345678", "01012345678"],
    ["+1 415 555 2671", "+14155552671"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("个人输入接受无扩展主号码：%s", (input, expected) => {
    expect(normalizeIndividualInputPhone(input)).toBe(expected);
  });
});
