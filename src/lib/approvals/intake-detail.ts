import type { ConflictSeverity, PartyRole } from "@prisma/client";

export type IntakeReviewField = { label: string; value: string };
export type IntakeReviewSection = { title: string; note?: string; fields: IntakeReviewField[] };
export const conflictPartyRoleLabel: Record<PartyRole, string> = {
  CLIENT_PARTY: "委托方", OPPOSING_PARTY: "对方", THIRD_PARTY: "第三人",
  CO_LITIGANT: "共同诉讼人", AGENT: "代理人", WITNESS: "证人", OTHER: "其他"
};
export const conflictSeverityLabel: Record<ConflictSeverity, string> = {
  BLOCKING: "阻塞提示", HIGH: "高风险提示", MEDIUM: "中风险提示", LOW: "低风险提示"
};
export const conflictMatchedFieldLabel: Record<string, string> = {
  name: "姓名 / 名称", idNumber: "身份证号 / 信用代码", enterpriseSocialCode: "统一社会信用代码"
};

export const conflictMatchKinds = [
  { key: "exact", label: "名称相同" },
  { key: "similar", label: "名称相似" },
  { key: "identity", label: "证件一致" },
  { key: "other", label: "其他历史匹配" }
] as const;

export function conflictMatchKind(hit: { matchedField: string; matchedName: string; matchedValue: string; matchedRatio: number | null }) {
  if (["idNumber", "enterpriseSocialCode"].includes(hit.matchedField)) return "identity";
  if (hit.matchedField !== "name" || !hit.matchedName || !hit.matchedValue) return "other";
  return hit.matchedName === hit.matchedValue && (hit.matchedRatio === null || hit.matchedRatio === 1) ? "exact" : "similar";
}

export type ConflictReviewQuery = {
  role: string;
  name: string;
  idNumber: string;
  formerNames?: string[];
  legalRep?: string;
};

function cleanStrings(list?: readonly string[] | null, exclude?: string): string[] {
  const ex = exclude?.trim() ?? "";
  return [...new Set((list ?? []).map((x) => (typeof x === "string" ? x.trim() : "")).filter((x) => x.length > 0 && x !== ex))];
}

/**
 * 由收案资料生成冲突检索条件。
 * 客户档案证件号入库为密文：服务端调用须传 decodeClientId（decryptIdNumber），
 * 否则检索条件会带上密文，证件匹配失效且与已检索条件比对不一致。收案表单内为明文，可不传。
 */
