import { missingSummaryFields } from "@/lib/matters/summary-fields";
import { matterStatusLabel } from "@/lib/enums";
import type { MatterStatus } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { shDayKey } from "@/lib/ui/sh-time";

const staff = { select: {
  name: true, teamMemberships: {
    where: { active: true, team: { active: true } },
    select: { team: { select: { name: true } } }
  }
} } satisfies Prisma.UserDefaultArgs;
const name = { select: { name: true } } as const;
export const matterSummarySelect = {
  id: true, internalCode: true, firmCaseNo: true, title: true, status: true,
  procedures: { where: { engagement: "ENGAGED", caseNumber: { not: null } }, orderBy: { order: "desc" }, select: { caseNumber: true } },
  cause: name, causeFreeText: true, owner: staff, members: { select: { user: staff } },
  primaryClient: name, clientLinks: { select: { client: name } },
  parties: { where: { role: { in: ["CLIENT_PARTY", "OPPOSING_PARTY"] } }, select: { role: true, name: true } },
  intakeDate: true, intake: { select: { receivedAt: true } }
} satisfies Prisma.MatterSelect;

type Row = Prisma.MatterGetPayload<{ select: typeof matterSummarySelect }>;
function unique(values: (string | undefined | null)[]) {
  return [...new Set(values.map(v => v?.trim() || "").filter(Boolean))];
}
export function matterSummary(m: Row) {
  const date = m.intakeDate ?? m.intake?.receivedAt;
  const people = [m.owner, ...m.members.map(v => v.user)];
  const clients = unique([m.primaryClient?.name, ...m.clientLinks.map(l => l.client.name)]);
  const parties = (role: string) => unique(m.parties.filter(p => p.role === role).map(p => p.name));
  return {
    id: m.id, internalCode: m.internalCode, firmCaseNo: m.firmCaseNo?.trim() || m.internalCode,
    title: m.title, status: m.status, caseNumbers: unique(m.procedures.map(p => p.caseNumber)),
    cause: m.cause?.name.trim() || m.causeFreeText?.trim() || null,
    lawyers: unique(people.map(p => p.name)), teams: unique(people.flatMap(p => p.teamMemberships.map(t => t.team.name))),
    clients: clients.length ? clients : parties("CLIENT_PARTY"), opponents: parties("OPPOSING_PARTY"),
    intakeDate: date ? shDayKey(date) : null
  };
}
export type MatterSummary = ReturnType<typeof matterSummary>;

// 类别与程序类型仅用于判断必填项，不进入概要响应或冲突检索。
export const matterListSelect = {
  ...matterSummarySelect, category: true,
  procedures: { ...matterSummarySelect.procedures, where: { engagement: "ENGAGED" }, select: { type: true, caseNumber: true } }
} satisfies Prisma.MatterSelect;

export function matterListSummary(row: Prisma.MatterGetPayload<{ select: typeof matterListSelect }>) {
  return { ...matterSummary(row), missingFields: missingSummaryFields(row) };
}

export function summarySearch(q: string): Prisma.MatterWhereInput {
  const contains = { contains: q, mode: "insensitive" } as const;
  const person = { OR: [{ name: contains }, { teamMemberships: { some: { active: true, team: { active: true, name: contains } } } }] };
  const statuses = (Object.keys(matterStatusLabel) as MatterStatus[]).filter(k => matterStatusLabel[k].includes(q));
  const day = /^\d{4}-\d{2}-\d{2}$/.test(q) ? new Date(q + "T00:00:00+08:00") : null;
  const range = day && !isNaN(day.getTime()) ? { gte: day, lt: new Date(day.getTime() + 86400000) } : null;
  return { OR: [
    ...(statuses.length ? [{ status: { in: statuses } }] : []),
    ...(range ? [{ intakeDate: range }, { intakeDate: null, intake: { receivedAt: range } }] : []),
    { title: contains }, { firmCaseNo: contains }, { internalCode: contains },
    { procedures: { some: { engagement: "ENGAGED", caseNumber: contains } } },
    { cause: { name: contains } }, { causeFreeText: contains },
    { owner: person }, { members: { some: { user: person } } },
    { primaryClient: { name: contains } }, { clientLinks: { some: { client: { name: contains } } } },
    { parties: { some: { role: "OPPOSING_PARTY", name: contains } } },
    { primaryClient: null, clientLinks: { none: {} }, parties: { some: { role: "CLIENT_PARTY", name: contains } } }
  ] };
}
