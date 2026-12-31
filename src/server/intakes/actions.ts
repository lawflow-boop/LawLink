"use server";
import { currentHits } from "@/server/conflicts/submitted-intakes";
import { openableConflictMatters } from "@/server/conflicts/matter-links";
import {coordinationNotes,coordinationRows,snapshot as coordinationSnapshot} from "@/server/conflicts/coordination";
import {insertFinanceRowTx} from "@/server/finance/allocation-internals";
import { assertNoOpenIntakeUrgency, transferIntakeUrgency } from "@/server/reminders/urgent";
import { recordMatterReviewTx } from "@/server/conflicts/matter-review";
import { assertHighRiskWaiverTx, readWaiverGate } from "@/server/conflicts/waiver-core";
import { EarlierIntakeError, assertLiveAssignees, currentActor, intakeWorkflowReady, submitIntakeTx, assertIntakeConvertible, assertIntakeEditor, latestIntakeApprovalRequestId } from "./workflow";
import { canUserActOnApprovalRequest } from "@/lib/approvals/engine";
import { decideApprovalStepTx, notifyApprovalUsersTx } from "@/server/approvals/runtime";
import { hasCustomPermission, scopeFor } from "@/lib/roles/catalog";
import { clientVisibilityFilter } from "@/lib/permissions";
import { clientTypeToPartyType } from "@/lib/clients/intake-party";
import { normalizeIdNumber, duplicateWhereInput, suggestIdType } from "@/lib/clients/identity";
import { sealIdNumber, decryptIdNumber } from "@/lib/clients/id-number-crypto";
import { roleMutation } from "@/lib/roles/service";

import { assertAssignableColleagues } from "@/lib/teams/validate-colleagues";

import { buildIntakeConflictQueries, conflictPartyRoleLabel } from "@/lib/approvals/intake-detail";
import { approvalTransaction, approvalAudit, assertApprovalItem } from "@/lib/approvals/service";


import { revalidatePath } from "next/cache";
import { Prisma, type ClientIdType, type LitigationStanding, type PartyRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { intakeVisibilityFilter, intakeReadVisibilityFilter, teamIntakeFilter } from "@/lib/permissions";
import { assertAgencyAllowedForProcedure, normalizeJurisdictionForAgency } from "@/lib/china-regions";
import { serializeDecimals } from "@/lib/decimal";
import {
  intakeScopeFields, intakeCreateSchema,
  intakeListQuerySchema,
  declineIntakeSchema,
  type IntakeCreateInput,
  type IntakeListQuery,
  type DeclineIntakeInput
} from "./schemas";
import { seedDefaultFolders } from "@/lib/default-folders";
import { notifyRoleApprovers } from "@/server/notifications/approval";
import { assertCauseAllowedForSelection } from "@/server/causes/validation";
import { recordTimelineEvent } from "@/server/timeline/record";
import { financeLedgerReady } from "@/server/finance/ledger-storage";
import { createIntakeBillingDraftTx } from "@/server/finance/ledger-registration";
import { ActionError } from "@/lib/action-error";

function emptyToNull<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v === "" ? null : v;
  }
  return out as T;
}


/** 按 {委托方} 与 {对方} {案由} 自动生成标题 — 案由本身通常已含"纠纷"二字 */
function generateTitle(
  clientName: string | null,
  opposingNames: string[],
  causeName: string | null
): string {
  const left = clientName || "待补充委托方";
  const right = opposingNames.length > 0 ? opposingNames.join("、") : "待补充对方";
  const cause = causeName ?? "案件";
  // 案件名称不含空格（产品要求，与 matterCreateSchema 去空白一致）
  return `${left}与${right}${cause}`.replace(/\s+/g, "");
}

type IntakeConflictRole = PartyRole;

type IntakeConflictQuery = {
  role: IntakeConflictRole;
  name: string;
  idNumber: string;
};

type IntakeConflictGateInput = {
  client: { name: string; idNumber: string | null } | null;
  parties: { role: PartyRole; name: string; idNumber: string | null; enterpriseSocialCode?: string | null }[];
  conflictChecks: {
    id: string;
    conclusion: string;
    note: string | null;
    queryPayload: Prisma.JsonValue;
    hits: { severity: string }[];
  }[];
};

function normalizeConflictQuery(q: {
  role?: string | null;
  name?: string | null;
  idNumber?: string | null;
}): IntakeConflictQuery | null {
  if (!q.role || !Object.prototype.hasOwnProperty.call(conflictPartyRoleLabel, q.role)) {
    return null;
  }
  const name = q.name?.trim() ?? "";
  const idNumber = q.idNumber?.trim() ?? "";
  if (!name && !idNumber) return null;
  return { role: q.role as PartyRole, name, idNumber };
}

function conflictQueryKey(q: IntakeConflictQuery) {
  return `${q.role}|${q.name}|${q.idNumber}`;
}

function formatConflictQuery(q: IntakeConflictQuery) {
  return `${conflictPartyRoleLabel[q.role]}「${q.name || "仅证件条件"}」`;
}

function buildExpectedConflictQueries(intake: IntakeConflictGateInput) {
  return buildIntakeConflictQueries(intake, decryptIdNumber);
}

function getCheckedConflictQueries(payload: Prisma.JsonValue) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const queries = (payload as { queries?: unknown }).queries;
  if (!Array.isArray(queries)) return [];

  return queries
    .map((q) => {
      if (!q || typeof q !== "object" || Array.isArray(q)) return null;
      const row = q as { role?: unknown; name?: unknown; idNumber?: unknown };
      return normalizeConflictQuery({
        role: typeof row.role === "string" ? row.role : null,
        name: typeof row.name === "string" ? row.name : null,
        idNumber: typeof row.idNumber === "string" ? row.idNumber : null
      });
    })
    .filter((q): q is IntakeConflictQuery => !!q);
}

