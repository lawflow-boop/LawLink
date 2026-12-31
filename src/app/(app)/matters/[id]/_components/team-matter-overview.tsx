import { missingSummaryFields } from "@/lib/matters/summary-fields";
import { ReadOnlyDossier } from "./dossier-navigation";
import { ProcedureContacts } from "./procedure-contacts";
import { MatterNodesCard } from "./matter-nodes";
import { buildFollowups } from "@/lib/matters/followups";
import { buildMatterNodes, overdueNodeCount } from "@/lib/matters/nodes";
import { ServiceEventsPanel } from "./service-events-panel";
import { requireSession } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { matterReadVisibilityFilter } from "@/lib/permissions";
import { isInlinePreviewable, officePreviewKind } from "@/lib/storage/mime-ext";
import Link from "next/link";
import { ChevronLeft, Eye, FileText, FolderOpen, Shield, UserRound, Users } from "lucide-react";
import type { getMatterById } from "@/server/matters/actions";
import { listNotes } from "@/server/notes/actions";
import {
  matterStatusLabel,
  matterCategoryLabel,
  matterCategoryKind,
  procedureTypeLabel,
  litigationStandingLabel
} from "@/lib/enums";
import { avatarTone, matterStatusTone } from "@/lib/ui/moan-tones";
import { InitialAvatar } from "@/components/patterns/moan";
import { cn, formatDate } from "@/lib/utils";

type Matter = NonNullable<Awaited<ReturnType<typeof getMatterById>>>;
const date = (value: Date | null) => (value ? formatDate(new Date(value)) : "—");

