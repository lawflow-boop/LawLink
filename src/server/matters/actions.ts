"use server";
import {responsibilityReady,readWorkRows} from "@/server/reminders/responsibility";
import {intakeWorkflowReady} from "@/server/intakes/workflow";
import {matterReviewState,recordMatterReviewTx} from "@/server/conflicts/matter-review";
import { withRoleNames } from "@/lib/roles/presentation";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { checkRoleMutation, roleMutation } from "@/lib/roles/service";
import { approvalSettings } from "@/lib/approvals/service";

import { assertAssignableColleagues } from "@/lib/teams/validate-colleagues";

import { revalidatePath } from "next/cache";
import { LitigationStanding, PartyRole, PartyType, Prisma, type ClientIdType } from "@prisma/client";
import { decryptIdNumber } from "@/lib/clients/id-number-crypto";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit, auditTx } from "@/server/audit";
import { assertMatterWritable } from "@/lib/archive/guard";
import { matterSearch } from "./search";
import { matterListSelect, matterListSummary } from "./summary";
import { clientVisibilityFilter, scheduleMatterFilter, matterSummaryFilter } from "@/lib/permissions";
import {
  matterAssociationFilter,
  matterReadVisibilityFilter,
  teamMatterFilter,
  assertCanReadMatter,
  hasMatterBusinessAccess,
  assertCanAccessMatterFinance,
  assertCanAssociateMatter,
  assertCanHandleMatter,
  assertCanLeadMatter,
  assertCanOwnMatter
} from "@/lib/permissions";
import { generateInternalCode, generateFirmCaseNo } from "./code-generator";
import { seedDefaultFolders } from "@/lib/default-folders";
import { assertAgencyAllowedForProcedure, normalizeJurisdictionForAgency } from "@/lib/china-regions";
import {
  assertCauseAllowedForMatter,
  assertCauseAllowedForSelection
} from "@/server/causes/validation";
import {
  matterCreateSchema,
  matterListQuerySchema,
  matterUpdateBasicSchema,
  type MatterCreateInput,
  type MatterListQuery,
  type MatterUpdateBasicInput
} from "./schemas";
import { revalidateMatter } from "@/server/matters/route";
import { recordTimelineEvent } from "@/server/timeline/record";
import { PERSON_ID_TYPES, personIdError } from "@/lib/clients/person-id";
import { ActionError } from "@/lib/action-error";

function emptyToNull<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v === "" ? null : v;
  }
  return out as T;
}


/** 墨案 03 效果图：分段导航计数（应用案件和收案各自的搜索及日期条件） */
export async function getMatterTabCounts(input: {
  scope?: string; teamId?: string; ownerId?: string; category?: string;
  search?: string; intakeDateFrom?: Date; intakeDateTo?: Date;
} = {}) {
  const session = await requireSession("personal");
  input = matterListQuerySchema.pick({ scope: true, teamId: true, ownerId: true, category: true, search:true, intakeDateFrom:true, intakeDateTo:true }).parse(input);
  const parts: Prisma.MatterWhereInput[] = [
    matterSummaryFilter(session.user.id),
    { deletedAt: null }
  ];
  if (input.scope === "mine") parts.push(matterAssociationFilter(session.user.id));
  if (input.scope === "team" || input.teamId) parts.push(teamMatterFilter(session.user.id, input.teamId));
  if (input.ownerId) parts.push({ ownerId: input.ownerId });
  if (input.search?.trim()) {
    const { id, role, rolePermissions } = session.user;
    parts.push(await matterSearch(input.search.trim(), matterReadVisibilityFilter(id, role, rolePermissions)));
  }
  if (input.intakeDateFrom || input.intakeDateTo) {
    const range = { gte: input.intakeDateFrom, lte: input.intakeDateTo };
    parts.push({ OR: [{ intakeDate: range }, { intakeDate: null, intake: { receivedAt: range } }] });
  }
  const groups = await prisma.matter.groupBy({
    by: ["status"],
    where: { AND: parts },
    _count: { _all: true }
  });
  const c = Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Record<string, number>;
  const all = (c.IN_PROGRESS ?? 0) + (c.ON_HOLD ?? 0) + (c.CLOSED ?? 0) + (c.ARCHIVED ?? 0);

  const { listIntakes } = await import("@/server/intakes/actions");
  type IntakeQuery = Parameters<typeof listIntakes>[0];
  const scopeInput = {
    scope: input.scope as NonNullable<IntakeQuery>["scope"],
    teamId: input.teamId,
    ownerId: input.ownerId, search: input.search, receivedAtFrom: input.intakeDateFrom, receivedAtTo: input.intakeDateTo,
    category: input.category as NonNullable<IntakeQuery>["category"]
  };
  const [intakePending, intakeRevision] = hasCustomPermission(session.user, "matters.read") ? await Promise.all([
    listIntakes({ ...scopeInput, statusIn: ["INTAKE", "PENDING_CONFIRMATION"] as NonNullable<IntakeQuery>["statusIn"], page: 1, pageSize: 1 }),
    listIntakes({ ...scopeInput, statusIn: ["NEEDS_REVISION"] as NonNullable<IntakeQuery>["statusIn"], page: 1, pageSize: 1 })
  ]) : [{ total: 0 }, { total: 0 }];

  return {
    all,
    // active = statusNotIn [CLOSED, ARCHIVED]（含收案审批中的 Matter，与列表页口径一致）
    active: (c.IN_PROGRESS ?? 0) + (c.ON_HOLD ?? 0) + (c.PENDING_ACCEPTANCE ?? 0),
    archived: c.ARCHIVED ?? 0,
    intake: intakePending.total,
    revision: intakeRevision.total
  };
}