function assertConflictReviewAllowsConversion(intake: IntakeConflictGateInput) {
  const expectedQueries = buildExpectedConflictQueries(intake);
  if (expectedQueries.length === 0) {
    throw new ActionError("请先补充委托方或相对方，再运行利益冲突检索");
  }

  const latestCheck = intake.conflictChecks[0];
  if (!latestCheck) {
    throw new ActionError("转为正式案件前必须先运行利益冲突检索");
  }

  const checkedKeys = new Set(
    getCheckedConflictQueries(latestCheck.queryPayload).map(conflictQueryKey)
  );
  const missingQueries = expectedQueries.filter((q) => !checkedKeys.has(conflictQueryKey(q)));
  if (missingQueries.length > 0) {
    throw new ActionError(
      `收案当事人已变更，请重新运行利益冲突检索。缺少：${missingQueries
        .map(formatConflictQuery)
        .join("、")}`
    );
  }

  if (latestCheck.conclusion === "PENDING") {
    throw new ActionError("利益冲突检索还没有结论，请先标记是否可承接");
  }
  if (latestCheck.conclusion === "NEED_INFO") {
    throw new ActionError("利益冲突检索结论为信息不足，不能转为正式案件");
  }
  if (latestCheck.conclusion === "SAME_SUBJECT") {
    throw new ActionError("已确认存在利益冲突，不能直接转为正式案件");
  }
  if (latestCheck.conclusion !== "DIFFERENT") {
    throw new ActionError("利益冲突检索结论异常，请重新检索后再转为正式案件");
  }

  const hasHighRiskHit = latestCheck.hits.some(
    (h) => h.severity === "HIGH" || h.severity === "BLOCKING"
  );
  if (hasHighRiskHit && !latestCheck.note?.trim()) {
    throw new ActionError("存在高风险或阻塞命中，请在冲突结论备注中写明排除理由或书面同意留痕");
  }
}

export async function listIntakes(input: Partial<IntakeListQuery> = {}) {
  const session = await requireSession("matters.read");
  const query = intakeListQuerySchema.parse(input);

  const statusWhere: Prisma.IntakeWhereInput = query.statusIn?.length
    ? { status: { in: query.statusIn } }
    : query.status
      ? { status: query.status }
      : {};

  const orderBy: Prisma.IntakeOrderByWithRelationInput[] =
    query.sortBy === "claimAmount"
      ? [{ claimAmount: query.sortDir }, { receivedAt: "desc" }]
      : [{ receivedAt: query.sortDir }];

  const whereParts: Prisma.IntakeWhereInput[] = [
    intakeReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized),
    statusWhere
  ];
  if (query.scope === "mine") whereParts.push(intakeVisibilityFilter(session.user.id, "LAWYER"));
  if (query.scope === "team" || query.teamId) whereParts.push(teamIntakeFilter(session.user.id, query.teamId));
  if (query.ownerId) whereParts.push({ ownerUserId: query.ownerId });
  if (query.category) whereParts.push({ category: query.category });
  if (query.receivedAtFrom || query.receivedAtTo) {
    whereParts.push({
      receivedAt: {
        ...(query.receivedAtFrom ? { gte: query.receivedAtFrom } : {}),
        ...(query.receivedAtTo ? { lte: query.receivedAtTo } : {})
      }
    });
  }
  if (query.search) {
    whereParts.push({
      OR: [
        { title: { contains: query.search, mode: "insensitive" } },
        { description: { contains: query.search, mode: "insensitive" } },
        { client: { name: { contains: query.search, mode: "insensitive" } } }
      ]
    });
  }
  const where: Prisma.IntakeWhereInput = { AND: whereParts };

  const [items, total] = await Promise.all([
    prisma.intake.findMany({
      where,
      orderBy,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true, title: true, category: true, status: true, receivedAt: true, claimAmount: true,
        client: { select: { id: true, name: true, type: true } },
        cause: { select: { id: true, name: true } },
        conflictChecks: {
          orderBy: [{ checkedAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { id: true, conclusion: true, hits: { select: { severity: true } } }
        },
        parties: { where: { role: "OPPOSING_PARTY" }, select: { name: true } },
        matter: { select: { id: true, internalCode: true } },
        ownerUser: { select: { id: true, name: true } }
      }
    }),
    prisma.intake.count({ where })
  ]);

  return { items: serializeDecimals(items), total, page: query.page, pageSize: query.pageSize };
}

