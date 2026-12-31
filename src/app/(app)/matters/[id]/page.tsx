import { currentContract } from "@/server/finance/contract-scope";
import { listMatterApprovals } from "@/server/approval-permissions/records";
import { MyFinanceRequests } from "./_components/my-finance-requests";
import { activeStepSelect, requestProgress, terminationSelect } from "@/lib/approvals/matter-progress";
import { matterListSummary, matterListSelect } from "@/server/matters/summary";
import { matterExportFilter, matterSummaryFilter, canReadMatterDetail } from "@/lib/permissions";
import { matterStatusLabel } from "@/lib/enums";
import { matterStatusTone } from "@/lib/ui/moan-tones";
import { ReadGrants } from "./_components/read-grants";
import {financeRoleAssociatesAnyMatter} from "@/lib/permissions";
import {getClosureBoard} from "@/server/archive/closure-actions";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { hasMatterBusinessAccess } from "@/lib/permissions";
import { TeamMatterOverview } from "./_components/team-matter-overview";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getMatterById } from "@/server/matters/actions";
import { getMatterFinance } from "@/server/finance/actions";
import { listActiveColleagues } from "@/server/users/actions";
import { getLatestArchiveRecord } from "@/server/archive/actions";
import { getSession } from "@/lib/auth/session";
import { resolveMatterRoute } from "@/server/matters/route";
import { matterHref } from "@/lib/matters/route";
import { prisma } from "@/lib/prisma";
import { nullableDecimalToNumber, serializeDecimals } from "@/lib/decimal";
import { shDayKey } from "@/lib/ui/sh-time";
import { MatterDetailTabs } from "./_components/matter-detail-tabs";
import { listNotes } from "@/server/notes/actions";
import { templateCategorySchema } from "@/server/document-templates/schemas";

type PageProps = {
  searchParams?: Promise<{ layout?: string | string[] }>;
  params: Promise<{ id: string }>;
};