export async function listMatters(input: Partial<MatterListQuery> = {}) {
  const session = await requireSession("personal");
  const query = matterListQuerySchema.parse(input);

  const whereParts: Prisma.MatterWhereInput[] = [
    matterSummaryFilter(session.user.id),
    { deletedAt: null }
  ];
  if (query.scope === "mine") whereParts.push(matterAssociationFilter(session.user.id));
  if (query.scope === "team" || query.teamId) whereParts.push(teamMatterFilter(session.user.id, query.teamId));

  if (query.status) whereParts.push({ status: query.status });
  if (query.statusIn) whereParts.push({ status: { in: query.statusIn } });
  if (query.statusNotIn) whereParts.push({ status: { notIn: query.statusNotIn } });
  if (query.ownerId) whereParts.push({ ownerId: query.ownerId });
  if (query.clientId) whereParts.push({ primaryClientId: query.clientId });
  if (query.intakeDateFrom || query.intakeDateTo) {
    const range = { gte: query.intakeDateFrom, lte: query.intakeDateTo };
    whereParts.push({ OR: [{ intakeDate: range }, { intakeDate: null, intake: { receivedAt: range } }] });
  }
  if (query.search?.trim()) {
    const { id, role, rolePermissions } = session.user;
    whereParts.push(await matterSearch(query.search.trim(), matterReadVisibilityFilter(id, role, rolePermissions)));
  }
  const rows = await prisma.matter.findMany({ where: { AND: whereParts }, select: matterListSelect });
  const sorted = rows.map(matterListSummary).sort((a, b) => {
    if (!a.intakeDate || !b.intakeDate) return Number(!a.intakeDate) - Number(!b.intakeDate) || a.internalCode.localeCompare(b.internalCode);
    return a.intakeDate.localeCompare(b.intakeDate) * (query.sortDir === "asc" ? 1 : -1) || a.internalCode.localeCompare(b.internalCode);
  });
  const start = (query.page - 1) * query.pageSize;
  return { items: sorted.slice(start, start + query.pageSize), total: sorted.length, page: query.page, pageSize: query.pageSize };
}

// v0.32: 程序级基本信息编辑
type ProcedureEdit = {
  procedureId: string;
  jurisdiction?: string;
  handlingAgency?: string;
  caseNumber?: string;
  presidingJudge?: string;
  presidingJudgeContact?: string;
  judgeAssistant?: string;
  judgeAssistantContact?: string;
  ourStanding?: string | null;
  acceptedAt?: string | null;
  concludedAt?: string | null;
  procedureParties?: { partyId: string; standing: LitigationStanding }[];
  updatedParties?: {
    partyId: string;
    name: string;
    role: PartyRole;
    partyType: PartyType;
    idType?: string | null;
    idNumber?: string;
    enterpriseSocialCode?: string;
    formerNames?: string[];
    legalRep?: string;
    contactName?: string;
    phone?: string;
    address?: string;
  }[];
  newProcedureParties?: {
    existingPartyId?: string | null;
    name: string;
    role: PartyRole;
    partyType: PartyType;
    idType?: string | null;
    idNumber?: string;
    enterpriseSocialCode?: string;
    formerNames?: string[];
    standings: LitigationStanding[];
  }[];
};

type Editor = Awaited<ReturnType<typeof requireSession>>["user"];

export async function updateProcedureInfo(input: ProcedureEdit) {
  await saveMatterDetails({ procedure: input });
}

