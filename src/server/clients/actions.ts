"use server";
import { intakeClientParty } from "@/lib/clients/intake-party";
import { getFinanceFacts } from "@/server/finance/facts";
import { roleMutation, checkRoleMutation } from "@/lib/roles/service";

import { revalidatePath } from "next/cache";
import { Prisma, type ClientIdType } from "@prisma/client";
import { scopeFor, type RoleUser } from "@/lib/roles/catalog";
import { matterSummary, matterSummarySelect } from "@/server/matters/summary";
import { matterFinanceVisibilityFilter } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit, auditTx } from "@/server/audit";
import { clientVisibilityFilter, intakeVisibilityFilter, isManager, matterSummaryFilter } from "@/lib/permissions";
import { normalizeIdNumber, duplicateWhereInput, suggestIdType } from "@/lib/clients/identity";
import { sealIdNumber, blindIdNumber, decryptIdNumber } from "@/lib/clients/id-number-crypto";
import { generateClientCode } from "./code-generator";
import {
  clientCreateSchema,
  clientUpdateSchema,
  clientListQuerySchema,
  contactInputSchema,
  type ClientCreateInput,
  type ClientUpdateInput,
  type ContactInput,
  type ClientListQuery
} from "./schemas";
import { ActionError } from "@/lib/action-error";

// 空字符串归 null（Prisma 不接受 "" 给可空字段）
function emptyToNull<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v === "" ? null : v;
  }
  return out as T;
}

function sanitizeFormerNames(list?: readonly string[] | null, currentName?: string | null): string[] {
  const cur = currentName?.trim() ?? "";
  return [...new Set((list ?? []).map((x) => x.trim()).filter((x) => x.length > 0 && x !== cur))];
}

export async function getIntakeClientProfile(id: string) {
  const session = await requireSession("clients.read");
  const client = await prisma.client.findFirst({
    where: {
      id, deletedAt: null,
      AND: [clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, isManager(session.user))]
    },
    select: {
      name: true, formerNames: true, type: true, idType: true, idNumber: true, legalRep: true, address: true, phone: true,
      contacts: { where: { isPrimary: true }, take: 1, select: { name: true, phone: true } }
    }
  });
  if (!client) throw new ActionError("客户不存在或无权选择");
  return intakeClientParty(client, decryptIdNumber(client.idNumber), client.contacts[0]);
}

export async function listClients(input: Partial<ClientListQuery> = {}) {
  const session = await requireSession("clients.read");
  const query = clientListQuerySchema.parse(input);

  const { id, role, rolePermissions, managerAuthorized } = session.user;
  const filters: Prisma.ClientWhereInput[] = [clientVisibilityFilter(id, role, rolePermissions, isManager(session.user))];
  if (query.business === "active") {
    const active: Prisma.MatterWhereInput = { AND: [matterSummaryFilter(id), {
      deletedAt: null, status: { in: ["IN_PROGRESS", "ON_HOLD", "PENDING_ACCEPTANCE"] }
    }] };
    filters.push({ OR: [{ matters: { some: active } }, { matterLinks: { some: { matter: active } } }] });
  }
  if (query.business === "intake") {
    filters.push({ intakes: { some: { AND: [
      intakeVisibilityFilter(id, role, rolePermissions, managerAuthorized),
      { status: { in: ["INTAKE", "NEEDS_REVISION", "PENDING_CONFIRMATION"] } }
    ] } } });
  }
  const where: Prisma.ClientWhereInput = {
    AND: filters,
    deletedAt: null,
    ...(query.type ? { type: query.type } : {}),
    ...(query.tag ? { tags: { has: query.tag } } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { formerNames: { has: query.search.trim() } },
            // P1 §三：证件号模糊检索退役，改盲索引等值（输入按完整号码理解）
            { idNumberBlind: blindIdNumber(normalizeIdNumber(query.search) ?? "") },
            { phone: { contains: query.search } },
            { email: { contains: query.search, mode: "insensitive" } }
          ]
        }
      : {})
  };

  const [items, total] = await Promise.all([
    prisma.client.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        contacts: { where: { isPrimary: true }, take: 1 },
        _count: { select: {
          matters: { where: { deletedAt: null, ...matterSummaryFilter(session.user.id) } },
          intakes: { where: intakeVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized) }
        } }
      }
    }),
    prisma.client.count({ where })
  ]);

  // 主客户和共同客户可能同时指向同一案件，只补计非主客户关联。
  const extra = items.length ? await prisma.matterClient.findMany({
    where:{clientId:{in:items.map(c=>c.id)},matter:matterSummaryFilter(session.user.id)},
    select:{clientId:true,matter:{select:{primaryClientId:true}}}
  }) : [];
  const counts = new Map<string,number>();
  for (const link of extra) if (link.matter.primaryClientId!==link.clientId)
    counts.set(link.clientId,(counts.get(link.clientId) ?? 0)+1);
  return { items: items.map(c => ({ ...c, idNumber:decryptIdNumber(c.idNumber) || null,
    _count:{...c._count, matters:c._count.matters+(counts.get(c.id) ?? 0)}
  })), total, page:query.page, pageSize:query.pageSize };
}

