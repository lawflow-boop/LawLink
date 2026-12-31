import type { MatterCategory, ProcedureType } from "@prisma/client";
import { matterCategoryKind } from "@/lib/enums";

export function needsOpponent(category: MatterCategory, procedure?: ProcedureType | null) {
  return matterCategoryKind(category) === "litigation" || !!procedure?.includes("ENFORCEMENT");
}

export function missingSummaryFields(row: {
  category: MatterCategory;
  firmCaseNo: string | null;
  intakeDate: Date | null;
  cause: { name: string } | null;
  causeFreeText: string | null;
  primaryClient: { name: string } | null;
  clientLinks: { client: { name: string } }[];
  parties: { role: string; name: string }[];
  procedures: { type: ProcedureType; engagement?: string }[];
}) {
  const hasParty = (role: string) => row.parties.some(p => p.role === role && p.name.trim());
  const missing: string[] = [];
  if (!row.firmCaseNo?.trim()) missing.push("所案号");
  if (!row.cause?.name.trim() && !row.causeFreeText?.trim()) missing.push("案由");
  if (!row.primaryClient?.name.trim() && !row.clientLinks.some(l => l.client.name.trim()) && !hasParty("CLIENT_PARTY")) missing.push("客户");
  if (!row.intakeDate) missing.push("收案日");
  if ((needsOpponent(row.category) || row.procedures.some(p => (!p.engagement || p.engagement === "ENGAGED") && needsOpponent(row.category, p.type))) && !hasParty("OPPOSING_PARTY")) missing.push("对方当事人");
  return missing;
}