async function writeProcedure(tx: Prisma.TransactionClient, user: Editor, input: ProcedureEdit, matterId: string) {
  const proc = await tx.matterProcedure.findUnique({
    where: { id: input.procedureId },
    select: { matterId: true, type: true }
  });
  if (!proc || proc.matterId !== matterId) throw new ActionError("程序不属于本案");
  assertAgencyAllowedForProcedure(input.handlingAgency, proc.type);

  const partyRows = input.procedureParties
    ? normalizeProcedureParties(input.procedureParties)
    : null;
  const updatedPartyRows = normalizeUpdatedParties(input.updatedParties ?? []);
  for (const row of updatedPartyRows) {
    if (row.partyType !== "NATURAL_PERSON" || !row.idNumber) continue;
    const idError = personIdError(row.idType, row.idNumber);
    if (idError) throw new ActionError(`当事人「${row.name}」：${idError}`);
  }
  const newPartyRows = normalizeNewProcedureParties(input.newProcedureParties ?? []);
  for (const row of newPartyRows) {
    if (row.partyType !== "NATURAL_PERSON" || row.existingPartyId) continue;
    const idError = personIdError(row.idType, row.idNumber);
    if (idError) throw new ActionError(`新增当事人「${row.name}」：${idError}`);
  }
  if ((input.updatedParties?.length ?? 0) !== updatedPartyRows.length) {
    throw new ActionError("已有当事人信息不完整");
  }
  if ((input.newProcedureParties?.length ?? 0) !== newPartyRows.length) {
    throw new ActionError("新增程序当事人信息不完整");
  }

  if (partyRows || updatedPartyRows.length > 0) {
    const partyIds = [
      ...new Set([
        ...(partyRows?.map((row) => row.partyId) ?? []),
        ...updatedPartyRows.map((row) => row.partyId)
      ])
    ];
    const realPartyIds = partyIds.filter((partyId) => !partyId.startsWith("client:"));
    const clientIds = partyIds
      .filter((partyId) => partyId.startsWith("client:"))
      .map((partyId) => partyId.slice("client:".length));
    const validParties = await tx.party.findMany({
      where: { matterId: proc.matterId, id: { in: realPartyIds } },
      select: { id: true, name: true, partyType: true, formerNames: true }
    });
    const validPartyIds = new Set(validParties.map((p) => p.id));
    const matterClients =
      clientIds.length > 0
        ? await tx.matter.findUnique({
            where: { id: proc.matterId },
            select: {
              primaryClientId: true,
              clientLinks: { select: { clientId: true } }
            }
          })
        : null;
    const validClientIds = new Set([
      ...(matterClients?.primaryClientId ? [matterClients.primaryClientId] : []),
      ...(matterClients?.clientLinks.map((link) => link.clientId) ?? [])
    ]);
    if (
      updatedPartyRows.some(row => !validPartyIds.has(row.partyId)) ||
      (partyRows?.some(
        (row) =>
          !row.partyId.startsWith("client:") &&
          !validPartyIds.has(row.partyId)
      ) ?? false) ||
      clientIds.some((clientId) => !validClientIds.has(clientId))
    ) {
      throw new ActionError("存在不属于本案的当事人");
    }
  }

  const [previous] = await tx.$queryRaw<{
    presidingJudge: string | null; presidingJudgeContact: string | null;
    judgeAssistant: string | null; judgeAssistantContact: string | null;
  }[]>`SELECT "presidingJudge", "presidingJudgeContact", "judgeAssistant", "judgeAssistantContact"
     FROM "MatterProcedure" WHERE id = ${input.procedureId} AND "matterId" = ${proc.matterId} FOR UPDATE`;
  if (!previous) throw new ActionError("程序不存在");
  const contacts = {
    presidingJudge: input.presidingJudge?.trim() || null,
    presidingJudgeContact: input.presidingJudgeContact?.trim() || null,
    judgeAssistant: input.judgeAssistant?.trim() || null,
    judgeAssistantContact: input.judgeAssistantContact?.trim() || null
  };
  const labels = {
    presidingJudge: "主审人员", presidingJudgeContact: "主审人员联系方式",
    judgeAssistant: "书记员或助理", judgeAssistantContact: "书记员或助理联系方式"
  };
  const changed = (Object.keys(contacts) as (keyof typeof contacts)[])
    .filter(key => previous[key] !== contacts[key]);
  const mergedProcedureParties = [...(partyRows ?? [])];
  const existingPartyMap = new Map(
    (updatedPartyRows.length > 0 || partyRows
      ? await tx.party.findMany({
          where: { matterId: proc.matterId, id: { in: updatedPartyRows.map((r) => r.partyId) } },
          select: { id: true, name: true, partyType: true, formerNames: true }
        })
      : []
    ).map((p) => [p.id, p])
  );
  for (const row of updatedPartyRows) {
    const prevParty = existingPartyMap.get(row.partyId);
    const isOrg = row.partyType !== "NATURAL_PERSON";
    const baseFormer = row.formerNames !== undefined ? row.formerNames : (prevParty?.formerNames ?? []);
    const renamedOld =
      isOrg && prevParty?.name?.trim() && prevParty.name.trim() !== row.name.trim()
        ? [prevParty.name.trim()]
        : [];
    const nextFormer = isOrg
      ? [...new Set([...renamedOld, ...baseFormer].map((s) => s.trim()).filter((s) => s.length > 0 && s !== row.name.trim()))]
      : [];
    await tx.party.update({
      where: { id: row.partyId, matterId },
      data: {
        role: row.role,
        name: row.name,
        partyType: row.partyType,
        idType: row.partyType === "NATURAL_PERSON" ? row.idType : null,
        idNumber: row.partyType === "NATURAL_PERSON" ? row.idNumber || null : null,
        enterpriseSocialCode:
          row.partyType === "NATURAL_PERSON" ? null : row.enterpriseSocialCode || null,
        enterpriseName: row.partyType === "NATURAL_PERSON" ? null : row.name,
        formerNames: nextFormer,
        legalRep: row.partyType === "NATURAL_PERSON" ? null : row.legalRep || null,
        contactName: row.contactName || null,
        phone: row.phone || null,
        address: row.address || null
      }
    });
  }
  for (const row of mergedProcedureParties) {
    if (row.partyId.startsWith("client:")) {
      row.partyId = await ensureClientParty(tx, proc.matterId, row.partyId.slice("client:".length), row.standing);
    }
  }
  if (newPartyRows.length > 0) {
    const nextOrdinalByRole = new Map<PartyRole, number>();
    for (const role of [...new Set(newPartyRows.map((row) => row.role))]) {
      const max = await tx.party.aggregate({
        where: { matterId: proc.matterId, role },
        _max: { ordinal: true }
      });
      nextOrdinalByRole.set(role, (max._max.ordinal ?? 0) + 1);
    }

    for (const row of newPartyRows) {
      let partyId = row.existingPartyId ?? null;
      if (partyId) {
        const existingParty = await tx.party.findFirst({
          where: { id: partyId, matterId: proc.matterId },
          select: { id: true, name: true, partyType: true, formerNames: true }
        });
        if (!existingParty) throw new ActionError("存在不属于本案的当事人");
        const isOrg = row.partyType !== "NATURAL_PERSON";
        const baseFormer = row.formerNames !== undefined ? row.formerNames : (existingParty.formerNames ?? []);
        const renamedOld =
          isOrg && existingParty.name.trim() && existingParty.name.trim() !== row.name.trim()
            ? [existingParty.name.trim()]
            : [];
        const nextFormer = isOrg
          ? [...new Set([...renamedOld, ...baseFormer].map((s) => s.trim()).filter((s) => s.length > 0 && s !== row.name.trim()))]
          : [];
        await tx.party.update({
          where: { id: existingParty.id },
          data: {
            role: row.role,
            name: row.name,
            partyType: row.partyType,
            standing: row.standings[0] ?? null,
            idType: row.partyType === "NATURAL_PERSON" ? row.idType : null,
            idNumber: row.partyType === "NATURAL_PERSON" ? row.idNumber : null,
            enterpriseSocialCode:
              row.partyType === "NATURAL_PERSON" ? null : row.enterpriseSocialCode,
            enterpriseName: row.partyType === "NATURAL_PERSON" ? null : row.name,
            formerNames: nextFormer
          }
        });
      } else {
        const ordinal = nextOrdinalByRole.get(row.role) ?? 1;
        nextOrdinalByRole.set(row.role, ordinal + 1);
        const nextFormer =
          row.partyType === "NATURAL_PERSON"
            ? []
            : [...new Set((row.formerNames ?? []).map((s) => s.trim()).filter((s) => s.length > 0 && s !== row.name.trim()))];
        const createdParty = await tx.party.create({
          data: {
            matterId: proc.matterId,
            role: row.role,
            ordinal,
            idType: row.partyType === "NATURAL_PERSON" ? row.idType : null,
            name: row.name,
            partyType: row.partyType,
            standing: row.standings[0] ?? null,
            idNumber: row.partyType === "NATURAL_PERSON" ? row.idNumber : null,
            enterpriseSocialCode:
              row.partyType === "NATURAL_PERSON" ? null : row.enterpriseSocialCode,
            enterpriseName: row.partyType === "NATURAL_PERSON" ? null : row.name,
            formerNames: nextFormer
          },
          select: { id: true }
        });
        partyId = createdParty.id;
      }

      for (const standing of row.standings) {
        mergedProcedureParties.push({ partyId, standing });
      }
    }
  }

  await tx.matterProcedure.update({
    where: { id: input.procedureId },
    data: {
      jurisdiction: normalizeJurisdictionForAgency(input.handlingAgency, input.jurisdiction),
      handlingAgency: input.handlingAgency?.trim() || null,
      caseNumber: input.caseNumber?.trim() || null,
      ...contacts,
      ourStanding: input.ourStanding ? (input.ourStanding as LitigationStanding) : null,
      acceptedAt: input.acceptedAt ? new Date(input.acceptedAt) : null,
      concludedAt: input.concludedAt ? new Date(input.concludedAt) : null,
      // 填写裁决/结案时间即视为程序终结（2026-09-21 全流程验收发现：此前无任何 UI
      // 入口能把 ENGAGED 程序置为 CONCLUDED，结案门禁因此永远拦截）。清空时间不回退
      // 状态——重新启用程序走 updateProcedure 的 status 通道。
      ...(input.concludedAt ? { status: "CONCLUDED" as const } : {})
    }
  });

  if (partyRows || newPartyRows.length > 0) {
    await tx.procedureParty.deleteMany({ where: { procedureId: input.procedureId } });
    if (mergedProcedureParties.length > 0) {
      await tx.procedureParty.createMany({
        data: mergedProcedureParties.map((row, idx) => ({
          procedureId: input.procedureId,
          partyId: row.partyId,
          standing: row.standing,
          ordinal: idx + 1
        })),
        skipDuplicates: true
      });
    }
  }
  if (changed.length) {
    await recordTimelineEvent(tx, {
      matterId: proc.matterId, eventType: "PROCEDURE_UPDATED",
      title: "程序联系人变更", refType: "MatterProcedure", refId: input.procedureId,
      content: changed.map(key => `${labels[key]}：${previous[key] || "未登记"} → ${contacts[key] || "未登记"}`).join("；")
    });
  }
  await auditTx(tx, {
    userId: user.id, action: "PROCEDURE_INFO_UPDATE",
    targetType: "MatterProcedure", targetId: input.procedureId,
    detail: { matterId: proc.matterId, changed }
  });
}