export async function getIntakeById(id: string) {
  const session = await requireSession("matters.read");
  const visible = await prisma.intake.findFirst({
    where: { id, ...intakeReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized) },
    select: { id: true }
  });
  if (!visible) throw new ActionError("收案记录不存在");
  const intake = await prisma.intake.findUnique({
    where: { id },
    include: {
      client: true,
      cause: true,
      ownerUser: { select: { id: true, name: true, role: true } },
      parties: { orderBy: [{ role: "asc" }, { ordinal: "asc" }] },
      conflictChecks: {
        orderBy: [{ checkedAt: "desc" }, { id: "desc" }],
        include: { hits: true, decidedBy: { select: { id: true, name: true } } }
      },
      matter: { select: { id: true, internalCode: true, title: true } },
      documents: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, category: true, size: true, createdAt: true }
      }
    }
  });
  if (intake) {
    await audit({
      userId: session.user.id,
      action: "INTAKE_VIEW",
      targetType: "Intake",
      targetId: id
    });
  }
  if (!intake) return null;
  const businessAccess = await prisma.intake.findFirst({
    where: { id, ...intakeVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized) }, select: { id: true }
  });
  if (!businessAccess) return { ...intake, teamReadOnly: true,
    feeType: null, feeAmount: null, contingencyTerms: null, feeSchedule: null, feeNote: null,
    documents: [], conflictChecks: []
  };
  const targetIds = intake.conflictChecks.flatMap(c => c.hits.filter(h => h.targetType === "Matter").map(h => h.targetId));
  const openable = await openableConflictMatters(session.user, targetIds);
  const summaries = new Map((targetIds.length ? await prisma.matter.findMany({
    where: { id: { in: targetIds }, deletedAt: null },
    select: { id: true, internalCode: true, title: true, teamAccessRestricted: true }
  }) : []).map(m => [m.id, m]));
  const latest=intake.conflictChecks[0];
  const liveHits=latest ? await currentHits(prisma,latest.hits,latest.checkedAt) : [];
  const rows=latest ? await coordinationRows(prisma,intake.ownerUserId??intake.createdById,latest.hits,coordinationSnapshot(latest.queryPayload),latest.id) : [];
  const conflictChecks = intake.conflictChecks.map(c => ({ ...c,
    withdrawnHitCount:c===latest ? c.hits.length-liveHits.length : 0,
    queryPayload: {...(c.queryPayload as Prisma.JsonObject),coordination:undefined,
      clientOwnershipNotes:c.id===latest.id?coordinationNotes(rows):[]},
    hits: (c===latest?liveHits:c.hits).map(h => {
    const m = h.targetType === "Matter" ? summaries.get(h.targetId) : undefined;
    const canOpen = m && !m.teamAccessRestricted && openable.has(h.targetId);
    return { ...h, targetId: canOpen ? h.targetId : "", reason: m && !canOpen ? `${m.teamAccessRestricted ? "【受限】" : ""}${m.internalCode} ${m.title} · ${h.reason}` : h.reason };
  }) }));
  return { ...intake, conflictChecks, teamReadOnly: !hasCustomPermission(session.user, "matters.write"),
    ...(!hasCustomPermission(session.user, "finance.read") ? { feeType: null, feeAmount: null, contingencyTerms: null, feeSchedule: null, feeNote: null } : {}),
    ...(!hasCustomPermission(session.user, "documents.read") ? { documents: [] } : {})
  };
}

