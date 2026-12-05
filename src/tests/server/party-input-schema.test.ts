import { describe, it, expect } from "vitest";
import { partyInputSchema } from "@/server/matters/schemas";

const baseInputs = {
  role: "OPPOSING_PARTY" as const,
  ordinal: 1,
  name: "张三",
  phone: "",
  address: "",
  legalRep: "",
  contactName: "",
  enterpriseName: "",
  notes: ""
};

describe("partyInputSchema (v0.27)", () => {
  it("委托方自然人必须填 idNumber", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      role: "CLIENT_PARTY",
      partyType: "NATURAL_PERSON",
      idNumber: "",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      const issues = r.error.issues.map((i) => i.path.join("."));
      expect(issues).toContain("idNumber");
    }
  });

  it("诉讼对方自然人可暂不填写 idNumber", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      partyType: "NATURAL_PERSON",
      idNumber: "",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(true);
  });

  it("第三人自然人可暂不填写 idNumber", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      role: "THIRD_PARTY",
      partyType: "NATURAL_PERSON",
      idNumber: "",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(true);
  });

  it("诉讼对方填写不完整身份证号时仍拒绝", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      partyType: "NATURAL_PERSON",
      idNumber: "11111111",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.map((i) => i.path.join("."))).toContain(
        "idNumber",
      );
    }
  });

  it("自然人填了 idNumber 通过", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      partyType: "NATURAL_PERSON",
      idNumber: "310101199001011234",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(true);
  });

  it("委托方公司必须填 enterpriseSocialCode", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      role: "CLIENT_PARTY",
      name: "上海某某有限公司",
      partyType: "ORGANIZATION",
      idNumber: "",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      const issues = r.error.issues.map((i) => i.path.join("."));
      expect(issues).toContain("enterpriseSocialCode");
    }
  });

  it("诉讼对方公司可暂不填写 enterpriseSocialCode", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      name: "上海某某有限公司",
      partyType: "ORGANIZATION",
      idNumber: "",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(true);
  });

  it("公司填了 enterpriseSocialCode 即使没 idNumber 也通过", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      name: "上海某某有限公司",
      partyType: "ORGANIZATION",
      idNumber: "",
      enterpriseSocialCode: "91310000XXXXXXXXXX"
    });
    expect(r.success).toBe(true);
  });

  it("默认 partyType 为 NATURAL_PERSON（不传时）", () => {
    const r = partyInputSchema.safeParse({
      ...baseInputs,
      idNumber: "310101199001011234",
      enterpriseSocialCode: ""
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.partyType).toBe("NATURAL_PERSON");
    }
  });
});
