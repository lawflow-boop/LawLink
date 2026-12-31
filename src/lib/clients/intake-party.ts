import type { Client, ClientType, Contact, PartyType } from "@prisma/client";
import { PERSON_ID_TYPES } from "./person-id";

export function clientTypeToPartyType(type: ClientType): PartyType {
  if (type === "INDIVIDUAL") return "NATURAL_PERSON";
  return type === "COMPANY" ? "COMPANY" : "OTHER_ORG";
}

export function partyTypeToClientType(type: PartyType): ClientType {
  if (type === "NATURAL_PERSON") return "INDIVIDUAL";
  return ["COMPANY", "PARTNERSHIP", "INDIVIDUAL_BUSINESS"].includes(type) ? "COMPANY" : "ORGANIZATION";
}

type Profile = Pick<Client, "type" | "name" | "idType" | "address" | "legalRep" | "phone"> & {
  formerNames?: string[] | null;
};

// 身份字段分开映射，切换客户时不得把上一个主体的证件或联系方式带入送审。
export function intakeClientParty(client: Profile, number: string, primary?: Pick<Contact, "name" | "phone">) {
  const individual = client.type === "INDIVIDUAL";
  const formerNames = individual ? [] : (client.formerNames ?? []).map((s) => s.trim()).filter((s) => s && s !== client.name.trim());
  return {
    role: "CLIENT_PARTY" as const, ordinal: 1, name: client.name,
    partyType: clientTypeToPartyType(client.type),
    idType: PERSON_ID_TYPES.find((type) => individual && type === client.idType) ?? "ID_CARD",
    idNumber: individual ? number : "",
    enterpriseSocialCode: individual ? "" : number,
    enterpriseName: individual ? "" : client.name,
    formerNames,
    address: client.address ?? "",
    legalRep: individual ? "" : client.legalRep ?? "",
    phone: primary?.phone || client.phone || "",
    contactName: primary?.name ?? ""
  };
}