export async function getClientById(id: string) {
  const session = await requireSession("clients.read");
  // 权限检查：manager/finance 看全部，其他人需有关联案件
  if (!isManager(session.user) && session.user.role !== "FINANCE") {
    const accessible = await prisma.client.findFirst({
      where: {
        id,
        deletedAt: null,
        ...clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions)
      },
      select: { id: true }
    });
    if (!accessible) throw new ActionError("客户不存在");
  }
  const client = await prisma.client.findFirst({
    where: { id, deletedAt: null },
    include: {
      contacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] },
      matters: {
        where: { deletedAt: null, ...matterSummaryFilter(session.user.id) },
        orderBy: { updatedAt: "desc" },
        take: 50,
        select: matterSummarySelect
      }
    }
  });

  if (client) {
    await audit({
      userId: session.user.id,
      action: "CLIENT_VIEW",
      targetType: "Client",
      targetId: id
    });
  }
  return client && { ...client, matters: client.matters.map(matterSummary) };
}

// 客户财务汇总仅聚合当前用户具有财务访问权的案件
export async function getClientFinanceSummary(clientId: string) {
  const session = await requireSession("finance.read");
  // 权限：与 getClientById 一致
  if (!isManager(session.user) && session.user.role !== "FINANCE") {
    const accessible = await prisma.client.findFirst({
      where: {
        id: clientId,
        deletedAt: null,
        ...clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions)
      },
      select: { id: true }
    });
    if (!accessible) throw new ActionError("客户不存在");
  }

  const matterWhere: Prisma.MatterWhereInput = {
    primaryClientId: clientId,
    deletedAt: null,
    ...matterFinanceVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions)
  };
  const [billings, fees, matterCount] = await Promise.all([
    prisma.billing.findMany({
      where: { matter: matterWhere },
      include: { matter: { select: { id: true, internalCode: true, title: true } } },
      orderBy: { createdAt: "desc" }
    }),
    prisma.feeEntry.findMany({
      where: { type: { in: ["RECEIVABLE", "RECEIVED"] }, confirmState: "CONFIRMED", matter: matterWhere },
      select: { type: true, amount: true }
    }),
    prisma.matter.count({ where: matterWhere })
  ]);

  const facts=await getFinanceFacts(matterWhere);
  const contractTotal = billings.filter(b=>b.signedAt).reduce((s, b) => s + Number(b.contractAmount), 0);
  const receivable = fees
    .filter((f) => f.type === "RECEIVABLE")
    .reduce((s, f) => s + Number(f.amount), 0);
  const received = fees
    .filter((f) => f.type === "RECEIVED")
    .reduce((s, f) => s + Number(f.amount), 0);

  return {
    contractTotal: facts ? facts.billings.filter(b=>b.signedAt&&b.moneyKind==='LAWYER_FEE').reduce((n,b)=>n+b.contractAmount.toNumber(),0) : contractTotal,
    receivable: facts?Number(facts.lawyerSummary.receivable):receivable,
    received: facts?Number(facts.lawyerSummary.netReceived):received,
    // 已核销/应收口径的回款分子，与案件详情 getMatterFinance 的 allocated 同源；
    // 旧口径（未升级库）无独立核销概念，退回已确认实收合计（与 received 同源）
    allocated: facts?Number(facts.lawyerSummary.receivable)-Number(facts.lawyerSummary.outstanding):received,
    pending: facts?Number(facts.lawyerSummary.outstanding):Math.max(0, receivable - received),
    matterCount,
    billings: billings.map((b) => ({
      id: b.id,
      title: b.title,
      status: b.status,
      contractAmount: Number(b.contractAmount),
      signedAt: b.signedAt,
      matter: b.matter
    }))
  };
}