export default async function MatterDetailPage({ params, searchParams }: PageProps) {
  const { id: param } = await params;
  const previewLayout = process.env.NODE_ENV === "development" && (await searchParams)?.layout === "preview";

  // 路由键是 internalCode（`LL-2026-CC-0001`），但历史书签、通知与审计日志里
  // 存的是 cuid 地址，两者都要认；命中 cuid 时在鉴权通过后再跳规范地址。
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const { user } = session;
  const route = await resolveMatterRoute(param, user.id);
  if (!route) notFound();
  if (param !== route.internalCode) redirect(matterHref(route));
  if (!await canReadMatterDetail(user.id, user.role, route.id, user.rolePermissions)) {
    const row = await prisma.matter.findFirst({
      where: { id: route.id, ...matterSummaryFilter(user.id) }, select: matterListSelect
    });
    if (!row) notFound();
    const m = matterListSummary(row);
    const summaryBadgeTone = m.status === "IN_PROGRESS" ? "teal" : matterStatusTone(m.status);
    return (
      <div className="mo-matter mo-dossier space-y-4">
        <section className="card dos-head" aria-label="案件概要">
          <div className="dos-head-main">
            <div className="dos-crumb-row">
              <div className="dos-crumbs">
                <Link href="/matters" className="dos-back-link no-underline">‹ 案件列表</Link>
                <span className="dos-code-tag">{m.internalCode}</span>
                {!m.missingFields.includes("所案号") && m.firmCaseNo ? <span className="dos-code-tag">所内 {m.firmCaseNo}</span> : null}
                <span className="dos-cat-tag">{m.cause ?? "案由未登记"}</span>
                <div className="dos-badges">
                  <span className={`badge b-${summaryBadgeTone}`}>
                    <span className="bdot" />
                    {matterStatusLabel[m.status]}
                  </span>
                  <span className="badge b-slate">
                    {m.status === "ARCHIVED" ? "概要只读 · 归档卷宗可在归档台账申请借阅" : "概要只读 · 当前账号未获本案详情权限"}
                  </span>
                </div>
              </div>
            </div>
            <h1 className="ctx-title dos-title">{m.title}</h1>
            <div className="dos-parties-bar">
              <div className="dos-party-item">
                <span className="dos-party-k">委托方</span>
                <strong className="dos-party-v strong">{m.clients.join("、") || "—"}</strong>
              </div>
              <span className="dos-party-sep" aria-hidden="true" />
              <div className="dos-party-item">
                <span className="dos-party-k">对方</span>
                <span className="dos-party-v">{m.opponents.join("、") || "—"}</span>
              </div>
            </div>
          </div>
        </section>
        <section className="card p-6">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {[
              [m.missingFields.includes("所案号") ? "内部编号" : "所案号", m.firmCaseNo],
              ["法院案号", m.caseNumbers.join("、")],
              ["案由", m.cause],
              [m.missingFields.includes("收案日") && m.intakeDate ? "登记日期" : "收案日", m.intakeDate],
              ["经办律师", m.lawyers.join("、")],
              ["所属团队", m.teams.join("、")],
              ["客户", m.clients.join("、")],
              ["对方当事人", m.opponents.join("、")]
            ].map(([label, value]) => (
              <div key={label} className="space-y-1">
                <dt className="text-xs t-mute">{label}</dt>
                <dd className="font-medium text-[var(--t-primary)]">{value || "—"}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    );
  }
  const matterRaw = await getMatterById(route.id);
  if (!matterRaw) notFound();
  if (!await hasMatterBusinessAccess(user.id, user.role, route.id, user.rolePermissions)) {
    return <TeamMatterOverview matter={matterRaw} headerActions={<ReadGrants key="read-grants" matterId={route.id} />} />;
  }
  const allowed = (key: import("@/lib/roles/catalog").PermissionKey) => hasCustomPermission(session.user, key);
  const matter = {
    ...matterRaw,
    claimAmount: nullableDecimalToNumber(matterRaw.claimAmount),
    intake: matterRaw.intake
      ? { ...matterRaw.intake, feeAmount: nullableDecimalToNumber(matterRaw.intake.feeAmount) }
      : matterRaw.intake
  };

  const [
    financeRaw,
    userOptions,
    documents,
    folders,
    templates,
    allColleagues,
    sealContracts,
    expresses,
    latestArchive,
    customFieldDefs,
    preservationCases,
    paidReimbursementsRaw,
    closureBoard,
    approvals
  ] = await Promise.all([
    allowed("finance.read") ? getMatterFinance(matter.id) : Promise.resolve({ billings: [], entries: [], plans: [], stats: { outstanding:0, allocated:0, clientFunds:0, contractAmount: 0, receivable: 0, received: 0, pendingReceived: 0, refund: 0, cost: 0, commission: 0, invoiced: 0 } }),
    listActiveColleagues(),
    prisma.document.findMany({
      where: { matterId: matter.id, deletedAt: null, ...(!allowed("documents.read") ? { id: { in: [] } } : {}) },
      orderBy: { createdAt: "desc" },
      include: {
        ...(allowed("finance.read") ? {
          billingAttachments: { where: { billing: { matterId: matter.id, signedAt: { not: null }, status: { not: "DRAFT" } } },
            select: { billingId: true } }
        } : {}),
        sealAsDraft:{select:{id:true}},sealAsStamped:{select:{id:true}},
        uploadedBy: { select: { id: true, name: true } },
        procedure: { select: { id: true, type: true, customLabel: true } }
      }
    }),
    // v0.8: 卷宗
    prisma.documentFolder.findMany({
      where: { matterId: matter.id, ...(!allowed("documents.read") ? { id: { in: [] } } : {}) },
      orderBy: [{ orderIndex: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, orderIndex: true, isDefault: true }
    }),
    // v0.8: 适用本案件类别的模板（诉讼/庭审/工作成果三类已下线，存量记录不再进入选择器）
    prisma.documentTemplate.findMany({
      where: {
        enabled: true,
        category: { in: [...templateCategorySchema.options] },
        OR: [
          { applicableCategories: { isEmpty: true } },
          { applicableCategories: { has: matter.category } }
        ]
      },
      orderBy: [{ category: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        category: true,
        description: true,
        applicableCategories: true,
        variables: true,
        isBuiltIn: true
      }
    }),
    listActiveColleagues(),
    // v0.11: 案件下用印申请关联的合同附件（待盖章稿 + 盖章后扫描件）
    prisma.sealRequest.findMany({
      where: { matterId: matter.id, ...(session.user.role === "CUSTOM" ? { OR: [{ requestedById: session.user.id }, { stampedById: session.user.id }] } : {}) },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        code: true,
        requestedById: true,stampedById:true,purpose:true,sealDocTypeLabel:true,requestedBy:{select:{name:true}},
        approvalRequest: { select: activeStepSelect },
        terminationRequests: terminationSelect,
        documentTitle: true,
        status: true,
        createdAt: true,
        draftDoc: { select: { id: true, name: true, size: true, createdAt: true } },
        stampedDoc: { select: { id: true, name: true, size: true, createdAt: true } }
      }
    }),
    // v0.11: 案件下快递追踪
    prisma.expressTracking.findMany({
      where: { matterId: matter.id, ...(!allowed("express.manage") ? { id: { in: [] } } : {}) },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        trackingNo: true,
        companyCode: true,
        direction: true,
        purpose: true,
        lastState: true,
        lastUpdateAt: true,
        createdAt: true
      }
    }),
    // v0.18: 最新归档申请状态（用于显示"归档中"/"已驳回" banner）
    allowed("archive.read") ? getLatestArchiveRecord(matter.id) : Promise.resolve(null),
    // v0.28: 案件自定义字段定义（启用项）
    prisma.customFieldDef.findMany({
      where: { entityType: "MATTER", enabled: true },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      select: { id: true, key: true, label: true, fieldType: true, options: true, required: true }
    }),
    prisma.preservationCase.findMany({
      where: { matterId: matter.id },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      include: {
        matter: { select: { id: true, internalCode: true, title: true } },
        owner: { select: { id: true, name: true } },
        targets: {
          orderBy: { createdAt: "asc" },
          include: {
            properties: {
              orderBy: { expiryDate: "asc" },
              include: {
                renewals: { orderBy: { renewedAt: "desc" }, take: 3 }
              }
            }
          }
        }
      }
    }),
    allowed("finance.read")
      ? prisma.reimbursement.findMany({
          where: { matterId: matter.id, status: "POSTED", paidAt: { not: null }, reversedAt: null },
          orderBy: { paidAt: "desc" },
          select: { id: true, paidAt: true, spentAt: true, amount: true, note: true }
        })
      : Promise.resolve([]),
    allowed("archive.read") ? getClosureBoard(matter.id) : Promise.resolve(null),
    previewLayout ? undefined : listMatterApprovals(user, matter.id)
  ]);

  // getMatterFinance 已在 action 出口统一序列化 Decimal
  const finance = financeRaw;
  const paidReimbursements = paidReimbursementsRaw.map((r) => ({
    id: r.id,
    label: [shDayKey(r.paidAt ?? r.spentAt), `报销实付 ¥${Number(r.amount).toLocaleString("zh-CN")}`, r.note.trim()]
      .filter(Boolean)
      .join(" · ")
  }));
  const notes = allowed("schedule.read") ? await listNotes(matter.id).catch(() => []) : [];
  const currentMatterMember = session?.user.id
    ? matter.members.find((member) => member.userId === session.user.id)
    : null;
  const canAssociateThisMatter = Boolean(
    allowed("matters.write") && session?.user.id &&
      (matter.ownerId === session.user.id ||
        currentMatterMember)
  );
  const canLeadThisMatter = Boolean(
    allowed("matters.write") && session?.user.id &&
      (matter.ownerId === session.user.id ||
        currentMatterMember?.role === "LEAD" ||
        currentMatterMember?.role === "CO_LEAD")
  );
  const canOwnThisMatter = Boolean(allowed("matters.write") && session?.user.id && matter.ownerId === session.user.id);

  const exportEligible = allowed("matters.export") && allowed("documents.download") &&
    await prisma.matter.count({ where: { id: matter.id, ...matterExportFilter(user) } }) > 0;
  // 仅查询本页已授权且已加载的事项。待承接人不替换当前责任人。
  const procedureStatuses:Record<string,string>={};
  if(allowed("schedule.read")&&matter.tasks.some(t=>t.description?.startsWith("[配套待办:"))){
    const links=await prisma.companionEvidenceLink.findMany({where:{task:{matterId:matter.id},state:{in:["REQUESTED","REVIEW","NOTICE"]}},select:{taskId:true,state:true,evidenceKey:true,task:{select:{completed:true,responsibility:{select:{state:true}}}}}});
    for(const l of links){
      if(l.state==="NOTICE"&&l.task.responsibility?.state!=="CANCELLED")procedureStatuses[l.evidenceKey]=l.task.completed?"付款手续已核验，通知期限另行办结":"已关联缴费手续";
      if(!l.task.completed&&procedureStatuses[l.taskId]!=="待复核")procedureStatuses[l.taskId]=l.state==="REQUESTED"?"已申请用印":l.state==="REVIEW"?"待复核":"已关联缴费通知";
    }
  }
  const nodeOwners: Record<string, { name: string; mine: boolean }> = {};
  const engaged = matter.procedures.filter(p => p.engagement === "ENGAGED");
  if (allowed("schedule.read")) {
    const owners = await prisma.workResponsibility.findMany({
      where: { state: "OPEN", OR: [
        { taskId: { in: matter.tasks.filter(t => !t.completed).map(t => t.id) } },
        { deadlineId: { in: engaged.flatMap(p => p.deadlines.filter(d => !d.completed).map(d => d.id)) } },
        { hearingId: { in: engaged.flatMap(p => p.hearings.map(h => h.id)) } }
      ] },
      select: { taskId: true, deadlineId: true, hearingId: true, assignee: { select: { name: true, id: true } } }
    });
    for (const row of owners) {
      const key = row.taskId ? "task-" + row.taskId : row.deadlineId ? "deadline-" + row.deadlineId : "hearing-" + row.hearingId;
      nodeOwners[key] = { name: row.assignee.name, mine: row.assignee.id === user.id };
    }
  }
  for (const item of preservationCases) {
    for (const target of item.targets) for (const property of target.properties) {
      if (item.owner) nodeOwners["preservation-" + property.id] = { name: item.owner.name, mine: item.owner.id === user.id };
    }
  }
  const preservationCasesForClient = serializeDecimals(preservationCases);

  const contracts = allowed("finance.read") && "ledgerReady" in financeRaw && financeRaw.ledgerReady
      ? await prisma.billing.findMany({
          where: { ...currentContract, matterId: matter.id },
          select: { id: true, title: true, procedureScopes: { select: { procedureId: true, state: true, note: true } } },
          orderBy: { createdAt: "desc" }
        })
      : null;
  return (
    <MatterDetailTabs
      nodeOwners={nodeOwners}
      previewLayout={previewLayout}
      headerExtraActions={<ReadGrants key="read-grants" matterId={route.id} />}
      closureBoard={closureBoard}
      matter={matter}
        finance={finance}
        paidReimbursements={paidReimbursements}
        userOptions={[
          ...userOptions,
          ...matter.members.filter((m) => !userOptions.some((u) => u.id === m.userId)).map((m) => ({ ...m.user, active: false, isTeammate: false }))
        ]}
        documents={documents.map(({sealAsDraft,sealAsStamped,...doc})=>({...doc,sealAttachment:!!(sealAsDraft||sealAsStamped)}))}
        folders={folders}
        templates={templates.map((t) => ({
          ...t,
          category: templateCategorySchema.parse(t.category),
          variables: Array.isArray(t.variables) ? (t.variables as string[]) : []
        }))}
        colleagues={allColleagues.map((c) => ({ id: c.id, name: c.name }))}
        rolePermissions={session.user.rolePermissions}
        currentUserRole={session?.user.role ?? null}
        canAssociateThisMatter={canAssociateThisMatter}
        procedureStatuses={procedureStatuses}
        canVerifyPayment={allowed("finance.read")&&financeRoleAssociatesAnyMatter(user)}
        canPrepareArchive={Boolean(currentMatterMember || matter.ownerId===user.id) && user.role==="CUSTOM" && allowed("archive.prepare") && allowed("documents.read")}
        canLeadThisMatter={canLeadThisMatter}
        canOwnThisMatter={canOwnThisMatter}
        exportEligible={exportEligible}
        contracts={contracts}
        approvals={approvals}
        requestNode={previewLayout && canAssociateThisMatter ? <MyFinanceRequests matterId={matter.id} userId={user.id} invoices={allowed("finance.read")} /> : null}
        sealContracts={sealContracts.map(({requestedById,stampedById,requestedBy,approvalRequest, terminationRequests, ...seal}) => {
          const mine = requestedById === user.id;
          return { ...seal,mine,stampedByMe:stampedById===user.id,requesterName:requestedBy.name, progress: requestProgress("seal", seal.status, mine ? approvalRequest : null, terminationRequests) };
        })}
        expresses={expresses}
        latestArchive={latestArchive}
        customFieldDefs={customFieldDefs}
        preservationCases={preservationCasesForClient}
        notes={notes}
      />
  );
}