type NewProcedurePartyInput = {
  existingPartyId?: string | null;
  name: string;
  role: PartyRole;
  partyType: PartyType;
  idType?: string | null;
  idNumber?: string;
  enterpriseSocialCode?: string;
  formerNames?: string[];
  standings: LitigationStanding[];
};

type UpdatedPartyInput = {
  partyId: string;
  name: string;
  role: PartyRole;
  partyType: PartyType;
  idType?: string | null;
  idNumber?: string;
  enterpriseSocialCode?: string;
  formerNames?: string[];
  legalRep?: string;
  contactName?: string;
  phone?: string;
  address?: string;
};

function clientTypeToPartyType(type: "INDIVIDUAL" | "COMPANY" | "ORGANIZATION"): PartyType {
  if (type === "INDIVIDUAL") return "NATURAL_PERSON";
  if (type === "COMPANY") return "COMPANY";
  return "OTHER_ORG";
}

async function ensureClientParty(
  tx: Prisma.TransactionClient,
  matterId: string,
  clientId: string,
  standing: LitigationStanding
) {
  const client = await tx.client.findUnique({
    where: { id: clientId },
    select: { id: true, name: true, formerNames: true, type: true, idType: true, idNumber: true }
  });
  if (!client) throw new ActionError("客户不存在");
  // 客户证件号入库为密文，当事人表存明文：补入时必须先解密
  const clientIdPlain = decryptIdNumber(client.idNumber) || null;

  const existing = await tx.party.findFirst({
    where: {
      matterId,
      role: "CLIENT_PARTY",
      name: client.name
    },
    select: { id: true }
  });
  if (existing) return existing.id;

  const max = await tx.party.aggregate({
    where: { matterId, role: "CLIENT_PARTY" },
    _max: { ordinal: true }
  });
  const partyType = clientTypeToPartyType(client.type);
  const created = await tx.party.create({
    data: {
      matterId,
      role: "CLIENT_PARTY",
      ordinal: (max._max.ordinal ?? 0) + 1,
      name: client.name,
      partyType,
      standing,
      idType: partyType === "NATURAL_PERSON" ? (client.idType && client.idType !== "USCC" ? client.idType : "ID_CARD") : null,
      idNumber: partyType === "NATURAL_PERSON" ? clientIdPlain : null,
      enterpriseSocialCode: partyType === "NATURAL_PERSON" ? null : clientIdPlain,
      enterpriseName: partyType === "NATURAL_PERSON" ? null : client.name,
      formerNames: partyType === "NATURAL_PERSON" ? [] : (client.formerNames ?? []),
      notes: "由案件关联客户自动补入"
    },
    select: { id: true }
  });
  return created.id;
}

