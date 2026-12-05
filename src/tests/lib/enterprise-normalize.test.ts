// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  cleanEnterpriseText,
  normalizeEnterpriseName,
  normalizeEnterprisePhone,
  parseCapital,
  parseEnterpriseDate,
  splitEnterpriseMultiValue,
} from "@/lib/enterprise/normalize";

const DANGEROUS_INVISIBLE_FORMAT_CHARACTERS = [
  ["U+00AD", "\u00AD"],
  ["U+061C", "\u061C"],
  ["U+200B", "\u200B"],
  ["U+200E", "\u200E"],
  ["U+200F", "\u200F"],
  ["U+202A", "\u202A"],
  ["U+202B", "\u202B"],
  ["U+202C", "\u202C"],
  ["U+202D", "\u202D"],
  ["U+202E", "\u202E"],
  ["U+2060", "\u2060"],
  ["U+2066", "\u2066"],
  ["U+2067", "\u2067"],
  ["U+2068", "\u2068"],
  ["U+2069", "\u2069"],
  ["U+206A", "\u206A"],
  ["U+206B", "\u206B"],
  ["U+206C", "\u206C"],
  ["U+206D", "\u206D"],
  ["U+206E", "\u206E"],
  ["U+206F", "\u206F"],
  ["U+FEFF", "\uFEFF"],
  ["TAG_LATIN_A", "\u{E0061}"],
] as const;

const PURE_INVISIBLE_VALUES = [
  ["U+200C", "\u200C"],
  ["U+200D", "\u200D"],
  ["U+206A", "\u206A"],
  ["U+206B", "\u206B"],
  ["U+206C", "\u206C"],
  ["U+206D", "\u206D"],
  ["U+206E", "\u206E"],
  ["U+206F", "\u206F"],
  ["TAG_LATIN_A", "\u{E0061}"],
  ["TAG_CANCEL", "\u{E007F}"],
  ["U+034F", "\u034F"],
] as const;

describe("cleanEnterpriseText", () => {
  it.each(["-", "--", "---", "暂无", "无", "/", "  ／  "])(
    "把占位符 %s 转为 null",
    (value) => {
      expect(cleanEnterpriseText(value)).toBeNull();
    },
  );

  it("把空值和纯空白转为 null", () => {
    expect(cleanEnterpriseText(null)).toBeNull();
    expect(cleanEnterpriseText(undefined)).toBeNull();
    expect(cleanEnterpriseText(" \t\n ")).toBeNull();
  });

  it("统一全半角并去除首尾空白，同时保留正文内部空格", () => {
    expect(cleanEnterpriseText("  ＡＢＣ　１２３  ")).toBe("ABC 123");
  });

  it.each(DANGEROUS_INVISIBLE_FORMAT_CHARACTERS)(
    "清理不可见格式字符 %s",
    (_label, character) => {
      expect(cleanEnterpriseText(` A${character}B `)).toBe("AB");
    },
  );

  it("只有零宽字符时返回 null", () => {
    expect(cleanEnterpriseText("\u200B")).toBeNull();
  });

  it.each(PURE_INVISIBLE_VALUES)(
    "纯不可见值 %s 不生成可检索文本",
    (_label, character) => {
      expect(cleanEnterpriseText(character)).toBeNull();
      expect(normalizeEnterpriseName(character)).toBeNull();
      expect(splitEnterpriseMultiValue(character)).toEqual([]);
    },
  );

  it("保留零宽非连接符和零宽连接符", () => {
    const persian = "می\u200Cخواهم";
    const emoji = "👩\u200D⚖️";
    expect(cleanEnterpriseText(persian)).toBe(persian);
    expect(cleanEnterpriseText(emoji)).toBe(emoji);
    expect(normalizeEnterpriseName(` ${emoji} `)).toBe(emoji);
  });

  it("tab 转为空格，换行类统一为换行，其他控制字符删除", () => {
    expect(cleanEnterpriseText("经营\t范围")).toBe("经营 范围");
    expect(cleanEnterpriseText("经营范围\n一般项目")).toBe(
      "经营范围\n一般项目",
    );
    expect(cleanEnterpriseText("第一项\r\n第二项\u2028第三项\u2029第四项")).toBe(
      "第一项\n第二项\n第三项\n第四项",
    );
    expect(cleanEnterpriseText("第一项\u0000第二项")).toBe("第一项第二项");
  });
});