/** 与经办视图共用导航，只读视图不加载财务、审批及私有下载。 */
export async function TeamMatterOverview({
  matter,
  headerActions
}: {
  matter: Matter;
  headerActions?: React.ReactNode;
}) {
  const { user } = await requireSession("personal");
  const notes = hasCustomPermission(user, "schedule.read") ? await listNotes(matter.id) : [];
  const visible = { id: matter.id, ...matterReadVisibilityFilter(user.id, user.role, user.rolePermissions) };
  const documents = hasCustomPermission(user, "documents.read")
    ? await prisma.document.findMany({
        where: { matter: visible, deletedAt: null, isLatest: true },
        select: { id: true, name: true, mimeType: true, createdAt: true }
      })
    : [];
  const cases = await prisma.preservationCase.findMany({
    where: { matter: visible },
    select: {
      court: true,
      rulingNumber: true,
      targets: {
        select: {
          name: true,
          properties: {
            select: {
              id: true,
              propertyType: true,
              propertyDetail: true,
              expiryDate: true,
              amount: true,
              status: true
            }
          }
        }
      }
    }
  });
  const roleText = (role: string) => (role === "LEAD" ? "主办" : role === "CO_LEAD" ? "协办" : "助理");
  const missing = missingSummaryFields(matter);
  const kind = matterCategoryKind(matter.category);
  const ours = matter.parties.filter((p) => p.role === "CLIENT_PARTY");
  const opposing = matter.parties.filter((p) => p.role === "OPPOSING_PARTY");
  const others = matter.parties.filter((p) => p.role !== "CLIENT_PARTY" && p.role !== "OPPOSING_PARTY");
  const claim = matter.claimAmount == null ? null : `¥${Number(matter.claimAmount).toLocaleString("zh-CN")}`;
  const order = { LEAD: 0, CO_LEAD: 1, ASSISTANT: 2 } as const;
  const members = [
    ...(matter.owner && !matter.members.some((m) => m.userId === matter.ownerId)
      ? [
          {
            id: matter.owner.id,
            name: matter.owner.name,
            role: "LEAD" as const,
            roleName: (matter.owner as { roleName?: string }).roleName
          }
        ]
      : []),
    ...matter.members.map((m) => ({
      id: m.userId,
      name: m.user.name,
      role: m.role,
      roleName: m.user.roleName
    }))
  ].sort((a, b) => order[a.role] - order[b.role]);
  const engaged = matter.procedures.filter(p => p.engagement === "ENGAGED");
  const procedures = matter.procedures.map((p) => ({
    id: p.id,
    label: p.customLabel ?? procedureTypeLabel[p.type],
    deadlines: p.deadlines,
    hearings: p.hearings
  }));
  const userName = (id: string) => members.find((m) => m.id === id)?.name ?? null;
  const { open: nodes, settledCount } = buildMatterNodes({
    procedures,
    tasks: matter.tasks,
    preservationCases: cases,
    userName
  });
  const followups = buildFollowups({
    procedures,
    tasks: matter.tasks,
    notes,
    events: matter.timelineEvents.map((event) => ({ ...event, content: null })),
    expresses: [],
    userName
  });
  const overdueCount = overdueNodeCount(nodes);
  const statusBadgeTone = matter.status === "IN_PROGRESS" ? "teal" : matterStatusTone(matter.status);
  const preservationProps = cases.flatMap((item) =>
    item.targets.flatMap((target) =>
      target.properties.map((property) => ({
        id: property.id,
        court: item.court,
        rulingNumber: item.rulingNumber,
        targetName: target.name,
        detail: property.propertyDetail,
        amount: property.amount,
        expiryDate: property.expiryDate
      }))
    )
  );

  function facts(proc?: Matter["procedures"][number]) {
    return (
      <>
        <section className="card dos-party-details" aria-label="当事人">
          <div className="panel-head">
            <div className="panel-title"><UserRound className="ic" />当事人 <span className="mo-count">{matter.parties.length}</span></div>
          </div>
          {matter.parties.length === 0 && <div className="panel-body t-xs t-mute">暂无当事人</div>}
          <div className="dos-vs-body">
            {[...ours, ...opposing, ...others].map(party => {
              const positions = proc?.procedureParties.filter(row => row.partyId === party.id)
                .map(row => litigationStandingLabel[row.standing]) ?? [];
              const role = party.role === "CLIENT_PARTY" ? "委托方" : party.role === "OPPOSING_PARTY" ? "相对方" : "其他当事人";
              return (
                <div key={party.id} className="dos-pb">
                  <strong className="min-w-0 flex-1 break-words">{party.name}</strong>
                  <span className="dos-pb-chip">{role}</span>
                  <span className="dos-pb-st tone-slate">{positions.join("、") ||
                    (engaged.length <= 1 && party.standing ? litigationStandingLabel[party.standing] : "未登记")}</span>
                </div>
              );
            })}
          </div>
        </section>
        <section className="card dos-facts dos-facts-highlight" aria-label="案件信息">
          <div className="panel-head">
            <div className="panel-title"><FileText className="ic" />案件档案</div>
          </div>
          <dl className="dos-kv-list">
            {proc && <div className="dos-kv">
              <dt className="dos-kv-k">{proc.customLabel ?? procedureTypeLabel[proc.type]}</dt>
              <dd className="dos-kv-v">
                {kind === "litigation" && <span className="mono mr-2">{proc.caseNumber || "案号未登记"}</span>}
                {proc.handlingAgency}
                {kind === "litigation" && (
                  <ProcedureContacts procedure={{
                    type: proc.type, presidingJudge: proc.presidingJudge, presidingJudgeContact: proc.presidingJudgeContact,
                    judgeAssistant: proc.judgeAssistant, judgeAssistantContact: proc.judgeAssistantContact
                  }} />
                )}
              </dd>
            </div>}
            <div className="dos-kv">
              <dt className="dos-kv-k">收案登记</dt>
              <dd className="dos-kv-v">{date(matter.intakeDate)} · {matter.registeredBy?.name ?? "登记人未确认"}</dd>
            </div>
          </dl>
        </section>
      </>
    );
  }

  return (
    <div className="mo-matter mo-dossier ds-page">
      <section className="card dos-head" aria-label="案卷头">
        <div className="dos-head-top">
          <div className="min-w-0 flex-1">
            <div className="dos-eyebrow">
              <Link href="/matters" className="ctx-back no-underline">
                <ChevronLeft className="h-3.5 w-3.5" />
                案件列表
              </Link>
              <span className="code">{matter.internalCode}</span>
              {matter.firmCaseNo ? <span className="code">所内 {matter.firmCaseNo}</span> : null}
              <span>
                {[matterCategoryLabel[matter.category], matter.cause?.name ?? matter.causeFreeText]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <h1 className="ctx-title dos-title">{matter.title}</h1>
            <div className="dos-sides">
              <span className="k">委托方</span>
              <span className="v">{ours.map(p => p.name).join("、") || matter.primaryClient?.name || "—"}</span>
              <span className="k">{kind === "litigation" ? "对方" : "主办"}</span>
              <span className="v">{kind === "litigation" ? opposing.map(p => p.name).join("、") || "—" : matter.owner.name}</span>
            </div>
            <div className="ctx-badges">
              <span className={cn("badge", `b-${statusBadgeTone}`)}>
                <span className="bdot" />
                {matterStatusLabel[matter.status]}
              </span>
              {overdueCount > 0 ? (
                <span className="badge b-red">
                  <span className="bdot" />
                  {overdueCount} 项逾期
                </span>
              ) : null}
              <span className="badge b-slate" title="仅可查看获授权的案件详情">
                <Eye className="h-3 w-3" />
                案件只读
              </span>
              {missing.length > 0 && (
                <span className="badge b-amber" title={`待补录：${missing.join("、")}`}>
                  待补录 · {missing.length} 项
                </span>
              )}
              {claim && <span className="badge b-white">{kind === "litigation" ? "标的" : "金额"} <span className="mono">{claim}</span></span>}
              {matter.intakeDate && <span className="badge b-white">收案 <span className="mono">{date(matter.intakeDate)}</span></span>}
            </div>
          </div>
          {headerActions && <div className="ctx-actions">{headerActions}</div>}
        </div>
      </section>
      <ReadOnlyDossier categoryKind={kind} nodes={nodes} hot={overdueCount > 0} followups={followups}
        procedures={engaged.map(proc => ({
          id: proc.id, type: proc.type, customLabel: proc.customLabel, status: proc.status, caseNumber: proc.caseNumber,
          handlingAgency: proc.handlingAgency, presidingJudge: proc.presidingJudge, acceptedAt: proc.acceptedAt, facts: facts(proc)
        }))}
        archive={engaged.length ? null : facts()}
        work={<>
          <MatterNodesCard nodes={nodes} settledCount={settledCount} multiProcedure={procedures.length > 1}>
            {matter.procedures.map((proc) => (
              <ServiceEventsPanel key={proc.id} procedureId={proc.id} canManage={false} embedded />
            ))}
            {preservationProps.length > 0 ? (
              <details className="nd-fold">
                <summary className="nd-fold-sum">
                  <Shield className="h-3.5 w-3.5 text-[var(--t-muted)]" strokeWidth={1.8} />
                  <span>保全台账</span>
                  <span className="mo-count">{cases.length}</span>
                  <span className="nd-fold-hint">{preservationProps.length} 项财产</span>
                </summary>
                <div>
                  {preservationProps.map((p) => (
                    <div key={p.id} className="nd-line">
                      <span className="k">{p.targetName}</span>
                      <span className="v">
                        {[
                          p.detail,
                          p.amount ? `¥${Number(p.amount).toLocaleString("zh-CN")}` : null,
                          p.court,
                          p.rulingNumber
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <span className="r mono t-mute">{date(p.expiryDate)} 到期</span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </MatterNodesCard>

          {documents.length > 0 ? (
            <section className="card" aria-label="卷宗文件">
              <div className="panel-head">
                <div className="panel-title">
                  <FolderOpen className="ic" strokeWidth={1.8} />
                  卷宗文件
                  <span className="mo-count">{documents.length}</span>
                </div>
              </div>
              {documents.map((d) => {
                const preview = officePreviewKind(d.mimeType, d.name)
                  ? "preview"
                  : isInlinePreviewable(d.mimeType)
                    ? "download?inline=1"
                    : null;
                return (
                  <div key={d.id} className="nd-line">
                    <span className="k">卷宗</span>
                    <span className="v">
                      {preview ? (
                        <a target="_blank" rel="noreferrer" title={d.name} href={`/api/documents/${d.id}/${preview}`}>
                          {d.name}
                        </a>
                      ) : (
                        <span title={d.name}>{d.name}（不支持在线预览）</span>
                      )}
                    </span>
                    <span className="r mono t-mute">{date(d.createdAt)}</span>
                  </div>
                );
              })}
            </section>
          ) : null}

        </>}
        team={<>
          <section className="card" aria-label="承办团队">
            <div className="rail-sec-head">
              <Users className="h-[15px] w-[15px] text-[var(--t-muted)]" strokeWidth={1.8} />
              承办团队
            </div>
            {members.length === 0 ? (
              <div className="panel-body t-xs t-mute">暂无团队成员</div>
            ) : (
              members.map((m) => (
                <div key={`${m.id}-${m.role}`} className="member">
                  <InitialAvatar name={m.name} tone={avatarTone(m.name)} />
                  <div className="min-w-0">
                    <div className="n truncate">{m.name}</div>
                    <div className="r truncate">{m.roleName ?? "—"}</div>
                  </div>
                  <span className={cn("badge role-tag", m.role === "LEAD" ? "b-teal" : "b-slate")} style={{ fontSize: 10 }}>
                    {roleText(m.role)}
                  </span>
                </div>
              ))
            )}
          </section>

          <p className="t-xs t-mute px-1">案件只读视图：财务、文件下载和业务操作按案件经办权限开放。</p>
        </>}
      />
    </div>
  );
}