function normalizeProcedureParties(
  rows: { partyId: string; standing: LitigationStanding }[]
) {
  const standingValues = new Set(Object.values(LitigationStanding));
  const seen = new Set<string>();
  return rows
    .filter((row) => row.partyId && standingValues.has(row.standing))
    .map((row) => ({ ...row, standing: normalizeLitigationStanding(row.standing) }))
    .filter((row) => {
      const key = `${row.partyId}:${row.standing}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function normalizeLitigationStanding(standing: LitigationStanding): LitigationStanding {
  if (standing === "JOINT_PLAINTIFF") return "PLAINTIFF";
  if (standing === "JOINT_DEFENDANT") return "DEFENDANT";
  return standing;
}

function normalizeUpdatedParties(rows: UpdatedPartyInput[]) {
  const roleValues = new Set(Object.values(PartyRole));
  const partyTypeValues = new Set(Object.values(PartyType));
  return rows
    .map((row) => ({
      partyId: row.partyId,
      name: row.name.trim(),
      role: row.role,
      partyType: row.partyType,
      idType: (PERSON_ID_TYPES as readonly string[]).includes(row.idType ?? "") ? (row.idType as ClientIdType) : "ID_CARD",
      idNumber: row.idNumber?.trim().toUpperCase() ?? "",
      enterpriseSocialCode: row.enterpriseSocialCode?.trim() ?? "",
      formerNames: row.formerNames,
      legalRep: row.legalRep?.trim() ?? "",
      contactName: row.contactName?.trim() ?? "",
      phone: row.phone?.trim() ?? "",
      address: row.address?.trim() ?? ""
    }))
    .filter(
      (row) =>
        row.partyId &&
        row.name &&
        roleValues.has(row.role) &&
        partyTypeValues.has(row.partyType)
    );
}

function normalizeNewProcedureParties(rows: NewProcedurePartyInput[]) {
  const standingValues = new Set(Object.values(LitigationStanding));
  const roleValues = new Set(Object.values(PartyRole));
  const partyTypeValues = new Set(Object.values(PartyType));
  return rows
    .map((row) => ({
      existingPartyId: row.existingPartyId || null,
      name: row.name.trim(),
      role: row.role,
      partyType: row.partyType,
      idType: ((PERSON_ID_TYPES as readonly string[]).includes(row.idType ?? "") ? row.idType : "ID_CARD") as ClientIdType,
      idNumber: row.idNumber?.trim().toUpperCase() ?? "",
      enterpriseSocialCode: row.enterpriseSocialCode?.trim().toUpperCase() ?? "",
      formerNames: row.formerNames,
      standings: [
        ...new Set(
          row.standings
            .filter((standing) => standingValues.has(standing))
            .map((standing) => normalizeLitigationStanding(standing))
        )
      ]
    }))
    .filter(
      (row) =>
        row.name &&
        roleValues.has(row.role) &&
        partyTypeValues.has(row.partyType) &&
        row.standings.length > 0 &&
        (row.partyType === "NATURAL_PERSON"
          ? row.idNumber
          : row.enterpriseSocialCode)
    );
}

// v0.32: 关联案件 —— 搜索 / 关联 / 解除
export async function searchMattersForLink(matterId: string, q: string) {
  const session = await requireSession("matters.read");
  await assertCanAssociateMatter(session.user.id, matterId);
  const query = q.trim();
  // 已关联的（两个方向）排除
  const links = await prisma.matterLink.findMany({
    where: { OR: [{ matterId }, { relatedMatterId: matterId }] },
    select: { matterId: true, relatedMatterId: true }
  });
  const excludeIds = new Set<string>([matterId]);
  links.forEach((l) => {
    excludeIds.add(l.matterId);
    excludeIds.add(l.relatedMatterId);
  });
  const items = await prisma.matter.findMany({
    where: {
      deletedAt: null,
      id: { notIn: Array.from(excludeIds) },
      AND: [matterAssociationFilter(session.user.id)],
      ...(query
        ? {
            OR: [
              { title: { contains: query, mode: "insensitive" } },
              { firmCaseNo: { contains: query, mode: "insensitive" } }
            ]
          }
        : {})
    },
    select: { id: true, internalCode: true, firmCaseNo: true, title: true },
    orderBy: { createdAt: "desc" },
    take: 8
  });
  return items;
}

export async function addMatterLink(
  matterId: string,
  relatedMatterId: string,
  relation?: "RELATED_CASE" | "REMAND" | "DERIVED_ENFORCEMENT" | "RELATED_CONTRACT" | "REFERENCE_ONLY"
) {
  const session = await requireSession("matters.write");
  await assertCanAssociateMatter(session.user.id, matterId);
  await assertCanAssociateMatter(session.user.id, relatedMatterId);
  if (matterId === relatedMatterId) throw new ActionError("不能关联到自身");
  // v1.x P1-7: 关联关系类型（缺省兼容旧行为=一般关联）+ 建链人
  const nextRelation = relation ?? "RELATED_CASE";
  await roleMutation(session.user, "matters.write", async roleDb => roleDb.matterLink.upsert({
    where: { matterId_relatedMatterId: { matterId, relatedMatterId } },
    create: { matterId, relatedMatterId, relation: nextRelation, notedById: session.user.id },
    update: { relation: nextRelation, notedById: session.user.id }
  }));
  await audit({
    userId: session.user.id,
    action: "MATTER_LINK_ADD",
    targetType: "Matter",
    targetId: matterId,
    detail: { relatedMatterId, relation: nextRelation }
  });
  await revalidateMatter(matterId);
}

export async function removeMatterLink(matterId: string, relatedMatterId: string) {
  const session = await requireSession("matters.write");
  await assertCanAssociateMatter(session.user.id, matterId);
  await assertCanAssociateMatter(session.user.id, relatedMatterId);
  // 两个方向都删（无论当初谁关联谁）
  await roleMutation(session.user, "matters.write", async roleDb => roleDb.matterLink.deleteMany({
    where: {
      OR: [
        { matterId, relatedMatterId },
        { matterId: relatedMatterId, relatedMatterId: matterId }
      ]
    }
  }));
  await audit({
    userId: session.user.id,
    action: "MATTER_LINK_REMOVE",
    targetType: "Matter",
    targetId: matterId,
    detail: { relatedMatterId }
  });
  await revalidateMatter(matterId);
}

export async function getMatterById(id: string) {
  const session = await requireSession("personal");
  await assertCanReadMatter(session.user.id, session.user.role, id, session.user.rolePermissions);
  const scheduleAllowed = session.user.role !== "CUSTOM" || (hasCustomPermission(session.user, "schedule.read") &&
    await prisma.matter.count({ where: { id, ...scheduleMatterFilter(session.user) } }) > 0);
  const scheduleDenied = !scheduleAllowed ? { where: { id: { in: [] as string[] } } } : {};
  const businessAccess = await hasMatterBusinessAccess(session.user.id, session.user.role, id, session.user.rolePermissions);
  const matter = await prisma.matter.findFirst({
    where: { id, ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) },
    include: {
      primaryClient: { include: { contacts: { where: { isPrimary: true }, take: 1 } } },
      clientLinks: { include: { client: { select: { id: true, name: true, type: true, idType: true, idNumber: true, formerNames: true } } } },
      owner: { select: { id: true, name: true, role: true } },
      registeredBy: { select: { name: true } },
      members: {
        include: { user: { select: { id: true, name: true, role: true } } }
      },
      cause: true,
      parties: { orderBy: [{ role: "asc" }, { ordinal: "asc" }] },
      relatedEntities: { orderBy: { createdAt: "asc" } },
      // 收案登记内容随案件展示（案件详情页要能备查收案时填过的全部信息）
      intake: {
        select: {
          counterclaim: true,
          claimDescription: true,
          description: true,
          contactName: true,
          contactPhone: true,
          receivedAt: true,
          feeType: true,
          feeAmount: true,
          feeSchedule: true,
          feeNote: true,
          contingencyTerms: true,
          createdBy: { select: { name: true } }
        }
      },
      linksFrom: {
        where: { relatedMatter: { deletedAt: null, ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) } },
        include: { relatedMatter: { select: { id: true, internalCode: true, firmCaseNo: true, title: true } } }
      },
      linksTo: {
        where: { matter: { deletedAt: null, ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) } },
        include: { matter: { select: { id: true, internalCode: true, firmCaseNo: true, title: true } } }
      },
      procedures: {
        orderBy: { order: "asc" },
        include: {
          deadlines: { ...scheduleDenied, orderBy: [{ completed: "asc" }, { dueAt: "asc" }] },
          hearings: { where: { OR: [{ responsibility: null }, { responsibility: { state: "OPEN" } }] }, ...scheduleDenied, include: { responsibility: { select: { id: true, state: true } } }, orderBy: { startsAt: "asc" } },
          procedureParties: {
            orderBy: [{ standing: "asc" }, { ordinal: "asc" }],
            include: { party: true }
          }
        }
      },
      tasks: { ...scheduleDenied, include: { responsibility: { select: { state: true } } }, orderBy: [{ completed: "asc" }, { dueAt: "asc" }, { createdAt: "asc" }] },
      timelineEvents: {
        ...(!businessAccess || session.user.role === "CUSTOM" ? { where: { eventType: { in: ["MATTER_CREATED", "PROCEDURE_ADDED", ...(scheduleAllowed ? ["DEADLINE_ADDED", "HEARING_SCHEDULED", "SERVICE_EVENT_REGISTERED", "SERVICE_EVENT_CORRECTED", "SERVICE_EVENT_VOIDED"] : []), "TEAM_CHANGED", "MATTER_CLOSED", "MATTER_REOPENED", "MATTER_ON_HOLD", "MATTER_ARCHIVED"] } } } : {}),
        orderBy: { occurredAt: "desc" }, take: 50
      }
    }
  });

  if (matter) {
    await audit({
      userId: session.user.id,
      action: "MATTER_VIEW",
      targetType: "Matter",
      targetId: id
    });
  }
  if (!matter) return null;
  // 收费字段属财务口径：无财务查看权的人（含案件成员）不下发金额与收费约定，
  // 避免随案件详情整包泄露（前端隐藏不等于没传）。
  const canFinance = businessAccess && hasCustomPermission(session.user, "finance.read")
    && await assertCanAccessMatterFinance(session.user.id, session.user.role, id, session.user.rolePermissions).then(() => true).catch(() => false);
  const safeMatter = canFinance || !matter.intake
    ? matter
    : { ...matter, intake: { ...matter.intake, feeType: null, feeAmount: null, feeSchedule: null, feeNote: null, contingencyTerms: null } };
  const people = await withRoleNames([matter.owner, ...matter.members.map(member => member.user)]);
  const byId = new Map(people.map(user => [user.id, user]));
  // 仅关联客户、没有当事人行的旧案，也须按客户档案权限提供证件，不能把密文显示为信用代码。
  const { user } = session;
  const clientIds = [...matter.clientLinks.map(link => link.client.id), ...(matter.primaryClient ? [matter.primaryClient.id] : [])];
  const visibleClients = businessAccess && clientIds.length && hasCustomPermission(user, "clients.read")
    ? await prisma.client.findMany({
        where: { id: { in: clientIds }, deletedAt: null, AND: [clientVisibilityFilter(user.id, user.role, user.rolePermissions, user.managerAuthorized)] },
        select: { id: true }
      })
    : [];
  const visibleIds = new Set(visibleClients.map(c => c.id));
  const identity = <T extends { id: string; idNumber: string | null }>(client: T) => ({
    ...client, idNumber: visibleIds.has(client.id) ? decryptIdNumber(client.idNumber) || null : null
  });
  return { ...safeMatter,
    primaryClient: matter.primaryClient && { ...identity(matter.primaryClient), idNumberBlind: null },
    clientLinks: matter.clientLinks.map(link => ({ ...link, client: identity(link.client) })),
    owner: byId.get(matter.owner.id)!, members: matter.members.map(member => ({ ...member, user: byId.get(member.user.id)! })) };
}

export async function createMatter(input: MatterCreateInput) {
  const session = await requireSession("intakes.create");
  const data = matterCreateSchema.parse(input);
  if ((await approvalSettings()).enabled) throw new ActionError("按事项审批已启用，请先收案登记并完成审批后转为正式案件");
  assertAgencyAllowedForProcedure(data.firstProcedure.handlingAgency, data.firstProcedure.type);
  await assertCauseAllowedForSelection({
    causeId: data.causeId,
    category: data.category,
    procedureType: data.firstProcedure.type
  });

  const internalCode = await generateInternalCode(data.category);
  const firmCaseNo = await generateFirmCaseNo(data.category);
  const [primaryClientId, ...otherClientIds] = data.clientIds;

  const created = await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "intakes.create");
    const matter = await tx.matter.create({
      data: {
        internalCode,
        firmCaseNo,
        title: data.title,
        category: data.category,
        ownerId: session.user.id,
        registeredById: session.user.id,

        ...emptyToNull({
          causeId: data.causeId,
          causeFreeText: data.causeFreeText
        }),

        claimAmount: data.claimAmount ?? undefined,
        ourStanding: data.ourStanding,
        counterclaimAsPlaintiff: data.counterclaimAsPlaintiff,
        counterclaimAsDefendant: data.counterclaimAsDefendant,
        intakeDate: data.intakeDate ?? new Date(),

        primaryClientId,

        // 主办律师默认是创建者
        members: {
          create: { userId: session.user.id, role: "LEAD" }
        },

        // 多客户关联表
        clientLinks: {
          create: data.clientIds.map((cid, idx) => ({
            clientId: cid,
            isPrimary: idx === 0,
            label: idx === 0 ? "主要委托方" : `委托方 ${idx + 1}`
          }))
        },

        // 当事人
        parties: {
          create: data.parties.map((p) =>
            emptyToNull({
              role: p.role,
              ordinal: p.ordinal,
              name: p.name,
              partyType: p.partyType,
              idType: p.partyType === "NATURAL_PERSON" ? (p.idType || "ID_CARD") : null,
              idNumber: p.idNumber,
              phone: p.phone,
              address: p.address,
              legalRep: p.legalRep,
              contactName: p.contactName,
              enterpriseSocialCode: p.enterpriseSocialCode,
              enterpriseName: p.enterpriseName,
              formerNames: p.partyType === "NATURAL_PERSON" ? [] : [...new Set((p.formerNames ?? []).map((s) => s.trim()).filter((s) => s.length > 0 && s !== p.name.trim()))],
              notes: p.notes
            })
          )
        },

        // 首程序
        procedures: {
          create: {
            type: data.firstProcedure.type,
            customLabel: data.firstProcedure.customLabel || null,
            engagement: "ENGAGED",
            order: 1,
            caseNumber: data.firstProcedure.caseNumber || null,
            handlingAgency: data.firstProcedure.handlingAgency || null,
            acceptedAt: data.firstProcedure.acceptedAt,
            status: "IN_PROGRESS"
          }
        },

        firstAcceptedAt: data.firstProcedure.acceptedAt
      }
    });

    // TimelineEvent: 案件创建
    await recordTimelineEvent(tx, {
        matterId: matter.id,
        eventType: "MATTER_CREATED",
        title: "案件已创建",
        occurredAt: new Date()
      });

    // v0.8: 默认卷宗
    await seedDefaultFolders(tx, matter.id, data.category);

    // 标记 otherClientIds 避免被 lint 误判未用
    void otherClientIds;

    return matter;
  });

  await audit({
    userId: session.user.id,
    action: "MATTER_CREATE",
    targetType: "Matter",
    targetId: created.id,
    detail: { internalCode: created.internalCode, title: created.title }
  });

  revalidatePath("/matters");
  return { ok: true, id: created.id, internalCode: created.internalCode };
}

/**
 * v0.5: 更新案件团队。
 * - 仅当前主办律师可操作；管理角色只负责审批，不因角色放开他人案件处理权
 * - ownerId 改变时同步替换 MatterMember 中的 LEAD
 * - coLeadIds 和 assistantIds 覆盖式更新对应角色（不影响主办自动 LEAD）
 */
type TeamEdit = {
  matterId: string;
  ownerId: string;
  coLeadIds: string[];
  assistantIds: string[];
};

export async function updateMatterTeam(input: TeamEdit) {
  return saveMatterDetails({ team: input });
}

export async function updateMatterBasicInfo(input: MatterUpdateBasicInput) {
  return saveMatterDetails({ basic: input });
}

/** 统一编辑只提交一次。旧的单项入口也经过相同的权限、事务和审计。 */
export async function saveMatterDetails(input: {
  basic?: MatterUpdateBasicInput;
  team?: TeamEdit;
  procedure?: ProcedureEdit;
}) {
  const { user } = await requireSession("matters.write");
  const { team, procedure } = input;
  const basic = input.basic && matterUpdateBasicSchema.parse(input.basic);
  const proc = procedure && await prisma.matterProcedure.findUnique({
    where: { id: procedure.procedureId }, select: { matterId: true }
  });
  if (procedure && !proc) throw new ActionError("程序不存在");
  const matterId = basic?.id ?? team?.matterId ?? proc?.matterId;
  if (!matterId || (team && team.matterId !== matterId) || (proc && proc.matterId !== matterId)) {
    throw new ActionError("请核对案件与程序");
  }
  if (procedure) await assertCanHandleMatter(user, matterId);
  if (basic) {
    await assertCanLeadMatter(user.id, matterId);
    await assertCauseAllowedForMatter(matterId, basic.causeId);
  }
  if (team) await assertCanOwnMatter(user.id, matterId);
  await prisma.$transaction(async tx => {
    await checkRoleMutation(tx, user, "matters.write");
    if (team) await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(72606101)`;
    await tx.$queryRaw`SELECT id FROM "Matter" WHERE id = ${matterId} FOR UPDATE`;
    await assertMatterWritable(matterId, { db: tx, actor: user });
    if (procedure) await writeProcedure(tx, user, procedure, matterId);
    if (basic) await writeBasic(tx, user, basic);
    if (team) await writeTeam(tx, user, team);
    const touchedParties = Boolean(
      procedure && (procedure.updatedParties?.length || procedure.newProcedureParties?.length || procedure.procedureParties)
    );
    if (touchedParties && await intakeWorkflowReady(tx)) {
      const state = await matterReviewState(tx, matterId);
      if (state.queries.length > 0) {
        const [latest] = await tx.$queryRaw<{ subjectFingerprint: string | null }[]>`
          SELECT "subjectFingerprint" FROM "ConflictCheck" WHERE "matterId" = ${matterId} ORDER BY "checkedAt" DESC, id DESC LIMIT 1`;
        if (!latest || latest.subjectFingerprint !== state.subjectFingerprint) {
          await recordMatterReviewTx(tx, user.id, matterId);
        }
      }
    }
  }, { timeout: 20000 });
  await revalidateMatter(matterId);
  return { ok: true };
}