describe("normalizeEnterpriseName", () => {
  it("统一全角字符并去除全部空白", () => {
    expect(normalizeEnterpriseName("  上海　示例 有限公司 ")).toBe(
      "上海示例有限公司",
    );
  });

  it("保留中文、字母、数字和企业名称常见合法标点", () => {
    expect(normalizeEnterpriseName("中国（上海）ＡＢＣ－１２３有限公司")).toBe(
      "中国(上海)ABC-123有限公司",
    );
  });

  it("去除零宽空白并将空名称或占位符转为 null", () => {
    expect(normalizeEnterpriseName("上海\u200B示例有限公司")).toBe(
      "上海示例有限公司",
    );
    expect(normalizeEnterpriseName("   ")).toBeNull();
    expect(normalizeEnterpriseName("暂无")).toBeNull();
  });

  it("去除名称中的双向文本覆盖字符", () => {
    expect(normalizeEnterpriseName("上海\u202E示例有限公司")).toBe(
      "上海示例有限公司",
    );
  });
});

describe("normalizeEnterprisePhone", () => {
  it("规范 +86 区号并移除空格、括号和横线", () => {
    expect(normalizeEnterprisePhone("+86 (010) 1234-5678")).toBe(
      "+861012345678",
    );
  });

  it("把 0086 国家码统一为 +86，并移除国内长途前缀 0", () => {
    expect(normalizeEnterprisePhone("００８６（０２１）１２３４－５６７８")).toBe(
      "+862112345678",
    );
  });

  it("国内手机号保留可检索数字字符串", () => {
    expect(normalizeEnterprisePhone("138 0000 0000")).toBe("13800000000");
  });

  it("安全识别 3-4-4 分组手机号", () => {
    expect(normalizeEnterprisePhone("138-0000-0000")).toBe("13800000000");
  });

  it.each(["1380-000-0000", "13800000000"])(
    "按最终号码结构识别 11 位手机号：%s",
    (value) => {
      expect(normalizeEnterprisePhone(value)).toBe("13800000000");
    },
  );

  it("手机号第二位必须是 3-9", () => {
    expect(normalizeEnterprisePhone("12000000000")).toBeNull();
  });

  it.each([
    ["0755-12345678", "075512345678"],
    ["0755 1234 5678", "075512345678"],
    ["(0755)12345678", "075512345678"],
    ["075512345678", "075512345678"],
  ])("保留合法四区号加八位固话：%s", (value, expected) => {
    expect(normalizeEnterprisePhone(value)).toBe(expected);
  });

  it.each([
    ["010-12345678-123", "01012345678"],
    ["010 12345678 123", "01012345678"],
    ["010-12345678-1", "01012345678"],
    ["01012345678-1", "01012345678"],
    ["021-1234567-8", "0211234567"],
    ["021-1234567-123", "0211234567"],
    ["010-1234567-89", "0101234567"],
    ["400-123-4567-12", "4001234567"],
    ["1234567-8", "1234567"],
  ])("安全剥离 1-6 位分机：%s", (value, expected) => {
    expect(normalizeEnterprisePhone(value)).toBe(expected);
  });

  it("无法确认主号时不对分机做猜测", () => {
    expect(normalizeEnterprisePhone("755-12345678-1234")).toBeNull();
  });

  it("保留区号加 8 位本地号的非分机三段显示", () => {
    expect(normalizeEnterprisePhone("010-1234-5678")).toBe("01012345678");
  });

  it.each([
    ["400-123-4567", "4001234567"],
    ["400-12-34567", "4001234567"],
    ["800-123-4567", "8001234567"],
  ])("按最终号码结构识别 10 位 400/800 服务号：%s", (value, expected) => {
    expect(normalizeEnterprisePhone(value)).toBe(expected);
  });

  it.each([
    "123456789012",
    "400123456712",
    "138000000000",
    "01012345678123",
  ])("拒绝无明确结构的 12 位及以上号码：%s",
    (value) => {
      expect(normalizeEnterprisePhone(value)).toBeNull();
    },
  );

  it.each(["1234567", "12345678"])(
    "接受 7/8 位本地号码：%s",
    (value) => {
      expect(normalizeEnterprisePhone(value)).toBe(value);
    },
  );

  it.each([
    ["+86 21 1234 5678", "+862112345678"],
    ["0086 21 1234 5678", "+862112345678"],
    ["+86 010-12345678-1", "+861012345678"],
    ["+86 10 12345678 1", "+861012345678"],
  ])("识别 +86 后无前导 0 的区号号码：%s", (value, expected) => {
    expect(normalizeEnterprisePhone(value)).toBe(expected);
  });

  it("在号码归一前清除不可见格式字符", () => {
    expect(normalizeEnterprisePhone("138\u200B0000\u2060 0000")).toBe(
      "13800000000",
    );
  });

  it.each([
    ["+1 (415) 555-2671", "+14155552671"],
    ["+44 20 7946 0958", "+442079460958"],
    ["+49 30 12345678", "+493012345678"],
  ])("按 E.164 保留非 +86 国际号码：%s", (value, expected) => {
    expect(normalizeEnterprisePhone(value)).toBe(expected);
  });

  it.each([
    ["+44 20 7946 0958-123", "+442079460958"],
    ["+1 415 555 2671-123", "+14155552671"],
    ["+44 (0)20 7946 0958", "+442079460958"],
    ["+44 20 7946 0958 ext. 123", "+442079460958"],
  ])("国际号码剥离分机并输出 E.164：%s", (value, expected) => {
    expect(normalizeEnterprisePhone(value)).toBe(expected);
  });

  it("无法解析的国际号码保守返回 null", () => {
    expect(normalizeEnterprisePhone("+99912345678")).toBeNull();
  });

  it("拒绝超过 E.164 上限的国际号码", () => {
    expect(normalizeEnterprisePhone("+1 234 5678 9012 3456")).toBeNull();
  });

  it("拒绝 +0 开头的伪国际号码", () => {
    expect(normalizeEnterprisePhone("+0123456789")).toBeNull();
  });

  it.each(["000000000000", "012345678901"])(
    "拒绝只凭前导 0 识别的无结构长号码：%s",
    (value) => {
      expect(normalizeEnterprisePhone(value)).toBeNull();
    },
  );

  it("对占位符、字母、过短和缺失国家码的输入返回 null", () => {
    expect(normalizeEnterprisePhone("暂无")).toBeNull();
    expect(normalizeEnterprisePhone("+86")).toBeNull();
    expect(normalizeEnterprisePhone("电话13800000000")).toBeNull();
    expect(normalizeEnterprisePhone("123")).toBeNull();
  });
});