export async function createIntake(input: IntakeCreateInput) {
  const session = await requireSession("intakes.create");
  const data = intakeCreateSchema.parse(input);
  const workflowEnabled = await intakeWorkflowReady(prisma);
  if (!workflowEnabled) throw new ActionError("收案轮次功能尚未启用，无法固定送审所案号");
  // 向导创建后可能因冲突停在草稿，实际送审时再以持久化的主体和案由复核。
  if (!data.receivedAt) throw new ActionError("请填写收案日");
  // 在自动建档前发现重复号码。正式送审与转案仍须再次校验，不预占号码。
  const firmCaseNo = data.firmCaseNo?.trim();
  if (firmCaseNo && await prisma.matter.findUnique({ where: { firmCaseNo }, select: { id: true } })) {
    throw new ActionError("所案号已使用，请核对后重新提交");
  }
  // 这里只建草稿。正式送审在 submitIntakeTx 内依据已保存的拟主办、登记人解析路由。
  assertAgencyAllowedForProcedure(data.firstAgency, data.firstProcedureType);
  await assertCauseAllowedForSelection({
    causeId: data.causeId,
    category: data.category,
    procedureType: data.firstProcedureType
  });

  await assertAssignableColleagues([data.ownerUserId || session.user.id, ...data.coUserIds]);

  // ----- 解析客户：已选 / 自由输入新建 -----
  let resolvedClientId: string | null = data.clientId || null;
  let resolvedClientName: string | null = null;

  if (!resolvedClientId && data.clientName && data.clientName.trim()) {
    const name = data.clientName.trim();
    // v1.x P0-1: 收案自动建档走统一查重——证件命中（含软删）时拒绝并提示，
    // 避免收案入口绕过客户主数据唯一性。
    const normalizedIdNumber = normalizeIdNumber(data.clientIdNumber);
    const intakeIdType: ClientIdType | null = (data.clientIdType || null) as ClientIdType | null ?? suggestIdType(data.clientType ?? "INDIVIDUAL");
    if (normalizedIdNumber && intakeIdType) {
      const dup = await prisma.client.findFirst({
        where: duplicateWhereInput({ idType: intakeIdType, idNumber: normalizedIdNumber }),
        select: { id: true, name: true, deletedAt: true }
      });
      if (dup) {
        throw new ActionError("该证件号码已登记，请选择已有客户或联系管理员核对");
      }
    }
    const newClient = await roleMutation(session.user, "intakes.create", async roleDb => roleDb.client.create({
      data: {
        name,
        type: data.clientType ?? "INDIVIDUAL",
        formerNames: data.clientType && data.clientType !== "INDIVIDUAL"
          ? [...new Set((data.clientFormerNames ?? []).map((s) => s.trim()).filter((s) => s.length > 0 && s !== name))]
          : [],
        idType: normalizedIdNumber ? (intakeIdType ?? undefined) : undefined,
        ...(normalizedIdNumber ? sealIdNumber(normalizedIdNumber) : {}),
        address: data.clientAddress || null,
        legalRep: data.clientLegalRep || null,
        phone: data.contactPhone || null,
        // 同步建一个主联系人
        contacts:
          data.contactName?.trim() || data.contactPhone?.trim()
            ? {
                create: {
                  name: (data.contactName || name).trim(),
                  phone: data.contactPhone?.trim() || null,
                  isPrimary: true
                }
              }
            : undefined
      }
    }));
    resolvedClientId = newClient.id;
    resolvedClientName = name;
    await audit({
      userId: session.user.id,
      action: "CLIENT_AUTO_CREATE",
      targetType: "Client",
      targetId: newClient.id,
      detail: { name, type: newClient.type, source: "intake" }
    });
  } else if (resolvedClientId) {
    const c = await prisma.client.findFirst({
      where: { id: resolvedClientId, deletedAt: null, AND: [clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized)] },
      select: { name: true, type: true, idType: true, idNumber: true, phone: true, contacts: { where: { isPrimary: true }, select: { name: true } } }
    });
    if (!c) throw new ActionError("客户不存在或无权选择");
    const number = normalizeIdNumber(decryptIdNumber(c.idNumber));
    if (c.type !== data.clientType || c.name.trim() !== data.clientName?.trim() ||
        (number && (number !== normalizeIdNumber(data.clientIdNumber) || (c.idType && c.idType !== data.clientIdType)))) {
      throw new ActionError("委托方身份与所选客户不一致，请重新选择客户并核对证件信息");
    }
    resolvedClientName = c.name;
    const newContact = data.contactName?.trim()
      ? !c.contacts.some((contact) => contact.name.trim() === data.contactName?.trim())
      : data.contactPhone?.trim() && data.contactPhone.trim() !== c.phone?.trim();
    if (newContact && hasCustomPermission(session.user, "clients.write")) {
      if (session.user.role === "CUSTOM") {
        const scope = scopeFor(session.user, "clients.write");
        if (!scope || !await prisma.client.count({ where: { id: resolvedClientId, ...clientVisibilityFilter(session.user.id, session.user.role, [{ permissionKey: "clients.read", scope }]) } })) throw new ActionError("无权维护此客户的联系人");
      }
      const existing = await prisma.contact.findFirst({
        where: {
          clientId: resolvedClientId,
          name: (data.contactName || resolvedClientName || "").trim() || undefined
        }
      });
      if (!existing) {
    const contactClientId = resolvedClientId;
        await roleMutation(session.user, "intakes.create", async roleDb => roleDb.contact.create({
          data: {
            clientId: contactClientId,
            name: (data.contactName || resolvedClientName || "联系人").trim(),
            phone: data.contactPhone?.trim() || null,
            isPrimary: false
          }
        }));
      }
    }
  }

  // ----- 案由名（用于自动 title）-----
  let causeName: string | null = data.causeFreeText || null;
  if (data.causeId) {
    const cause = await prisma.causeOfAction.findUnique({
      where: { id: data.causeId },
      select: { name: true }
    });
    causeName = cause?.name ?? causeName;
  }

  const opposingNames = data.parties
    .filter((p) => p.role === "OPPOSING_PARTY")
    .map((p) => p.name)
    .filter(Boolean);

  const finalTitle =
    data.title && data.title.trim()
      ? data.title.trim()
      : generateTitle(resolvedClientName, opposingNames, causeName);

  const created = await approvalTransaction(async roleDb => {
    await currentActor(roleDb, session.user.id, "intakes.create");
    await assertLiveAssignees(roleDb, [data.ownerUserId || session.user.id, ...data.coUserIds]);
    return roleDb.intake.create({
    data: {
      title: finalTitle,
      category: data.category,
      causeId: data.causeId || null,
      causeFreeText: data.causeFreeText || null,
      description: data.description || null,
      status: "INTAKE",
      receivedAt: data.receivedAt,

      clientId: resolvedClientId,
      clientType: data.clientType ?? null,
      contactName: data.contactName?.trim() || null,
      contactPhone: data.contactPhone?.trim() || null,

      firstProcedureType: data.firstProcedureType ?? null,
      firstAgency: data.firstAgency?.trim() || null,
      jurisdiction: normalizeJurisdictionForAgency(data.firstAgency, data.jurisdiction),
      ourStanding: data.ourStanding ?? null,
      claimAmount: data.claimAmount ?? null,
      claimDescription: data.claimDescription?.trim() || null,
      barFiling: data.barFiling ?? null,
      counterclaim: data.counterclaim ?? false,

      ...intakeScopeFields(data),
      deliverables: data.deliverables?.trim() || null,
      counselType: data.counselType?.trim() || null,
      serviceStart: data.serviceStart ?? null,
      serviceEnd: data.serviceEnd ?? null,

      feeType: data.feeType ?? null,
      feeAmount: data.feeAmount ?? null,
      contingencyTerms: data.contingencyTerms?.trim() || null,
      feeSchedule: data.feeSchedule?.trim() || null,
      feeNote: data.feeNote?.trim() || null,

      ownerUserId: data.ownerUserId || session.user.id,
      coUserIds: data.coUserIds,

      createdById: session.user.id,
      parties: {
        create: [...(data.clientName ? [{role:"CLIENT_PARTY" as const,name:data.clientName,partyType:clientTypeToPartyType(data.clientType ?? "INDIVIDUAL"),ordinal:1,standing:data.ourStanding,idType:(data.clientIdType||undefined),idNumber:data.clientType==="INDIVIDUAL"?data.clientIdNumber:undefined,enterpriseSocialCode:data.clientType!=="INDIVIDUAL"?data.clientIdNumber:undefined,phone:data.contactPhone,address:data.clientAddress,legalRep:data.clientLegalRep,contactName:data.contactName,enterpriseName:data.clientType!=="INDIVIDUAL"?data.clientName:undefined,formerNames:data.clientType&&data.clientType!=="INDIVIDUAL"?[...new Set((data.clientFormerNames??[]).map(s=>s.trim()).filter(s=>s.length>0&&s!==(data.clientName??"").trim()))]:[],notes:undefined}] : []),...data.parties].map((p) => {
          const cleanFormer =
            p.partyType === "NATURAL_PERSON"
              ? []
              : [...new Set((p.formerNames ?? []).map((s) => s.trim()).filter((s) => s.length > 0 && s !== p.name.trim()))];
          return emptyToNull({
            role: p.role,
            standing: p.standing ?? null,
            ordinal: p.ordinal,
            name: p.name,
            partyType: p.partyType,
            idType: p.partyType === "NATURAL_PERSON" ? (p.idType || "ID_CARD") : null,
            // 证件号/信用代码落库即规范化（trim+大写）：冲突检索按大小写不敏感口径比对，历史小写数据由检索侧补变体
            idNumber: p.idNumber ? p.idNumber.trim().toUpperCase() : p.idNumber,
            phone: p.phone,
            address: p.address,
            legalRep: p.legalRep,
            contactName: p.contactName,
            enterpriseSocialCode: p.enterpriseSocialCode ? p.enterpriseSocialCode.trim().toUpperCase() : p.enterpriseSocialCode,
            enterpriseName: p.enterpriseName,
            ...(cleanFormer.length > 0 ? { formerNames: cleanFormer } : {}),
            notes: p.notes
          });
        })
      }
    }
  });
  });

  await audit({
    userId: session.user.id,
    action: "INTAKE_CREATE",
    targetType: "Intake",
    targetId: created.id,
    detail: {
      title: created.title,
      category: created.category,
      firmCaseNo: data.firmCaseNo || null,
      autoTitle: !data.title,
      autoClient: !!resolvedClientName && !data.clientId
    }
  });

  revalidatePath("/intakes");
  revalidatePath("/approvals");
  revalidatePath("/matters");
  return { ok: true, id: created.id, clientId: resolvedClientId, workflowEnabled };
}