async function writeTeam(tx: Prisma.TransactionClient, user: Editor, input: TeamEdit) {
  const { matterId, ownerId } = input;
  const matter = await tx.matter.findUnique({
    where: { id: matterId, deletedAt: null },
    select: { ownerId: true, members: { select: { userId: true, role: true } } }
  });
  if (!matter || matter.ownerId !== user.id) throw new ActionError("只有当前主办律师可以修改承办团队");
  const co = [...new Set(input.coLeadIds)].filter(id => id !== ownerId);
  const ass = [...new Set(input.assistantIds)].filter(id => id !== ownerId && !co.includes(id));
  const rows = [
    { matterId, userId: ownerId, role: "LEAD" as const },
    ...co.map(userId => ({ matterId, userId, role: "CO_LEAD" as const })),
    ...ass.map(userId => ({ matterId, userId, role: "ASSISTANT" as const }))
  ];
  const existing = new Map(matter.members.map(m => [m.userId, m.role]));
  const changed = rows.filter(row => existing.get(row.userId) !== row.role);
  const retained = new Set(rows.map(row => row.userId));
  const removed = matter.members.filter(m => !retained.has(m.userId)).map(m => m.userId);
  if (!changed.length && !removed.length && ownerId === matter.ownerId) return;
  await assertAssignableColleagues([...retained], [...existing.keys()], tx);
  if (await responsibilityReady(tx)) {
    if (ownerId !== matter.ownerId) throw new ActionError("更换主办请使用「事项责任与交接」，由接收人确认后生效");
    if (removed.length && (await readWorkRows(tx)).some(w => w.matterId === matterId && w.state === "OPEN" &&
      (removed.includes(w.assigneeId) || (w.proposedAssigneeId && removed.includes(w.proposedAssigneeId))))) {
      throw new ActionError("拟移除成员仍有未完成或待接收事项，请先逐项交接");
    }
    if (removed.length && await tx.matterProcedure.count({ where: { matterId, status: { not: "CONCLUDED" }, leadLawyerId: { in: removed } } })) {
      throw new ActionError("拟移除成员仍负责未结程序，请先完成程序责任交接");
    }
  }
  if (ownerId !== matter.ownerId) {
    await assertAssignableColleagues([ownerId], [], tx);
    await tx.matter.update({ where: { id: matterId }, data: { ownerId } });
  }
  if (removed.length) await tx.matterMember.deleteMany({ where: { matterId, userId: { in: removed } } });
  for (const row of changed) {
    await tx.matterMember.upsert({
      where: { matterId_userId: { matterId, userId: row.userId } },
      create: row, update: { role: row.role }
    });
  }
  await auditTx(tx, {
    userId: user.id, action: "MATTER_TEAM_UPDATE", targetType: "Matter", targetId: matterId,
    detail: { ownerId, coLeads: co.length, assistants: ass.length }
  });
  await recordTimelineEvent(tx, {
    matterId, eventType: "TEAM_CHANGED", title: "更新办案团队",
    occurredAt: new Date(), refType: "Matter", refId: matterId
  });
}