describe("splitEnterpriseMultiValue", () => {
  it("按英文/中文逗号、分号、顿号、竖线和换行拆分", () => {
    expect(
      splitEnterpriseMultiValue("A,B，C;D；E、F|G｜H\r\nI\nJ"),
    ).toEqual(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]);
  });

  it("忽略空段和占位符，并按首次出现顺序稳定去重", () => {
    expect(
      splitEnterpriseMultiValue(" 甲,,暂无；乙、甲|---| 乙 |无|/|丙 "),
    ).toEqual(["甲", "乙", "丙"]);
  });

  it("全半角规范化后的重复值也会去重", () => {
    expect(splitEnterpriseMultiValue("ＡＢＣ，ABC，abc")).toEqual([
      "ABC",
      "abc",
    ]);
  });

  it("NFKC 后的兼容分隔符 U+FE50 可以正确拆分", () => {
    expect(splitEnterpriseMultiValue("A\uFE50B")).toEqual(["A", "B"]);
  });

  it("U+2028/U+2029 统一为换行后拆分", () => {
    expect(splitEnterpriseMultiValue("A\u2028B\u2029C")).toEqual([
      "A",
      "B",
      "C",
    ]);
  });

  it("只有不可见字符或空分隔符时返回空数组", () => {
    expect(
      splitEnterpriseMultiValue("\u200B,\u202A,\u2066,\uFEFF"),
    ).toEqual([]);
  });

  it("空值返回空数组", () => {
    expect(splitEnterpriseMultiValue(null)).toEqual([]);
    expect(splitEnterpriseMultiValue(" ,；、|\n ")).toEqual([]);
  });
});