export async function declineIntake(input: DeclineIntakeInput) {
  const session = await requireSession("approval");
  const data = declineIntakeSchema.parse(input);

  await approvalTransaction(async tx => {
    const approvalRequestId = await latestIntakeApprovalRequestId(tx, data.id);
    if (approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId,
        userId: session.user.id,
        decision: "REJECT",
        note: data.reason
      });
      await notifyApprovalUsersTx(tx, {
        userIds: [res.requesterId, ...res.cancelledAssigneeIds],
        excludeUserId: session.user.id,
        title: "收案申请未通过（不接案）",
        content: `${res.title} · 原因：${data.reason}`,
        href: `/approvals?type=INTAKE_APPROVE&id=${data.id}`,
        refType: "Intake",
        refId: data.id,
        priority: "HIGH"
      });
    } else {
      await assertApprovalItem(session.user.id, "INTAKE_APPROVE", data.id, tx);
    }
    await assertNoOpenIntakeUrgency(tx,data.id);
    await tx.intake.update({
      where: { id: data.id, status: "PENDING_CONFIRMATION" },
      data: {
        status: "DECLINED",
        declinedReason: data.reason
      }
    });
    const attachments = await tx.document.findMany({ where: { intakeId: data.id, deletedAt: null }, select: { id: true } });
    await approvalAudit(tx, session.user.id, "INTAKE_DECLINE", data.id, { reason: data.reason, attachmentIds: attachments.map(d => d.id) });
  });


  revalidatePath("/intakes");
  revalidatePath("/approvals");
  revalidatePath(`/intakes/${data.id}`);
  revalidatePath("/conflicts");
  revalidatePath("/matters");
  return { ok: true };
}

/**
 * P2-6（2026-09-20 C 批）：作废草稿态收案。INTAKE 的唯一出边此前只有送审——弃置草稿
 * 永久滞留「收案中」页签污染列表与统计。作废是终态：先处置紧急事项（同拒绝接案口径），
 * 留痕不物理删除；仅申请人/当前主办在 INTAKE 态可作废。
 */
export async function voidIntake(input: { id: string; reason: string }) {
  const session = await requireSession("intakes.create");
  if (!input.reason.trim()) throw new ActionError("请填写作废原因");
  await approvalTransaction(async tx => {
    // 2026-09-20 第五轮审计 P2 修复：此前只有 requireSession("intakes.create")，
    // 任何持收案权账号可作废他人草稿（状态条件更新不构成授权）——补申请人/当前主办归属校验
    await assertIntakeEditor(tx, session.user.id, input.id, ["INTAKE"], "intakes.create");
    await assertNoOpenIntakeUrgency(tx, input.id);
    await tx.intake.update({
      where: { id: input.id, status: "INTAKE" },
      data: { status: "VOID", declinedReason: input.reason.trim() }
    });
    await approvalAudit(tx, session.user.id, "INTAKE_VOID", input.id, { reason: input.reason.trim() });
  });
  revalidatePath("/intakes");
  revalidatePath("/matters");
  revalidatePath(`/intakes/${input.id}`);
  return { ok: true };
}