async function writeBasic(tx: Prisma.TransactionClient, user: Editor, data: MatterUpdateBasicInput) {
  const matter = await tx.matter.findUnique({
    where: { id: data.id, deletedAt: null },
    select: {
      id: true,
      ownerId: true,
      title: true,
      members: { where: { userId: user.id, role: { in: ["LEAD", "CO_LEAD"] } }, select: { userId: true } },
      firmCaseNo: true,
      teamAccessRestricted: true
    }
  });
  if (!matter) throw new ActionError("案件不存在");
  if (matter.ownerId !== user.id && !matter.members.length) throw new ActionError("只有案件主办/协办可以编辑案件基本信息");
  if (data.firmCaseNo && matter.firmCaseNo?.trim()) throw new ActionError("仅可补录缺失的所案号");

  if (data.firmCaseNo && await tx.matter.findUnique({ where: { firmCaseNo: data.firmCaseNo }, select: { id: true } })) {
    throw new ActionError("所案号已使用，请核对");
  }
  const customValues: Record<string, string> = {};
  if (data.customValues) {
    const defs = await tx.customFieldDef.findMany({
      where: { entityType: "MATTER", enabled: true },
      select: { key: true, label: true, required: true }
    });
    for (const def of defs) {
      const value = data.customValues[def.key]?.trim();
      if (def.required && !value) throw new ActionError(`「${def.label}」为必填项`);
      if (value) customValues[def.key] = value;
    }
  }
  const result = await tx.matter.updateMany({
    where: {
      id: data.id, deletedAt: null, status: { not: "ARCHIVED" },
      ...(data.firmCaseNo ? { firmCaseNo: matter.firmCaseNo } : {}),
      ...(data.intakeDate ? { intakeDate: null } : {})
    },
    data: {
      firmCaseNo: data.firmCaseNo, intakeDate: data.intakeDate,
      ...(data.customValues ? { customValues } : {}),
      title: data.title,
      causeId: data.causeId ? data.causeId : null,
      causeFreeText: data.causeFreeText ? data.causeFreeText : null,
      claimAmount:
        data.claimAmount === null || data.claimAmount === undefined
          ? null
          : new Prisma.Decimal(data.claimAmount),
      ourStanding: data.ourStanding ?? null,
      ...(data.teamAccessRestricted !== undefined
        ? { teamAccessRestricted: data.teamAccessRestricted }
        : {})
    }
  });
  if (result.count !== 1) throw new ActionError("案件信息已变化，请刷新后重试");

  await auditTx(tx, {
    userId: user.id,
    action: "MATTER_BASIC_UPDATE",
    targetType: "Matter",
    targetId: data.id,
    detail: {
      firmCaseNo: data.firmCaseNo, intakeDate: data.intakeDate,
      titleBefore: matter.title,
      titleAfter: data.title,
      ...(data.teamAccessRestricted !== undefined &&
      data.teamAccessRestricted !== matter.teamAccessRestricted
        ? { teamAccessRestricted: data.teamAccessRestricted }
        : {})
    }
  });

  if (data.customValues) await auditTx(tx, {
    userId: user.id, action: "MATTER_CUSTOM_VALUES", targetType: "Matter", targetId: data.id
  });
}