export async function createClient(input: ClientCreateInput) {
  const session = await requireSession("clients.write");
  const data = clientCreateSchema.parse(input);

  // v1.x P0-1: 证件规范化 + 建档查重（身份持续唯一：含软删档案）
  const idNumber = normalizeIdNumber(data.idNumber);
  const idType = (data.idType || suggestIdType(data.type)) as ClientIdType | null;
  if (idNumber && idType) {
    const dup = await prisma.client.findFirst({
      where: duplicateWhereInput({ idType, idNumber }),
      select: { id: true, name: true, deletedAt: true }
    });
    if (dup) {
      throw new ActionError("该证件号码已登记，请选用已有档案或联系管理员核对");
    }
  }

  const internalCode = await generateClientCode();
  const created = await roleMutation(session.user, "clients.write", async roleDb => roleDb.client.create({
    data: {
      ...emptyToNull({
        name: data.name,
        legalRep: data.legalRep,
        type: data.type,
        address: data.address,
        phone: data.phone,
        email: data.email,
        source: data.source,
        notes: data.notes,
        industry: data.industry,
        ethnicity: data.ethnicity
      }),
      idType,
      ...(idNumber && idType ? sealIdNumber(idNumber) : {}),
      internalCode,
      formerNames: data.type === "INDIVIDUAL" ? [] : sanitizeFormerNames(data.formerNames, data.name),
      cooperationStatus: data.cooperationStatus,
      gender: data.gender || null,
      tags: data.tags,
      contacts: {
        create: data.contacts.map((c) =>
          emptyToNull({
            name: c.name,
            title: c.title,
            phone: c.phone,
            email: c.email,
            wechat: c.wechat,
            isPrimary: c.isPrimary,
            notes: c.notes
          })
        )
      }
    }
  }));

  await audit({
    userId: session.user.id,
    action: "CLIENT_CREATE",
    targetType: "Client",
    targetId: created.id,
    detail: { name: created.name, type: created.type }
  });

  revalidatePath("/clients");
  return { ok: true, id: created.id };
}

export async function updateClient(input: ClientUpdateInput) {
  const session = await requireSession("clients.write");
  if (session.user.role !== "CUSTOM" && !isManager(session.user)) {
    throw new ActionError("仅具备行政职务或获授权岗位可编辑客户信息");
  }
  const data = clientUpdateSchema.parse(input);
  const { id, contacts, removedContactIds, gender, idType, idNumber, formerNames: inputFormerNames, ...rest } = data;
  await assertCustomClientWrite(session.user, id);

  // v1.x P0-1: 编辑同样查重（排除自身）+ 规范化
  const normalizedIdNumber = normalizeIdNumber(idNumber);
  const nextIdType = (idType || suggestIdType(rest.type)) as ClientIdType | null;
  if (normalizedIdNumber && nextIdType) {
    const dup = await prisma.client.findFirst({
      where: duplicateWhereInput({ idType: nextIdType, idNumber: normalizedIdNumber, excludeId: id }),
      select: { id: true, name: true, deletedAt: true }
    });
    if (dup) {
      throw new ActionError("该证件号码已登记，请核对已有档案或联系管理员");
    }
  }

  // 仅处理表单明确修改或移除的联系人，保留其他入口新增的记录与原联系人 ID。
  await prisma.$transaction(async db => {
    await checkRoleMutation(db, session.user, "clients.write");
    if (removedContactIds?.length) {
      await db.contact.deleteMany({ where: {clientId:id, id:{in:removedContactIds}} });
    }
    for (const {contactId, ...fields} of contacts) {
      if (!contactId) continue;
      const updated = await db.contact.updateMany({where:{id:contactId,clientId:id},data:emptyToNull(fields)});
      if (!updated.count) throw new ActionError("联系人已变更，请刷新后再保存");
    }
    const existingClient = await db.client.findUnique({
      where: { id },
      select: { name: true, type: true, formerNames: true }
    });
    const isOrg = rest.type !== "INDIVIDUAL" || (existingClient && existingClient.type !== "INDIVIDUAL");
    const baseFormer = inputFormerNames !== undefined ? inputFormerNames : (existingClient?.formerNames ?? []);
    const renamedOld =
      isOrg && existingClient?.name?.trim() && existingClient.name.trim() !== rest.name.trim()
        ? [existingClient.name.trim()]
        : [];
    const nextFormerNames = rest.type === "INDIVIDUAL"
      ? []
      : sanitizeFormerNames([...renamedOld, ...baseFormer], rest.name);
    await db.client.update({
      where: { id },
      data: {
        ...emptyToNull(rest),
        formerNames: nextFormerNames,
        idType: nextIdType,
        ...(normalizedIdNumber && nextIdType ? sealIdNumber(normalizedIdNumber) : { idNumber: null, idNumberBlind: null }),
        gender: gender || null,
        tags: data.tags,
        contacts: {
          create: contacts.filter(c=>!c.contactId).map((c) =>
            emptyToNull({
              name: c.name,
              title: c.title,
              phone: c.phone,
              email: c.email,
              wechat: c.wechat,
              isPrimary: c.isPrimary,
              notes: c.notes
            })
          )
        }
      }
    });
    await auditTx(db, {
      userId: session.user.id,
      action: "CLIENT_UPDATE",
      targetType: "Client",
      targetId: id
    });
  });

  revalidatePath("/clients");
  revalidatePath(`/clients/${id}`);
  return { ok: true, id };
}