/** v0.14: 标记需补正 — 让律师补充材料后可再次提交（区别于 DECLINED 终态） */
export async function markIntakeNeedsRevision(input: { id: string; reason: string }) {
  const session = await requireSession("approval");
  if (!input.reason.trim()) throw new ActionError("请填写补正原因");

  await approvalTransaction(async tx => {
    const approvalRequestId = await latestIntakeApprovalRequestId(tx, input.id);
    if (approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId,
        userId: session.user.id,
        decision: "RETURN",
        note: input.reason
      });
      await notifyApprovalUsersTx(tx, {
        userIds: [res.requesterId, ...res.cancelledAssigneeIds],
        excludeUserId: session.user.id,
        title: "收案申请已退回补正",
        content: `${res.title} · 补正意见：${input.reason.trim()}`,
        href: `/intakes/${input.id}`,
        refType: "Intake",
        refId: input.id,
        priority: "HIGH"
      });
    } else {
      await assertApprovalItem(session.user.id, "INTAKE_APPROVE", input.id, tx);
    }
    await tx.intake.update({
      where: { id: input.id, status: "PENDING_CONFIRMATION" },
      data: {
        status: "NEEDS_REVISION",
        declinedReason: input.reason
      }
    });
    const attachments = await tx.document.findMany({ where: { intakeId: input.id, deletedAt: null }, select: { id: true } });
    await approvalAudit(tx, session.user.id, "INTAKE_NEEDS_REVISION", input.id, { reason: input.reason.trim(), attachmentIds: attachments.map(d => d.id) });
  });


  revalidatePath("/intakes");
  revalidatePath("/approvals");
  revalidatePath(`/intakes/${input.id}`);
  revalidatePath("/matters");
  return { ok: true };
}

/** v0.14: 律师补完材料后重新提交（NEEDS_REVISION → PENDING_CONFIRMATION） */
export async function resubmitIntake(id: string, firmCaseNo?: string) {
  const session = await requireSession("matters.write");
  if(await intakeWorkflowReady(prisma)){
    const res = await approvalTransaction(db=>submitIntakeTx(db,session.user.id,id,firmCaseNo),true).catch(async error=>{
      if(error instanceof EarlierIntakeError && hasCustomPermission(session.user,"intakes.create")){
        // 送审已回滚。用数据库中保存的主体执行正式复检，不能把新命中并入旧结论。
        const { runCheckAndSave }=await import("@/server/conflicts/actions");
        await runCheckAndSave({intakeId:id,queries:error.queries});
        return {ok:false as const, message:"已有相关收案先行送审，本次未提交。已重新检索，请核对最新结果"};
      }
      throw error;
    });
    if ("message" in res) return res;
    if (res.unified) {
      await approvalTransaction(async (tx) => {
        await notifyApprovalUsersTx(tx, {
          userIds: res.activeAssigneeIds,
          excludeUserId: session.user.id,
          title: "收案已送审",
          content: "新的收案轮次已固定，请复核",
          href: `/approvals?type=INTAKE_APPROVE&id=${id}`,
          refType: "Intake",
          refId: id,
          priority: "HIGH"
        });
      });
    } else {
      await notifyRoleApprovers({roles:["PRINCIPAL_LAWYER"],excludeUserId:session.user.id,title:"收案已送审",content:"新的收案轮次已固定，请复核",href:`/intakes/${id}`,refType:"Intake",refId:id,priority:"HIGH"});
    }
    revalidatePath(`/intakes/${id}`);revalidatePath('/approvals');revalidatePath('/matters');return {ok:true as const};
  }
  throw new ActionError("收案轮次功能尚未启用，无法固定送审所案号");
}

