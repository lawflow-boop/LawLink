"use server";

/**
 * 设计稿 10 客户详情的只读汇总：疑似重复档案、关联案件摘要、最近动态、来源渠道，
 * 以及按需查看证件/电话明文（逐次审计）。可见性口径与 getClientById 一致。
 */
import { prisma } from "@/lib/prisma";
import { matterSummary, matterSummarySelect } from "@/server/matters/summary";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { clientVisibilityFilter, isManager, matterFinanceVisibilityFilter, matterSummaryFilter, intakeReadVisibilityFilter } from "@/lib/permissions";
import { decryptIdNumber } from "@/lib/clients/id-number-crypto";

import { ActionError } from "@/lib/action-error";

async function assertClientVisible(clientId: string) {
  const session = await requireSession("clients.read");
  if (!isManager(session.user) && session.user.role !== "FINANCE") {
    const ok = await prisma.client.findFirst({
      where: { id: clientId, deletedAt: null, ...clientVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) },
      select: { id: true }
    });
    if (!ok) throw new ActionError("客户不存在");
  }
  return session;
}

export async function getClientInsights(clientId: string, view: "all"|"active"|"ended"="all", requestedPage=1) {
  const session = await assertClientVisible(clientId);
  const canFinance = hasCustomPermission(session.user, "finance.read");
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true, name: true, idType: true, idNumberBlind: true, source: true } });
  if (!client) throw new ActionError("客户不存在");

  const active = ["PENDING_ACCEPTANCE", "IN_PROGRESS", "ON_HOLD"] as const;
  const related = { ...matterSummaryFilter(session.user.id), OR: [{ primaryClientId:clientId }, { clientLinks:{some:{clientId}} }] };
  const groups = await prisma.matter.groupBy({by:["status"],where:related,_count:{_all:true}});
  const total = groups.reduce((n,g)=>n+g._count._all,0);
  const activeCount = groups.reduce((n,g)=>n+(active.some(s=>s===g.status)?g._count._all:0),0);
  const filtered = view==="active" ? activeCount : view==="ended" ? total-activeCount : total;
  const pages = Math.max(1,Math.ceil(filtered/6));
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pages,Math.max(1,requestedPage)) : 1;
  const visibility = clientVisibilityFilter(session.user.id,session.user.role,session.user.rolePermissions,isManager(session.user));
  const [suspects, matters, intakes, contacts, fees, sameSource, totalClients] = await Promise.all([
    hasCustomPermission(session.user, "clients.write")
      ? prisma.client.findMany({
          where: {
            deletedAt: null,
            id: { not: client.id },
            AND:[visibility],
            OR: [
              ...(client.idType && client.idNumberBlind ? [{ idType: client.idType, idNumberBlind: client.idNumberBlind }] : []),
              { name: { equals: client.name.trim(), mode:"insensitive" } }
            ]
          },
          take: 3,
          select: { id: true, name: true, internalCode: true, idType: true, idNumberBlind: true }
        })
      : Promise.resolve([]),
    prisma.matter.findMany({
      where:{...related, status:view==="active" ? {in:[...active]} : view==="ended" ? {notIn:[...active]} : undefined},
      orderBy:[{updatedAt:"desc"},{id:"desc"}],
      skip:(page-1)*6,take:6,
      select: matterSummarySelect
    }),
    prisma.intake.findMany({
      where: { clientId, ...intakeReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions, session.user.managerAuthorized) },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, title: true, status: true, createdAt: true, createdBy: { select: { name: true } } }
    }),
    prisma.contact.findMany({ where: { clientId }, orderBy: { createdAt: "desc" }, take: 3, select: { id: true, name: true, createdAt: true } }),
    canFinance
      ? prisma.feeEntry.findMany({
          where: { type: "RECEIVED", confirmState: "CONFIRMED", matter: { deletedAt: null, primaryClientId: clientId, ...matterFinanceVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) } },
          orderBy: { occurredAt: "desc" },
          take: 4,
          select: { id: true, amount: true, occurredAt: true, note: true, recordedBy: { select: { name: true } }, matter: { select: { title: true } } }
        })
      : Promise.resolve([]),
    client.source ? prisma.client.count({ where: { deletedAt: null, source: client.source } }) : Promise.resolve(0),
    prisma.client.count({ where: { deletedAt: null } })
  ]);

  type Activity = { key: string; at: string; title: string; meta: string; tone: "done" | "current" | "" };
  const activity: Activity[] = [
    // 查询本身只取 confirmState=CONFIRMED 的实收，不再按「有无合同/发票号」补待确认标（两步制下该口径已失效）
    ...fees.map((f) => ({ key: `f-${f.id}`, at: f.occurredAt.toISOString(), title: `到账 ¥${Number(f.amount).toLocaleString("zh-CN")}`, meta: `${f.matter.title} · ${f.recordedBy.name}登记`, tone: "done" as const })),
    ...intakes.map((i) => ({ key: `i-${i.id}`, at: i.createdAt.toISOString(), title: `新建收案「${i.title}」`, meta: `${i.createdBy?.name ?? ""}${i.status === "CONVERTED" ? " · 已转正式案件" : i.status === "DECLINED" ? " · 未承接" : " · 审批中"}`, tone: (i.status === "CONVERTED" ? "done" : "current") as Activity["tone"] })),
    ...contacts.map((c) => ({ key: `c-${c.id}`, at: c.createdAt.toISOString(), title: `新增联系人 ${c.name}`, meta: "客户档案维护", tone: "" as const }))
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6);

  return {
    suspects: suspects.map((s) => ({
      id: s.id,
      name: s.name,
      internalCode: s.internalCode,
      reason: client.idNumberBlind && s.idNumberBlind === client.idNumberBlind && s.idType === client.idType ? "证件号码一致" : "名称一致"
    })),
    matters: matters.map(matterSummary), total, activeCount, filtered, page, pages,
    activity,
    source: client.source ? { name: client.source, sameSourceClients: sameSource, totalClients } : null
  };
}

export async function revealClientIdNumber(clientId: string) {
  const session = await assertClientVisible(clientId);
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { idNumber: true } });
  const plain = decryptIdNumber(client?.idNumber);
  await audit({ userId: session.user.id, action: "CLIENT_ID_REVEAL", targetType: "Client", targetId: clientId });
  return plain;
}

export async function revealContactPhone(contactId: string) {
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { clientId: true, phone: true } });
  if (!contact) throw new ActionError("联系人不存在");
  const session = await assertClientVisible(contact.clientId);
  await audit({ userId: session.user.id, action: "CONTACT_PHONE_REVEAL", targetType: "Contact", targetId: contactId, detail: { clientId: contact.clientId } });
  return contact.phone ?? "";
}