describe("parseEnterpriseDate", () => {
  it("严格解析 YYYY-MM-DD 并返回 UTC 日期", () => {
    expect(parseEnterpriseDate("2024-02-29")?.toISOString()).toBe(
      "2024-02-29T00:00:00.000Z",
    );
    expect(parseEnterpriseDate("２０２６－１２－０２")?.toISOString()).toBe(
      "2026-12-02T00:00:00.000Z",
    );
  });

  it.each([
    "2026-13-50",
    "2023-02-29",
    "2026-2-03",
    "2026/02/03",
    "2026-02-03T00:00:00Z",
    "0000-01-01",
    "暂无",
    "",
  ])("拒绝非严格或无效日期 %s", (value) => {
    expect(parseEnterpriseDate(value)).toBeNull();
  });

  it("空值返回 null", () => {
    expect(parseEnterpriseDate(null)).toBeNull();
  });
});

describe("parseCapital", () => {
  it("解析万(元)资本并保留原始文本", () => {
    expect(parseCapital("1000万(元)")).toEqual({
      raw: "1000万(元)",
      amount: "1000",
      unit: "万",
      currency: "CNY",
    });
  });

  it("解析万(美元)资本", () => {
    expect(parseCapital("500万(美元)")).toEqual({
      raw: "500万(美元)",
      amount: "500",
      unit: "万",
      currency: "USD",
    });
  });

  it("解析普通元和无单位金额，默认币种为人民币、单位为元", () => {
    expect(parseCapital("2500000.50元")).toEqual({
      raw: "2500000.50元",
      amount: "2500000.50",
      unit: "元",
      currency: "CNY",
    });
    expect(parseCapital("2500000")).toEqual({
      raw: "2500000",
      amount: "2500000",
      unit: "元",
      currency: "CNY",
    });
  });

  it("移除千位逗号且不以浮点数破坏精度", () => {
    expect(parseCapital(" 1,234,567.8900万元 ")).toEqual({
      raw: " 1,234,567.8900万元 ",
      amount: "1234567.8900",
      unit: "万",
      currency: "CNY",
    });
  });

  it("将非人民币/美元币种标为 OTHER", () => {
    expect(parseCapital("500万(欧元)")).toEqual({
      raw: "500万(欧元)",
      amount: "500",
      unit: "万",
      currency: "OTHER",
    });
  });

  it("接受零资本", () => {
    expect(parseCapital("0元")).toEqual({
      raw: "0元",
      amount: "0",
      unit: "元",
      currency: "CNY",
    });
  });

  it.each([
    "暂无",
    "-100万元",
    "−100万元",
    "面议",
    "100亿(元)",
    "1,23万元",
    "万元",
    "",
  ])("对占位符、负数或非法资本 %s 返回 null", (value) => {
    expect(parseCapital(value)).toBeNull();
  });

  it("空值返回 null", () => {
    expect(parseCapital(null)).toBeNull();
  });
});
