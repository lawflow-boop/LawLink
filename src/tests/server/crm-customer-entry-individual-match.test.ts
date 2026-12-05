// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildIndividualDuplicateCandidateIdsQuery,
  createIndividualIdentityMatcher,
  individualPhoneAliases,
  normalizeIndividualName,
  normalizeIndividualPhone,
} from "@/server/crm/customer-entry/individual-match";

describe("个人客户身份匹配", () => {
  it("统一 NFKC、不可见字符和手机号别名语义", () => {
    expect(normalizeIndividualName(" \u202E张\u200B 三\u2066 ")).toBe(
      "张三",
    );
    expect(normalizeIndividualPhone("+86 (138) 0000-0000")).toBe(
      "+8613800000000",
    );
    expect(individualPhoneAliases("+86 (138) 0000-0000")).toContain(
      "13800000000",
    );

    const match = createIndividualIdentityMatcher(
      "张三",
      individualPhoneAliases("13800000000"),
    )({
      name: " 张\u200B三 ",
      phone: "+86 138-0000-0000",
    });
    expect(match).toEqual({
      nameMatch: true,
      phoneMatch: true,
      matchStrength: "STRONG",
    });
  });

  it("宽候选 SQL 不截断且只返回 active INDIVIDUAL 候选", () => {
    const query = buildIndividualDuplicateCandidateIdsQuery({
      normalizedName: "张三",
      phoneAliases: individualPhoneAliases("13800000000"),
    });

    expect(query.text).not.toContain("LIMIT");
    expect(query.text).toContain('c."type" = \'INDIVIDUAL\'');
    expect(query.text).toContain('c."deletedAt" IS NULL');
    expect(query.text).toContain("ORDER BY");
    expect(query.text).toContain('"id" ASC');

    const lockedQuery = buildIndividualDuplicateCandidateIdsQuery(
      {
        normalizedName: "张三",
        phoneAliases: individualPhoneAliases("13800000000"),
      },
      { forShare: true },
    );
    expect(lockedQuery.text).toContain("FOR SHARE");
  });

  it("NFKC 扩张后超过姓名上限时返回 null", () => {
    expect(normalizeIndividualName("ﬃ")).toBe("ffi");
    expect(normalizeIndividualName("ﬃ".repeat(60))).toBeNull();
  });
});