export function buildIntakeConflictQueries(
  intake: {
    client: { name: string; type?: string | null; idNumber: string | null; formerNames?: string[] | null; legalRep?: string | null } | null;
    parties: {
      role: PartyRole;
      partyType?: string | null;
      name: string;
      idNumber: string | null;
      enterpriseSocialCode?: string | null;
      formerNames?: string[] | null;
      legalRep?: string | null;
    }[];
  },
  decodeClientId: (stored: string | null) => string = (v) => v ?? ""
) {
  const clientIsIndividual = intake.client?.type === "INDIVIDUAL";
  const clientFormer = clientIsIndividual ? [] : cleanStrings(intake.client?.formerNames, intake.client?.name);
  const rawQueries = [
    ...(intake.client && !intake.parties.some((p) => p.role === "CLIENT_PARTY")
      ? [
          {
            role: "CLIENT_PARTY" as const,
            name: intake.client.name,
            idNumber: decodeClientId(intake.client.idNumber),
            formerNames: clientFormer
          }
        ]
      : []),
    ...intake.parties.map((p) => {
      const isNatural = p.partyType === "NATURAL_PERSON";
      const mergedFormer = isNatural
        ? []
        : p.role === "CLIENT_PARTY" && intake.client && intake.client.name.trim() === p.name.trim()
          ? cleanStrings([...(p.formerNames ?? []), ...clientFormer], p.name)
          : cleanStrings(p.formerNames, p.name);
      return {
        role: p.role,
        name: p.name,
        idNumber: p.idNumber || p.enterpriseSocialCode || "",
        formerNames: mergedFormer
      };
    })
  ]
    .map((q) => {
      const name = q.name.trim();
      const idNumber = q.idNumber.trim();
      const formerNames = cleanStrings(q.formerNames, name);
      return {
        role: q.role,
        name,
        idNumber,
        ...(formerNames.length > 0 ? { formerNames } : {})
      };
    })
    .filter((q) => q.name || q.idNumber);
  const unique = new Map(
    rawQueries.map((q) => [JSON.stringify([q.role, q.name, q.idNumber, q.formerNames ?? []]), q])
  );
  // 带证件的查询也检索名称，无须为相同身份和名称再发送一次空证件查询。
  const list = [...unique.values()];
  return list.filter(
    (q) =>
      q.idNumber ||
      !list.some(
        (other) =>
          other.role === q.role &&
          other.name === q.name &&
          Boolean(other.idNumber) &&
          JSON.stringify(other.formerNames ?? []) === JSON.stringify(q.formerNames ?? [])
      )
  );
}
export function enrichOrgLegalReps<T extends { role: string; name: string; legalRep?: string }>(
  queries: T[],
  source: {
    client?: { name: string; type?: string | null; legalRep?: string | null } | null;
    parties?: { role: string; partyType?: string | null; name: string; legalRep?: string | null }[];
  }
): T[] {
  const clientRep = source.client && source.client.type !== "INDIVIDUAL" ? source.client.legalRep?.trim() || "" : "";
  return queries.map((q) => {
    if (q.legalRep) return q;
    const partyMatch = (source.parties ?? []).find(
      (p) => p.role === q.role && p.name.trim() === q.name && p.partyType !== "NATURAL_PERSON" && p.legalRep?.trim()
    );
    const rep = partyMatch?.legalRep?.trim() || (q.role === "CLIENT_PARTY" && source.client?.name.trim() === q.name ? clientRep : "");
    return rep ? { ...q, legalRep: rep } : q;
  });
}

// 历史 JSON 只提取已知字段，不将未知内容或内部关联 ID 发给浏览器。
export function readConflictPayload(payload: unknown) {
  const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const string = (value: unknown) => typeof value === "string" ? value : "";
  const rows = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
  const matchedField = (value: unknown): "name" | "idNumber" => value === "idNumber" ? "idNumber" : "name";
  const p = object(payload);
  return {
    queries: rows(p.queries).map((q) => {
      const formerNames = cleanStrings(strings(q.formerNames), string(q.name));
      const legalRep = string(q.legalRep).trim();
      return {
        role: string(q.role),
        name: string(q.name),
        idNumber: string(q.idNumber),
        ...(formerNames.length > 0 ? { formerNames } : {}),
        ...(legalRep ? { legalRep } : {})
      };
    }),
    sameNameClients: rows(p.sameNameClients).map(c => ({ name: string(c.name) })),
    idMatchedClients: rows(p.idMatchedClients).map(c => ({ name: string(c.name), idNumber: string(c.idNumber) })),
    // 所内提示（P0 成员本人 / P1 案源归属）：非法律冲突，仅供律师与审批人核对
    clientOwnershipNotes: rows(p.clientOwnershipNotes).map(n => ({ clientName: string(n.clientName), matchedField: matchedField(n.matchedField), ownerNames: strings(n.ownerNames), note: string(n.note).replace("（所内案源提示，不构成利益冲突，不阻断承接）","") })),
    firmMemberNotes: rows(p.firmMemberNotes).map(n => ({ memberName: string(n.memberName), matchedField: matchedField(n.matchedField), queryRole: string(n.queryRole), note: string(n.note) }))
  };
}
export function conflictQueryCoverage(expected: ConflictReviewQuery[], checked: ConflictReviewQuery[]) {
  const key = (q: ConflictReviewQuery) =>
    JSON.stringify([q.role, q.name.trim(), q.idNumber.trim(), cleanStrings(q.formerNames, q.name)]);
  const actual = new Set(checked.map(key));
  return expected.length > 0 && expected.every(q => actual.has(key(q)));
}
