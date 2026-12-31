import {hasCustomPermission} from "@/lib/roles/catalog";
import {readWaiverGate, readWaiverViews, waiverHitView, type ConflictWaiverView} from "@/server/conflicts/waiver-core";
import {isConflictReviewer, readSignBlock} from "@/server/conflicts/waiver-authority";
import {getWorkBoard} from "@/server/reminders/work-actions";
import {WorkResponsibilityPanel} from "@/components/matters/work-responsibility-panel";
import { intakeGaps } from "@/server/intakes/schemas";
import {intakeSubjectFingerprint, intakeWorkflowReady} from "@/server/intakes/workflow";
import {readIntakeRounds} from "@/server/intakes/revision-history";
import {RevisionHistory} from "./_components/revision-history";
import {RevisionControls} from "./_components/revision-controls";
import { buildIntakeConflictQueries } from "@/lib/approvals/intake-detail";
import { canApproveItem } from "@/lib/approvals/service";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Users, AlertTriangle } from "lucide-react";
import { getIntakeById } from "@/server/intakes/actions";
import { getSession } from "@/lib/auth/session";
import { matterReadVisibilityFilter } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { decryptIdNumber } from "@/lib/clients/id-number-crypto";
import { FieldGrid, FieldItem, PageHeader, Panel } from "@/components/patterns/moan";
import {
  matterCategoryLabel,
  intakeStatusLabel,
  clientTypeLabel
} from "@/lib/enums";
import { ConflictSection } from "./_components/conflict-section";
import { IntakeActions } from "./_components/intake-actions";
import { matterHref } from "@/lib/matters/route";
import { formatDate } from "@/lib/utils";

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function IntakeDetailPage({ params }: PageProps) {
  const { id } = await params;
  // 无权查看或不存在统一按 404 处理，不把服务端错误暴露为运行时异常
  const [intake, session] = await Promise.all([getIntakeById(id).catch(() => null), getSession()]);
  if (!intake) notFound();
  if (intake.teamReadOnly) return (
    <div className="space-y-4">
      <PageHeader
        className="!mb-0"
        back={{ href: "/matters?tab=intake", label: "返回收案列表" }}
        title={intake.title}
        sub={<>团队查看 · 收案信息 · <span className="badge b-white">{intakeStatusLabel[intake.status]}</span></>}
      />
      <Panel title="收案信息">
        <FieldGrid cols={3}>
          <FieldItem label="主办律师">{intake.ownerUser?.name ?? "尚未指定"}</FieldItem>
          <FieldItem label="客户">{intake.client?.name ?? "未填写"}</FieldItem>
          <FieldItem label="收案时间" mono>{formatDate(new Date(intake.receivedAt))}</FieldItem>
          <FieldItem label="案由">{intake.cause?.name ?? intake.causeFreeText ?? "未填写"}</FieldItem>
          <FieldItem label="办理机构">{intake.firstAgency ?? "未填写"}</FieldItem>
          <FieldItem label="当事人">{intake.parties.map((party) => party.name).join("、") || "未填写"}</FieldItem>
          {intake.description ? <FieldItem label="描述" wide><span className="whitespace-pre-wrap">{intake.description}</span></FieldItem> : null}
        </FieldGrid>
      </Panel>
      <p className="t-xs t-mute">审批、修改、财务和材料下载按原有权限开放。</p>
    </div>
  );

  const workflowEnabled=await intakeWorkflowReady(prisma);
  const rounds=await readIntakeRounds(prisma,id,!!session&&hasCustomPermission(session.user,"finance.read"));
  const isEditor=session?.user.id===intake.createdById||session?.user.id===intake.ownerUserId;
  // 首轮草稿可从创建记录提示原输入，提交人须确认。送审、转案均只认轮次快照。
  const creation = isEditor && !rounds.length && intake.status === "INTAKE"
    ? await prisma.auditLog.findFirst({
        where: { action: "INTAKE_CREATE", targetType: "Intake", targetId: id }, select: { detail: true }
      }) : null;
  const hint = (creation?.detail as { firmCaseNo?: string } | null)?.firmCaseNo;
  const suggestedNumber = rounds[0]?.firmCaseNo || (typeof hint === "string" ? hint : "");
  const opposing = intake.parties.filter((p) => p.role === "OPPOSING_PARTY");
  const thirdParty = intake.parties.filter((p) => p.role === "THIRD_PARTY");
  const latestCheckRaw = intake.conflictChecks[0] ?? null;
  const createdBy = await prisma.user.findUnique({
    where: { id: intake.createdById },
    select: { id: true, name: true }
  });

  // 拉每条 hit 对应的 Matter 详情（编号 / 名 / 案由 / 主办 / 当事人角色）
  let latestCheck: Parameters<typeof ConflictSection>[0]["latestCheck"] = null;
  if (latestCheckRaw) {
    const matterIds = Array.from(
      new Set(
        latestCheckRaw.hits.filter((h) => h.targetType === "Matter").map((h) => h.targetId)
      )
    );
    const matters = session && matterIds.length
      ? await prisma.matter.findMany({
          where: { ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions), id: { in: matterIds }, teamAccessRestricted: false },
          select: {
            id: true,
            internalCode: true,
            title: true,
            category: true,
            status: true,
            intakeDate: true,
            cause: { select: { name: true } },
            causeFreeText: true,
            owner: { select: { name: true } },
            parties: { select: { name: true, idNumber: true, role: true, standing: true } }
          }
        })
      : [];
    const matterById = new Map(matters.map((m) => [m.id, m]));

    const hitsWithMatter = latestCheckRaw.hits.map((h) => {
      const m = matterById.get(h.targetId);
      const canViewMatter = Boolean(m);
      const matchedParty = m?.parties.find(
        (p) =>
          (h.matchedField === "name" && p.name === h.matchedValue) ||
          (h.matchedField === "idNumber" && p.idNumber === h.matchedValue)
      );
      return {
        id: h.id,
        hitType: h.hitType,
        targetType: h.targetType,
        targetId: canViewMatter ? h.targetId : "",
        matchedName: h.matchedName,
        matchedField: h.matchedField,
        matchedValue: h.matchedValue,
        matchedRatio: h.matchedRatio,
        severity: h.severity,
        reason: h.reason,
        matter: m
          ? {
              id: canViewMatter ? m.id : "",
              code: m.internalCode,
              title: m.title,
              category: m.category,
              status: m.status,
              intakeDate: m.intakeDate,
              canViewMatter,
              causeText: m.cause?.name ?? m.causeFreeText ?? null,
              ownerName: m.owner?.name ?? null,
              partyRole: matchedParty?.role ?? null,
              partyStanding: matchedParty?.standing ?? null
            }
          : null
      };
    });

    // 兼容 V1 旧数据：queryPayload 没有 sameNameClients / idMatchedClients / 所内提示
    const payload = (latestCheckRaw.queryPayload ?? {}) as {
      sameNameClients?: { clientId: string; name: string }[];
      idMatchedClients?: { clientId: string; name: string; idNumber: string }[];
      clientOwnershipNotes?: { clientName: string; matchedField: "name" | "idNumber"; ownerNames: string[]; note: string }[];
      firmMemberNotes?: { memberName: string; matchedField: "name" | "idNumber"; queryRole: string; note: string }[];
    };

    latestCheck = {
      id: latestCheckRaw.id,
      conclusion: latestCheckRaw.conclusion,
      hits: hitsWithMatter,
      withdrawnHitCount:latestCheckRaw.withdrawnHitCount,
      decidedBy: latestCheckRaw.decidedBy,
      decidedAt: latestCheckRaw.decidedAt,
      note: latestCheckRaw.note,
      checkedAt: latestCheckRaw.checkedAt,
      sameNameClients: payload.sameNameClients ?? [],
      idMatchedClients: payload.idMatchedClients ?? [],
      clientOwnershipNotes: payload.clientOwnershipNotes ?? [],
      firmMemberNotes: payload.firmMemberNotes ?? []
    };
  }

  // 冲突放行复核（2026-12-24）：门禁状态、当前用户签核资格（须具复核资格且非本案承办人；超级管理员可自签）、可选本案附件
  let canWaive = false;
  let selfSign = false;
  let cannotSignReason: string | null = null;
  let waivers: ConflictWaiverView[] = [];
  let waiverDocuments: { id: string; name: string }[] = [];
  let waiverGate: Awaited<ReturnType<typeof readWaiverGate>> | null = null;
  if (latestCheck) {
    [waivers, waiverGate] = await Promise.all([readWaiverViews(prisma, latestCheck.id), readWaiverGate(prisma, latestCheck.id)]);
    waiverDocuments = await prisma.document.findMany({
      where: { intakeId: id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true }
    });
    if (session && (await isConflictReviewer(prisma, session.user.id))) {
      // 取消自签（超级管理员除外）：本收案的承办人（主办、共同承办、登记人）不能自行签核；超级管理员可自签并留痕
      const sign = await readSignBlock(prisma, session.user.id, { intakeId: id });
      canWaive = !sign.blocked;
      selfSign = sign.selfSign;
      cannotSignReason = sign.blocked ? "你是本收案的承办人，不能自行签核利益冲突放行；请由律所其他指定的冲突放行复核人处理。" : null;
    }
  }

  const queries = buildIntakeConflictQueries(intake, decryptIdNumber);
  const gaps = intakeGaps({ ...intake, clientId: null, clientName: intake.client?.deletedAt ? null : intake.client?.name });
  delete gaps.firmCaseNo; // 送审时在详情页填写，按当前输入单独校验。
  const conflictHint = !latestCheckRaw ? "请先运行正式冲突检索"
    : latestCheckRaw.subjectFingerprint !== intakeSubjectFingerprint(intake, queries) ? "主体或代理范围已变化，请重新检索"
    : latestCheckRaw.conclusion !== "DIFFERENT" ? "请复核冲突检索结果并作出结论"
    : waiverGate && !waiverGate.satisfied ? "请核对利益冲突放行手续" : "";

  const pendingApproval = intake.status === "PENDING_CONFIRMATION";
  const statusTone = intake.status === "CONVERTED" ? "b-teal" : intake.status === "DECLINED" ? "b-red" : "b-amber";

  return (
    <div className="space-y-4">
      <PageHeader
        className="!mb-0"
        back={{ href: "/matters?tab=intake", label: "返回收案列表" }}
        title={intake.title}
        sub={
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="badge b-white">{matterCategoryLabel[intake.category]}</span>
            <span className={`badge ${statusTone}`}><span className="bdot" />{intake.status === "INTAKE" ? "草稿 · 未送审" : intakeStatusLabel[intake.status]}</span>
            {intake.matter ? (
              <Link href={matterHref(intake.matter)} className="badge b-teal">已转为案件 {intake.matter.internalCode} →</Link>
            ) : null}
          </span>
        }
        actions={
          pendingApproval ? (
            <IntakeActions intakeId={intake.id} canApprove={!!session?.user && await canApproveItem(session.user.id, "INTAKE_APPROVE", intake.id)} requester={session?.user.id === intake.createdById} />
          ) : null
        }
      />

      {intake.declinedReason ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-[var(--red-line)] bg-[var(--red-bg)] px-3.5 py-3 text-[12.5px]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--red)]" />
          <div><b className="text-[var(--red)]">{intake.status==="DECLINED"?"不接案原因":"补正说明"}</b><div className="mt-0.5 text-[var(--t-secondary)]">{intake.declinedReason}</div></div>
        </div>
      ) : null}

      {workflowEnabled && isEditor && (
        <RevisionControls suggestedNumber={suggestedNumber} id={id} status={intake.status}
          gaps={Object.values(gaps)} conflictHint={conflictHint}
          attachments={intake.documents.map(({ id, name }) => ({ id, name }))} />
      )}
      <WorkResponsibilityPanel data={await getWorkBoard({intakeId:id})} intakeId={id}/>
      <RevisionHistory rounds={rounds}/>
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Panel title="收案信息">
            <FieldGrid cols={3}>
              <FieldItem label="案由">{intake.cause?.name ?? intake.causeFreeText ?? "—"}</FieldItem>
              <FieldItem label="发起人">{createdBy?.name ?? "—"}</FieldItem>
              <FieldItem label="主办律师">{intake.ownerUser?.name ?? "—"}</FieldItem>
              <FieldItem label="客户">
                {intake.client ? <Link href={`/clients/${intake.client.id}`} className="text-[var(--teal-deep)] hover:underline">{intake.client.name}</Link> : "—"}
              </FieldItem>
              <FieldItem label="收案日期" mono>{formatDate(new Date(intake.receivedAt))}</FieldItem>
              <FieldItem label="办理机构">{intake.firstAgency ?? "—"}</FieldItem>
              {intake.description ? <FieldItem label="描述" wide><span className="whitespace-pre-wrap">{intake.description}</span></FieldItem> : null}
            </FieldGrid>
          </Panel>

          <div id="intake-conflict" className="scroll-mt-20">
          <ConflictSection
            key={latestCheck?.id ?? "none"}
            intakeId={intake.id}
            queries={queries}
            latestCheck={latestCheck}
            canRunCheck={isEditor && (!workflowEnabled || ["INTAKE","NEEDS_REVISION"].includes(intake.status))}
            // 送审后结论已冻结（服务端只允许 INTAKE / NEEDS_REVISION 改结论），待审批期间不显示结论按钮
            canEditConclusion={isEditor && (!workflowEnabled || ["INTAKE","NEEDS_REVISION"].includes(intake.status))}
            canUploadWaiver={!!session && isEditor && ["INTAKE","NEEDS_REVISION"].includes(intake.status) && hasCustomPermission(session.user,"documents.write")}
            canWaive={canWaive}
            selfSign={selfSign}
            cannotSignReason={cannotSignReason}
            waivers={waivers}
            waiverDocuments={waiverDocuments}
            waiverGate={waiverGate && {
              hits: waiverGate.hits.map(waiverHitView),
              pending: waiverGate.pending.map(waiverHitView),
              satisfied: waiverGate.satisfied
            }}
          />
          </div>
        </div>

        <Panel title="当事人" icon={Users} count={intake.parties.filter(p=>p.role!=="CLIENT_PARTY").length + (intake.client ? 1 : intake.parties.filter(p=>p.role==="CLIENT_PARTY").length)} className="xl:sticky xl:top-[68px]">
          <div className="divide-y divide-[var(--bd-hair)]">
            <PartyGroup title="客户 / 委托方" tone="teal">
              {intake.client ? <PartyCard name={intake.client.name} sub={clientTypeLabel[intake.client.type]} href={`/clients/${intake.client.id}`} /> : intake.parties.some(p=>p.role==="CLIENT_PARTY") ? intake.parties.filter(p=>p.role==="CLIENT_PARTY").map(p=><PartyCard key={p.id} name={p.name} sub={p.idNumber||p.enterpriseSocialCode||undefined}/>) : <Empty />}
            </PartyGroup>
            <PartyGroup title="相对方" tone="amber">
              {opposing.length === 0 ? <Empty /> : opposing.map((p) => <PartyCard key={p.id} name={p.name} sub={p.idNumber || undefined} />)}
            </PartyGroup>
            <PartyGroup title="第三人" tone="violet">
              {thirdParty.length === 0 ? <Empty /> : thirdParty.map((p) => <PartyCard key={p.id} name={p.name} sub={p.idNumber || undefined} />)}
            </PartyGroup>
          </div>
        </Panel>
      </div>
    </div>
  );
}

function PartyGroup({ title, tone, children }: { title: string; tone: "teal" | "amber" | "violet"; children: React.ReactNode }) {
  return (
    <div className="py-2.5 first:pt-0 last:pb-0">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className={`dot dot-${tone}`} />
        <span className="t-xs t-mute" style={{ fontWeight: 600 }}>{title}</span>
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function PartyCard({ name, sub, href }: { name: string; sub?: string; href?: string }) {
  const inner = (
    <div className="rounded-[7px] px-2 py-1.5 -mx-2 transition-colors hover:bg-[var(--bg-hover)]">
      <div className="truncate text-[13px] font-medium">{name}</div>
      {sub ? <div className="mt-0.5 font-mono text-[11px] text-[var(--t-muted)]">{sub}</div> : null}
    </div>
  );
  return href ? <Link href={href} className="block">{inner}</Link> : inner;
}

function Empty() {
  return <div className="px-2 py-1 text-[11px] text-[var(--t-faint)]">—</div>;
}
