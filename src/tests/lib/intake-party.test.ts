import { describe, expect, it } from "vitest";
import { intakeClientParty, partyTypeToClientType } from "@/lib/clients/intake-party";

describe("从客户档案带入收案委托方", () => {
  const company = {
    type: "COMPANY" as const, name: "模拟公司", idType: "USCC" as const, address: "模拟地址", legalRep: "甲", phone: "100"
  };
  it("公司带入信用代码和主要联系人，个人证件栏为空", () => {
    expect(intakeClientParty(company, "CODE", { name: "乙", phone: "200" })).toMatchObject({
      partyType: "COMPANY", enterpriseSocialCode: "CODE", enterpriseName: company.name, idNumber: "",
      phone: "200", contactName: "乙", legalRep: "甲", address: "模拟地址"
    });
  });
  it("其他组织在新建、补正和转案之间保持类型", () => {
    const party = intakeClientParty({ ...company, type: "ORGANIZATION" }, "CODE");
    expect(party.partyType).toBe("OTHER_ORG");
    expect(partyTypeToClientType(party.partyType)).toBe("ORGANIZATION");
  });
  it("自然人保留护照类型，不混入企业身份字段", () => {
    const party = intakeClientParty({ ...company, type: "INDIVIDUAL", idType: "PASSPORT" }, "PA00001");
    expect(party).toMatchObject({
      partyType: "NATURAL_PERSON", idType: "PASSPORT", idNumber: "PA00001",
      enterpriseSocialCode: "", enterpriseName: "", legalRep: "", contactName: "", phone: "100"
    });
  });
});