export async function softDeleteClient(id: string) {
  const session = await requireSession("clients.write");
  if (session.user.role !== "CUSTOM" && !isManager(session.user)) {
    throw new ActionError("仅具备行政职务或获授权岗位可以删除客户");
  }

  await assertCustomClientWrite(session.user, id);
  await roleMutation(session.user, "clients.write", async roleDb => roleDb.client.update({
    where: { id },
    data: { deletedAt: new Date() }
  }));

  await audit({
    userId: session.user.id,
    action: "CLIENT_DELETE",
    targetType: "Client",
    targetId: id
  });

  revalidatePath("/clients");
  return { ok: true };
}

// 单独的 contact 操作（用于详情页快速编辑联系人，不通过整 client 重写）
export async function addContact(clientId: string, input: ContactInput) {
  const session = await requireSession("clients.write");
  if (session.user.role !== "CUSTOM" && !isManager(session.user)) {
    throw new ActionError("仅具备行政职务或获授权岗位可编辑联系人");
  }
  await assertCustomClientWrite(session.user, clientId);
  const data = contactInputSchema.parse(input);
  const created = await roleMutation(session.user, "clients.write", async roleDb => roleDb.contact.create({
    data: { clientId, ...emptyToNull(data) }
  }));
  await audit({
    userId: session.user.id,
    action: "CONTACT_CREATE",
    targetType: "Contact",
    targetId: created.id,
    detail: { clientId }
  });
  revalidatePath(`/clients/${clientId}`);
  return { ok: true, id: created.id };
}

export async function deleteContact(id: string) {
  const session = await requireSession("clients.write");
  if (session.user.role !== "CUSTOM" && !isManager(session.user)) {
    throw new ActionError("仅具备行政职务或获授权岗位可删除联系人");
  }
  const contact = await prisma.contact.findUnique({ where: { id } });
  if (!contact) return { ok: false };
  await assertCustomClientWrite(session.user, contact.clientId);
  await roleMutation(session.user, "clients.write", async roleDb => roleDb.contact.delete({ where: { id } }));
  await audit({
    userId: session.user.id,
    action: "CONTACT_DELETE",
    targetType: "Contact",
    targetId: id,
    detail: { clientId: contact.clientId }
  });
  revalidatePath(`/clients/${contact.clientId}`);
  return { ok: true };
}

async function assertCustomClientWrite(user: RoleUser & { id: string }, id: string) {
  if (user.role !== "CUSTOM") return;
  const scope = scopeFor(user, "clients.write");
  const grants = scope ? [{ permissionKey: "clients.read" as const, scope }] : [];
  if (!scope || !await prisma.client.count({ where: { id, deletedAt: null, ...clientVisibilityFilter(user.id, user.role, grants) } })) throw new ActionError("客户不存在或无权维护");
}