/** 转 Matter：把 intake 上的全部字段铺到 Matter / 首程序 / 程序当事人 / Billing / MatterMember / Document */
export async function convertIntakeToMatter(intakeId: string, note?: string) {
  const session = await requireSession("approval");
  const preApprovalRequestId = await latestIntakeApprovalRequestId(prisma, intakeId);
  if (preApprovalRequestId) {
    if (!(await canUserActOnApprovalRequest(session.user.id, preApprovalRequestId))) {
      throw new ActionError("当前未轮到你审批，或你已处理此步骤");
    }
  } else {
    await assertApprovalItem(session.user.id, "INTAKE_APPROVE", intakeId);
  }
  const intake = await prisma.intake.findUnique({
    where: { id: intakeId },
    include: {
      client: true,
      parties: true,
      conflictChecks: {
        orderBy: [{ checkedAt: "desc" }, { id: "desc" }],
        take: 1,
        select: {
          id: true,
          conclusion: true,
          note: true,
          queryPayload: true,
          checkedAt: true,
          hits: { select: { severity: true, targetType:true, targetId:true } }
        }
      },
      documents: { select: { id: true } }
    }
  });
  if (!intake) throw new ActionError("Intake 不存在");
  if (intake.status !== "PENDING_CONFIRMATION") throw new ActionError("仅待审批收案可转为正式案件");
  const latest = intake.conflictChecks[0];
  if(latest) latest.hits=await currentHits(prisma,latest.hits,latest.checkedAt);
  assertConflictReviewAllowsConversion(intake);
  // P2 分级审批：HIGH/BLOCKING 命中转正式案件须有有效书面豁免（复核人资格实时复核）
  await assertHighRiskWaiverTx(prisma, intake.conflictChecks[0].id);
  const conversionGate = await readWaiverGate(prisma, intake.conflictChecks[0].id);
  const intakeWaivers =
    conversionGate.hits.length > 0 && (prisma as unknown as { conflictWaiver?: { findMany?: unknown } }).conflictWaiver?.findMany
      ? await prisma.conflictWaiver.findMany({ where: { checkId: intake.conflictChecks[0].id } })
      : [];
  const hasWrittenWaiver = intakeWaivers.some(w => (w.kind ?? "WAIVER") === "WAIVER" && (!w.hitId || conversionGate.hits.some(h=>h.id===w.hitId)));

  // 首程序类型：优先用 intake 选的，缺失按案件类别推断
  const firstProcedureType =
    intake.firstProcedureType ??
    (intake.category === "CIVIL_COMMERCIAL" ||
    intake.category === "CRIMINAL" ||
    intake.category === "ADMINISTRATIVE"
      ? "FIRST_INSTANCE"
      : "NON_LITIGATION_PHASE");
  assertAgencyAllowedForProcedure(intake.firstAgency, firstProcedureType);
  await assertCauseAllowedForSelection({
    causeId: intake.causeId,
    category: intake.category,
    procedureType: firstProcedureType
  });

  const matter = await approvalTransaction(async (tx) => {
    const approvalRequestId = await latestIntakeApprovalRequestId(tx, intakeId);
    if (approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId,
        userId: session.user.id,
        decision: "APPROVE",
        note
      });
      if (res.outcome === "STEP_PARTIAL" || res.outcome === "STEP_ADVANCED") {
        await approvalAudit(tx, session.user.id, "INTAKE_APPROVE", intakeId, {
          note: note?.trim().slice(0, 500) ?? "",
          stepOrder: res.stepOrder,
          pendingNextStep: true,
          attachmentIds: intake.documents.map(d => d.id)
        });
        if (res.nextAssigneeIds.length) {
          await notifyApprovalUsersTx(tx, {
            userIds: res.nextAssigneeIds,
            excludeUserId: session.user.id,
            title: "收案审批已流转至您处理",
            content: `${intake.title}`,
            href: `/approvals?type=INTAKE_APPROVE&id=${intakeId}`,
            refType: "Intake",
            refId: intakeId,
            priority: "HIGH"
          });
        }
        return null;
      }
    } else {
      await assertApprovalItem(session.user.id, "INTAKE_APPROVE", intakeId, tx);
    }
    const { generateInternalCode, generateFirmCaseNo } = await import("@/server/matters/code-generator");
    const firmCaseNo = await assertIntakeConvertible(tx,intakeId) || await generateFirmCaseNo(intake.category);
    const internalCode = await generateInternalCode(intake.category);
    await tx.intake.update({ where: { id: intakeId, status: "PENDING_CONFIRMATION", updatedAt: intake.updatedAt }, data: { status: "CONVERTED" } });
    await approvalAudit(tx, session.user.id, "INTAKE_APPROVE", intakeId, { note: note?.trim().slice(0, 500) ?? "", attachmentIds: intake.documents.map(d => d.id) });
    const ownerId = intake.ownerUserId ?? intake.createdById;

    const m = await tx.matter.create({
      data: {
        internalCode,
        firmCaseNo,
        title: intake.title,
        ...(hasWrittenWaiver ? { teamAccessRestricted: true } : {}),
        category: intake.category,
        ownerId,
        registeredById: intake.createdById,
        causeId: intake.causeId,
        causeFreeText: intake.causeFreeText,
        primaryClientId: intake.clientId,
        intakeId: intake.id,
        intakeDate: intake.receivedAt,
        ourStanding: intake.ourStanding,
        claimAmount: intake.claimAmount,
        // 是否反诉：按我方地位推断角色（被告提反诉→反诉原告；原告被反诉→反诉被告）
        counterclaimAsPlaintiff:
          !!intake.counterclaim &&
          (intake.ourStanding === "DEFENDANT" || intake.ourStanding === "JOINT_DEFENDANT"),
        counterclaimAsDefendant:
          !!intake.counterclaim &&
          (intake.ourStanding === "PLAINTIFF" || intake.ourStanding === "JOINT_PLAINTIFF"),
        barFiling: intake.barFiling,
        // v0.35: 非诉/顾问/专项 专属字段带入
        businessType: intake.businessType,
        serviceScope: intake.serviceScope,
        deliverables: intake.deliverables,
        counselType: intake.counselType,
        serviceStart: intake.serviceStart,
        serviceEnd: intake.serviceEnd,
        // 主办自动作为 LEAD；coUserIds 作为 CO_LEAD
        members: {
          create: [
            { userId: ownerId, role: "LEAD" },
            ...intake.coUserIds
              .filter((uid) => uid !== ownerId)
              .map((uid) => ({ userId: uid, role: "CO_LEAD" as const }))
          ]
        },
        clientLinks: intake.clientId
          ? { create: { clientId: intake.clientId, isPrimary: true, label: "主要委托方" } }
          : undefined,
      }
    });

    const procedurePartyRows: { partyId: string; standing: LitigationStanding; ordinal: number }[] = [];
    let nextProcedurePartyOrdinal = 1;

    if (intake.client && intake.ourStanding && !intake.parties.some(p=>p.role==="CLIENT_PARTY")) {
      const clientParty = await tx.party.create({
        data: {
          matterId: m.id,
          role: "CLIENT_PARTY",
          standing: intake.ourStanding,
          ordinal: 1,
          name: intake.client.name,
          partyType: clientTypeToPartyType(intake.client.type),
          idNumber: intake.client.type === "INDIVIDUAL" ? (decryptIdNumber(intake.client.idNumber) || null) : null,
          phone: intake.client.phone,
          address: intake.client.address,
          legalRep: intake.client.legalRep,
          contactName: intake.contactName,
          enterpriseSocialCode: intake.client.type === "INDIVIDUAL" ? null : (decryptIdNumber(intake.client.idNumber) || null),
          enterpriseName: intake.client.type === "INDIVIDUAL" ? null : intake.client.name,
          ...(intake.client.type !== "INDIVIDUAL" && (intake.client as { formerNames?: string[] }).formerNames?.length
            ? { formerNames: (intake.client as { formerNames: string[] }).formerNames }
            : {}),
          notes: "由收案委托方自动带入首程序"
        },
        select: { id: true }
      });
      procedurePartyRows.push({
        partyId: clientParty.id,
        standing: intake.ourStanding,
        ordinal: nextProcedurePartyOrdinal++
      });
    }

    for (const p of intake.parties) {
      const party = await tx.party.create({
        data: {
          matterId: m.id,
          role: p.role,
          standing: p.standing,
          ordinal: p.ordinal,
          name: p.name,
          partyType: p.partyType,
          idType: p.idType,
          idNumber: p.idNumber,
          phone: p.phone,
          address: p.address,
          legalRep: p.legalRep,
          contactName: p.contactName,
          enterpriseSocialCode: p.enterpriseSocialCode,
          enterpriseName: p.enterpriseName,
          ...(p.partyType !== "NATURAL_PERSON" && (p as { formerNames?: string[] }).formerNames?.length
            ? { formerNames: (p as { formerNames: string[] }).formerNames }
            : {}),
          notes: p.notes
        },
        select: { id: true }
      });
      if (p.standing) {
        procedurePartyRows.push({
          partyId: party.id,
          standing: p.standing,
          ordinal: nextProcedurePartyOrdinal++
        });
      }
    }

    const firstProcedure = await tx.matterProcedure.create({
      data: {
        matterId: m.id,
        type: firstProcedureType,
        engagement: "ENGAGED",
        leadLawyerId: ownerId,
        order: 1,
        status: await financeLedgerReady(tx)?"PENDING":"IN_PROGRESS",
        handlingAgency: intake.firstAgency,
        // 程序级信息从收案带入首程序（原先丢失）
        jurisdiction: intake.jurisdiction,
        ourStanding: intake.ourStanding
      },
      select: { id: true }
    });

    if (procedurePartyRows.length > 0) {
      await tx.procedureParty.createMany({
        data: procedurePartyRows.map((row) => ({
          procedureId: firstProcedure.id,
          partyId: row.partyId,
          standing: row.standing,
          ordinal: row.ordinal
        })),
        skipDuplicates: true
      });
    }

    // 律师费 → Billing
    if (intake.feeAmount && intake.feeType) {
      const feeTypeLabel: Record<string, string> = {
        FIXED: "固定收费",
        CONTINGENCY: "风险代理"
      };
      if (await financeLedgerReady(tx)) {
        await createIntakeBillingDraftTx(tx,session.user.id,{
          matterId:m.id,title:`委托代理合同 - ${feeTypeLabel[intake.feeType] ?? intake.feeType}`,
          amount:intake.feeAmount,schedule:intake.feeSchedule
        });
      } else await insertFinanceRowTx(tx,'Billing',{
          matterId: m.id,
          title: `委托代理合同 - ${feeTypeLabel[intake.feeType] ?? intake.feeType}`,
          contractAmount: intake.feeAmount,
          schedule: intake.feeSchedule,
          status: "ACTIVE"
        });
    }

    // 把 Intake 上传的合同回填 matterId（保留 intakeId 溯源）
    if (intake.documents.length > 0) {
      await tx.document.updateMany({
        where: { intakeId: intake.id },
        data: {
          matterId: m.id,
          procedureId: firstProcedure.id
        }
      });
    }

    await tx.intake.update({
      where: { id: intake.id },
      data: { status: "CONVERTED" }
    });

    await recordTimelineEvent(tx, {
        matterId: m.id,
        eventType: "MATTER_CREATED",
        title: "案件已创建（来自收案）",
        occurredAt: new Date()
      });

    // v0.8: 默认卷宗
    await seedDefaultFolders(tx, m.id, intake.category);

    await transferIntakeUrgency(tx,intake.id,m.id);
    // 案件动态复核的检索记录带入收案检索已签核的豁免：否则该记录有 HIGH/BLOCKING 命中却无豁免，
    // 承接门禁（新增程序/委托合同/补充协议）立即锁死且案件页无入口签核
    if(await intakeWorkflowReady(tx))await recordMatterReviewTx(tx,session.user.id,m.id,`承接收案审批已复核的主体与范围。${intake.conflictChecks[0]?.note??""}`,intake.conflictChecks[0].id);
    return m;
  });

  if (!matter) {
    revalidatePath("/intakes");
    revalidatePath("/approvals");
    revalidatePath(`/intakes/${intake.id}`);
    return { ok: true, pendingNextStep: true };
  }

  await audit({
    userId: session.user.id,
    action: "INTAKE_CONVERT",
    targetType: "Intake",
    targetId: intake.id,
    detail: { matterId: matter.id, internalCode: matter.internalCode }
  });

  revalidatePath("/intakes");
  revalidatePath("/approvals");
  revalidatePath(`/intakes/${intake.id}`);
  revalidatePath("/matters");
  return { ok: true, matterId: matter.id, internalCode: matter.internalCode };
}