export async function softDeleteMatter(id: string) {
  const session = await requireSession("matters.write");
  await assertMatterWritable(id);
  await assertCanOwnMatter(session.user.id, id, "只有当前主办律师可以删除案件");

  // 2026-09-19 审计：删除前拦截未决交接与未结责任，否则遗留永久 PENDING 的交接、
  // 以及工作台里持续提醒却无入口关闭的待办（提醒查询不过滤 deletedAt）。
  const [handoverTable] = await prisma.$queryRaw<{ ready: boolean }[]>`SELECT to_regclass('public."MatterHandover"') IS NOT NULL AS ready`;
  if (handoverTable?.ready) {
    const [pending] = await prisma.$queryRaw<{ count: bigint }[]>`SELECT COUNT(*) AS count FROM "MatterHandover" WHERE "matterId"=${id} AND status='PENDING'`;
    if (Number(pending.count)) throw new ActionError("案件存在待接收的交接，请先处理或取消交接后再删除");
  }
  if ((await readWorkRows(prisma)).some(w => w.matterId === id && w.state === "OPEN")) {
    throw new ActionError("案件存在未办结事项（任务/期限/开庭），请先办结或作废后再删除");
  }

  await roleMutation(session.user, "matters.write", async roleDb => roleDb.matter.update({
    where: { id },
    data: { deletedAt: new Date() }
  }));

  await audit({
    userId: session.user.id,
    action: "MATTER_DELETE",
    targetType: "Matter",
    targetId: id
  });

  revalidatePath("/matters");
  return { ok: true };
}
