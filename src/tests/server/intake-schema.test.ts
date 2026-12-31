import { describe, expect, it } from "vitest";
import { intakeCreateSchema, intakeSubmitSchema, intakeGaps, intakeScopeFields } from "@/server/intakes/schemas";

const baseLitigationIntake = {
  category: "CIVIL_COMMERCIAL",
  title: "甲与乙合同纠纷",
  firstProcedureType: "FIRST_INSTANCE",
  clientName: "甲",
  clientType: "INDIVIDUAL",
  clientIdNumber: "330100199001010000",
  parties: [
    {
      role: "OPPOSING_PARTY",
      ordinal: 1,
      partyType: "NATURAL_PERSON",
      name: "乙",
      idNumber: "330100199002020000",
      enterpriseSocialCode: "",
      phone: "",
      address: "",
      legalRep: "",
      contactName: "",
      enterpriseName: "",
      notes: ""
    }
  ]
};

describe("intakeCreateSchema", () => {
  it("诉讼/仲裁类收案必须填写委托方和案件当事人的诉讼地位", () => {
    const result = intakeCreateSchema.safeParse(baseLitigationIntake);

    expect(result.success).toBe(false);
    if (!result.success) {
      const issues = result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message
      }));
      expect(issues).toContainEqual({
        path: "ourStanding",
        message: "请选择委托方诉讼地位"
      });
      expect(issues).toContainEqual({
        path: "parties.0.standing",
        message: "请选择诉讼地位"
      });
    }
  });

  it("诉讼/仲裁类收案填写诉讼地位后通过", () => {
    const result = intakeCreateSchema.safeParse({
      ...baseLitigationIntake,
      ourStanding: "PLAINTIFF",
      parties: [
        {
          ...baseLitigationIntake.parties[0],
          standing: "DEFENDANT"
        }
      ]
    });

    expect(result.success).toBe(true);
  });

  it("表单内委托方占 parties[0] 时，只要选了我方诉讼地位就不再要求委托方单独填写 standing", () => {
    const result = intakeCreateSchema.safeParse({
      ...baseLitigationIntake,
      ourStanding: "PLAINTIFF",
      parties: [
        { ...baseLitigationIntake.parties[0], role: "CLIENT_PARTY", name: "甲", idNumber: "330100199001010000" },
        { ...baseLitigationIntake.parties[0], standing: "DEFENDANT" }
      ]
    });
    expect(result.success).toBe(true);
  });

  it("非诉/顾问/专项不强制诉讼地位", () => {
    const result = intakeCreateSchema.safeParse({
      ...baseLitigationIntake,
      category: "NON_LITIGATION",
      firstProcedureType: "NON_LITIGATION_PHASE"
    });

    expect(result.success).toBe(true);
  });

  it("可选金额留空时不因 HTML number 输入产生的 NaN 阻断提交", () => {
    const result = intakeCreateSchema.safeParse({
      ...baseLitigationIntake,
      ourStanding: "PLAINTIFF",
      claimAmount: Number.NaN,
      feeAmount: Number.NaN,
      parties: [
        {
          ...baseLitigationIntake.parties[0],
          standing: "DEFENDANT"
        }
      ]
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.claimAmount).toBeUndefined();
      expect(result.data.feeAmount).toBeUndefined();
    }
  });
});

describe("收案送审概要", () => {
  const data = { ...baseLitigationIntake, category: "CIVIL_COMMERCIAL" as const, firstProcedureType: "FIRST_INSTANCE" as const, ourStanding: "PLAINTIFF",
    parties: [], firmCaseNo: "所字001", causeFreeText: "合同纠纷", receivedAt: new Date() };

  it("草稿允许缺项，送审逐项提示，空白和第三人不能代替有效信息", () => {
    const draft = { ...data, firmCaseNo: " ", clientName: " ", causeFreeText: " ", receivedAt: undefined };
    expect(intakeCreateSchema.safeParse(draft).success).toBe(true);
    const result = intakeSubmitSchema.safeParse(draft);
    expect(result.error?.issues.map(i => i.path[0]).sort()).toEqual(["causeFreeText", "clientName", "firmCaseNo", "parties", "receivedAt"]);
    expect(intakeGaps({ ...data, parties: [{ role: "THIRD_PARTY", name: "甲" }] })).toHaveProperty("parties");
  });
  it.each(["NON_LITIGATION", "LEGAL_COUNSEL", "SPECIAL_PROJECT"])("%s 不要求对方", category => {
    expect(intakeSubmitSchema.safeParse({ ...data, category, firstProcedureType: "NON_LITIGATION_PHASE" }).success).toBe(true);
  });
  it.each(["CRIMINAL", "ADMINISTRATIVE", "COMMERCIAL_ARBITRATION", "LABOR_ARBITRATION", "CIVIL_COMMERCIAL"])("%s 须有对方", category => {
    expect(intakeSubmitSchema.safeParse({ ...data, category }).success).toBe(false);
  });
  it("执行程序要求对方，标准案由与有效客户可替代手填", () => {
    expect(intakeGaps({ ...data, firstProcedureType: "ENFORCEMENT", category: "SPECIAL_PROJECT",
      causeId: "id", causeFreeText: "", clientId: "id", clientName: "" })).toEqual({ parties: "请至少填写一名对方当事人" });
  });
});

describe("收案补正中的检索范围", () => {
  it("初次登记与未填写的补正使用相同的空值", () => {
    expect(intakeScopeFields({ businessType: "", serviceScope: " " })).toEqual(intakeScopeFields({}));
    expect(intakeScopeFields({ serviceScope: "" }, { businessType: null, serviceScope: null }).serviceScope).toBeNull();
  });
  it("历史空字符串不改写，新增和清空范围会真实改变检索依据", () => {
    const prior = { businessType: "", serviceScope: "原服务" };
    expect(intakeScopeFields({ serviceScope: "原服务" }, prior)).toEqual(prior);
    expect(intakeScopeFields({ serviceScope: "变更后" }, prior).serviceScope).toBe("变更后");
    expect(intakeScopeFields({ serviceScope: "" }, prior).serviceScope).toBeNull();
  });
});
