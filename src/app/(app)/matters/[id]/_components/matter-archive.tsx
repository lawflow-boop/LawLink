"use client";

/** 案件信息与当事人随当前程序联动，承办团队常驻侧栏。 */
import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowUpRight, Building2, ChevronDown, Copy, FileText, Pencil, UserRound, Users, Wallet } from "lucide-react";
import { FieldGrid, FieldItem, InitialAvatar } from "@/components/patterns/moan";
import { normalizeOrgName } from "@/lib/conflicts/name-normalize";
import { avatarTone } from "@/lib/ui/moan-tones";
import {
  barFilingLabel,
  feeTypeLabel,
  litigationStandingLabel,
  matterCategoryKind,
  matterCategoryLabel,
  partyTypeLabel,
  procedureTypeLabel
} from "@/lib/enums";
import { clientIdTypeLabel } from "@/lib/clients/person-id";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { RelatedMattersField } from "./related-matters-field";
import { ARBITRATION_TYPES, PROCEDURE_OUTCOME_LABEL, contactRoleLabels } from "./info-panel";
import type { FieldDef } from "./custom-fields-panel";
import type { FinancePayload, MatterPayload } from "./matter-detail-tabs";

type Procedure = MatterPayload["procedures"][number];
type PartyRow = MatterPayload["parties"][number];

const ROLE_LABEL: Record<string, string> = {
  CLIENT_PARTY: "委托方",
  OPPOSING_PARTY: "对方当事人",
  THIRD_PARTY: "第三人",
  CO_LITIGANT: "共同诉讼人",
  AGENT: "代理人",
  WITNESS: "证人",
  OTHER: "其他参与人"
};

const dash = (v: string | null | undefined) => v?.trim() || null;

const CLAIMANT_STANDINGS = [
  "PLAINTIFF",
  "JOINT_PLAINTIFF",
  "APPELLANT",
  "RETRIAL_APPLICANT",
  "ENFORCEMENT_APPLICANT",
  "ARBITRATION_CLAIMANT",
  "ADMIN_RECONSIDERATION_APPLICANT",
  "ADMIN_PLAINTIFF"
];
const RESPONDENT_STANDINGS = [
  "DEFENDANT",
  "JOINT_DEFENDANT",
  "APPELLEE",
  "RETRIAL_RESPONDENT",
  "EXECUTED_PERSON",
  "ARBITRATION_RESPONDENT",
  "ADMIN_RECONSIDERATION_RESPONDENT",
  "ADMIN_DEFENDANT"
];

function standingTone(standing: string | null) {
  if (!standing) return "slate";
  if (CLAIMANT_STANDINGS.includes(standing)) return "teal";
  if (RESPONDENT_STANDINGS.includes(standing)) return "amber";
  if (standing === "THIRD_PARTY") return "violet";
  return "green";
}

function KvRow({
  label,
  mono,
  muted,
  children
}: {
  label: string;
  mono?: boolean;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="dos-kv">
      <dt className="dos-kv-k">{label}</dt>
      <dd className={cn("dos-kv-v", mono && "mono", muted && "t-mute font-normal")}>{children}</dd>
    </div>
  );
}

function ClampText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > 96 || text.split("\n").length > 3;
  return (
    <div className="min-w-0">
      <div className={cn("whitespace-pre-wrap text-[12.5px] leading-[1.55]", !expanded && isLong && "dos-clamp-3")}>
        {text}
      </div>
      {isLong ? (
        <button type="button" className="link-inline mt-0.5 text-[11.5px]" onClick={() => setExpanded((v) => !v)}>
          {expanded ? "收起" : "展开全文"}
        </button>
      ) : null}
    </div>
  );
}

/** 匹配当事人是否对应本案关联客户，命中时提供跳往 /clients/[id] 的详情链接 */
function resolvePartyClientHref(party: PartyRow, matter: MatterPayload): string | null {
  if (party.id.startsWith("client:")) return `/clients/${party.id.slice(7)}`;
  const linked = [
    ...(matter.primaryClient ? [matter.primaryClient] : []),
    ...(matter.clientLinks?.map((l) => l.client) ?? [])
  ];
  if (!linked.length) return null;
  const stripDemo = (s: string) => s.replace(/^演示\s*[·•.]\s*/, "").trim();
  const candidates = [
    party.name,
    party.enterpriseName ?? "",
    ...(party.formerNames ?? [])
  ]
    .map((n) => n.trim())
    .filter(Boolean);
  const normCandidates = new Set(candidates.flatMap((n) => [normalizeOrgName(n), normalizeOrgName(stripDemo(n))]).filter(Boolean));
  for (const client of linked) {
    const clientNames = [client.name, ...(client.formerNames ?? [])].filter(Boolean);
    for (const cnName of clientNames) {
      if (
        normCandidates.has(normalizeOrgName(cnName)) ||
        normCandidates.has(normalizeOrgName(stripDemo(cnName)))
      ) {
        return `/clients/${client.id}`;
      }
    }
  }
  return null;
}

/** 当事人行：支持关联客户跳转与默认折叠的「联系人 / 联系方式 / 地址」固定槽位 */
function PartyBlock({
  party,
  standings,
  clientHref,
  compact,
  canEdit,
  onEdit
}: {
  compact: boolean;
  party: PartyRow;
  standings: string[];
  clientHref: string | null;
  canEdit?: boolean;
  onEdit?: () => void;
}) {
  const [contactOpen, setContactOpen] = useState(false);
  const isOrg = party.partyType !== "NATURAL_PERSON";
  const idValue = isOrg ? party.enterpriseSocialCode : party.idNumber;
  const idLabel = isOrg ? "信用代码" : party.idType && party.idType !== "ID_CARD" ? clientIdTypeLabel[party.idType] : "身份证";
  const primary = standings[0] ?? null;
  const contactName = dash(party.contactName);
  const phone = dash(party.phone);
  const address = dash(party.address);
  const noteText = dash(party.notes);
  const hasAnyContact = Boolean(contactName || phone || address || noteText);
  const contactSummary = [
    contactName ? `联系人 ${contactName}` : "",
    phone ?? "",
    address ?? ""
  ].filter(Boolean);
  const Icon = isOrg ? Building2 : UserRound;
  const positions = (
    <div className="dos-pb-standing">
      {standings.length ? (
        standings.map((s) => (
          <span key={s} className={cn("dos-pb-st", `tone-${standingTone(s)}`)}>
            {litigationStandingLabel[s as keyof typeof litigationStandingLabel] ?? s}
          </span>
        ))
      ) : (
        <span className="dos-pb-st tone-slate">未登记</span>
      )}
    </div>
  );
  const identityParts = [
    idValue ? `${idLabel} ${idValue}` : null,
    isOrg && party.legalRep ? `法代 ${party.legalRep}` : null,
    isOrg && party.enterpriseName && party.enterpriseName !== party.name ? `工商名 ${party.enterpriseName}` : null,
    isOrg && party.formerNames?.length ? `曾用名 ${party.formerNames.join("、")}` : null
  ].filter(Boolean);

  return (
    <div className="dos-pb" title={[party.name, ...contactSummary, noteText ? `备注：${noteText}` : ""].filter(Boolean).join("\n")}>
      {compact ? <Icon className="preview-party-icon" aria-hidden /> : (
        <span className={cn("dos-pb-av", `tone-${standingTone(primary)}`)}>{party.name.trim().charAt(0) || "—"}</span>
      )}
      <div className="min-w-0 flex-1">
        <div className="dos-pb-top">
          {clientHref ? (
            <Link href={clientHref} className="dos-pb-name dos-pb-client-link" title="跳转查看客户档案">
              {party.name || "—"}
            </Link>
          ) : (
            <span className="dos-pb-name">{party.name || "—"}</span>
          )}
          {compact && positions}
          {clientHref ? (
            <Link href={clientHref} className="dos-pb-client-tag">
              客户档案<ArrowUpRight className="h-3 w-3" aria-hidden />
            </Link>
          ) : null}
          <span className="dos-pb-chip">{partyTypeLabel[party.partyType]}</span>
          {!standings.some((st) => litigationStandingLabel[st as keyof typeof litigationStandingLabel] === ROLE_LABEL[party.role]) ? (
            <span className="dos-pb-chip">{ROLE_LABEL[party.role] ?? "当事人"}</span>
          ) : null}
          {!compact && <span className="ml-auto">{positions}</span>}
        </div>

        {compact ? (
          <>
            {identityParts.length ? <div className="dos-pb-sub">{identityParts.join(" · ")}</div> : null}
            {contactSummary.length ? <div className="dos-pb-sub">{contactSummary.join(" · ")}</div> : null}
            {noteText ? <div className="dos-pb-sub">备注：{noteText}</div> : null}
          </>
        ) : (
          <>
            <div className="dos-pb-meta-row">
              <span className="dos-pb-sub !mt-0 min-w-0 flex-1">
                {identityParts.length ? identityParts.join(" · ") : "证件信息未登记"}
              </span>
              <button
                type="button"
                className={cn("dos-pb-toggle", !hasAnyContact && "is-empty")}
                aria-expanded={contactOpen}
                onClick={() => setContactOpen((v) => !v)}
              >
                {hasAnyContact ? "联系与地址" : "联系与地址（待补）"} {contactOpen ? "▾" : "▸"}
              </button>
            </div>
            {contactOpen ? (
              <dl className="dos-pb-drawer">
                <dt>联系人</dt>
                <dd className={cn(!contactName && "is-empty")}>{contactName ?? "未登记"}</dd>
                <dt>联系方式</dt>
                <dd className={cn(!phone && "is-empty", phone && "font-mono")}>
                  {phone ? (
                    <span className="inline-flex items-center gap-1">
                      {phone}
                      <CopyValue label={`${party.name}电话`} value={phone} />
                    </span>
                  ) : (
                    "未登记"
                  )}
                </dd>
                <dt>地址</dt>
                <dd className={cn(!address && "is-empty")}>
                  {address ? (
                    <span className="inline-flex items-baseline gap-1">
                      <span>{address}</span>
                      <CopyValue label={`${party.name}地址`} value={address} />
                    </span>
                  ) : (
                    "未登记"
                  )}
                </dd>
                {noteText ? (
                  <>
                    <dt>备注</dt>
                    <dd>{noteText}</dd>
                  </>
                ) : null}
                {!hasAnyContact && canEdit && onEdit ? (
                  <>
                    <dt />
                    <dd>
                      <button type="button" className="link-inline text-[11.5px]" onClick={onEdit}>
                        编辑补录联系信息 →
                      </button>
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function CopyValue({ label, value }: { label: string; value: string }) {
  return <button type="button" className="ds-copy" aria-label={"复制" + label} title={"复制" + label}
    onClick={async () => {
      try { await navigator.clipboard.writeText(value); toast.success("已复制" + label); }
      catch { toast.error("复制失败，请选中文字手动复制"); }
    }}><Copy aria-hidden /></button>;
}

export function MatterArchive({
  primary = false,
  matter,
  currentProcedure,
  parties,
  customFieldDefs,
  customValues,
  canEdit,
  canManageRelated,
  onEdit
}: {
  primary?: boolean;
  finance?: FinancePayload;
  onFinance?: () => void;
  matter: MatterPayload;
  currentProcedure: Procedure | null;
  parties: PartyRow[];
  customFieldDefs: FieldDef[];
  customValues: Record<string, string>;
  canEdit: boolean;
  canManageRelated: boolean;
  onEdit: () => void;
}) {
  const kind = matterCategoryKind(matter.category);
  const isCriminal = matter.category === "CRIMINAL";
  const isArbitration = Boolean(currentProcedure && ARBITRATION_TYPES.includes(currentProcedure.type));
  const contactLabels = contactRoleLabels(currentProcedure?.type);
  const related = [
    ...matter.linksFrom.map((l) => ({ ...l.relatedMatter, relation: l.relation })),
    ...matter.linksTo.map((l) => ({ ...l.matter, relation: l.relation }))
  ].filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i);
  const money = (v: number | null | undefined) => (v != null && v > 0 ? formatCurrency(v) : null);
  // 多程序案件的案级地位不能代替当前程序的登记。
  const useCaseStanding = !currentProcedure || matter.procedures.filter(p => p.engagement === "ENGAGED").length <= 1;
  const standing = currentProcedure?.ourStanding ?? (useCaseStanding ? matter.ourStanding : null);
  const outcome =
    currentProcedure?.outcomeNote?.trim() ||
    (currentProcedure?.outcome ? PROCEDURE_OUTCOME_LABEL[currentProcedure.outcome] : "");
  const procLabel = currentProcedure ? currentProcedure.customLabel ?? procedureTypeLabel[currentProcedure.type] : null;
  const causeOrType =
    kind === "litigation"
      ? dash(matter.cause?.name ?? matter.causeFreeText)
      : dash(kind === "counsel" ? matter.counselType : matter.businessType);

  const editBtn = canEdit ? (
    <button type="button" className={primary ? "link border-0 bg-transparent p-0" : "btn btn-ghost btn-sm"} onClick={onEdit}>
      {!primary && <Pencil />}编辑
    </button>
  ) : null;

  const normalize = (st: string) =>
    st === "JOINT_PLAINTIFF" ? "PLAINTIFF" : st === "JOINT_DEFENDANT" ? "DEFENDANT" : st;
  const standingsOf = (party: PartyRow) => {
    const rows =
      currentProcedure?.procedureParties
        .filter((pp) => pp.partyId === party.id)
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((pp) => normalize(pp.standing)) ?? [];
    if (rows.length) return [...new Set(rows)];
    return useCaseStanding && party.standing ? [normalize(party.standing)] : [];
  };

  const ours = parties
    .filter((p) => p.role === "CLIENT_PARTY" || p.role === "CO_LITIGANT")
    .sort((a, b) => a.ordinal - b.ordinal);
  const opposing = parties.filter((p) => p.role === "OPPOSING_PARTY").sort((a, b) => a.ordinal - b.ordinal);
  const others = parties.filter((p) => !ours.includes(p) && !opposing.includes(p)).sort((a, b) => a.ordinal - b.ordinal);
  const partyCard = (p: PartyRow) => (
    <PartyBlock
      key={p.id}
      party={p}
      compact={primary}
      standings={standingsOf(p)}
      clientHref={resolvePartyClientHref(p, matter)}
      canEdit={canEdit}
      onEdit={onEdit}
    />
  );

  const hasCounterclaim = Boolean(
    matter.intake?.counterclaim ||
    (matter as { counterclaimAsPlaintiff?: boolean }).counterclaimAsPlaintiff ||
    (matter as { counterclaimAsDefendant?: boolean }).counterclaimAsDefendant
  );

  const standingTags = [
    standing ? litigationStandingLabel[standing] : null,
    hasCounterclaim ? (isArbitration ? "已提反请求" : "已提反诉") : null,
    matter.barFiling && matter.barFiling !== "NONE" ? barFilingLabel[matter.barFiling] : null
  ].filter(Boolean);

  const intakeRecorder = [
    matter.intakeDate ? formatDate(matter.intakeDate) : matter.intake?.receivedAt ? formatDate(matter.intake.receivedAt) : null,
    matter.intake?.createdBy?.name ?? matter.owner?.name
  ]
    .filter(Boolean)
    .join(" · ");
  const intakeContact = [matter.intake?.contactName, matter.intake?.contactPhone].filter(Boolean).join(" · ");

  const partyRows = (
    <div className="dos-vs-body">
      {ours.length > 0 && <div className="dos-vs-side">{ours.map(partyCard)}</div>}
      {opposing.length > 0 && <div className="dos-vs-side dos-opposing">{opposing.map(partyCard)}</div>}
      {others.length > 0 && <div className="dos-vs-others">{others.map(partyCard)}</div>}
      {!parties.length && <p className="nd-empty">暂无当事人</p>}
    </div>
  );

  const procedureProgress = currentProcedure && [
    currentProcedure.acceptedAt ? `开始 ${formatDate(currentProcedure.acceptedAt)}` : null,
    currentProcedure.concludedAt ? `完成 ${formatDate(currentProcedure.concludedAt)}` : null,
    outcome
  ].filter(Boolean).join(" · ");

  if (!primary) {
    return (
      <>
        <section className="card dos-facts dos-facts-highlight" aria-label="案件信息" data-proc={currentProcedure?.id ?? "none"}>
          <div className="panel-head">
            <div className="panel-title">
              <FileText className="ic" />
              案件档案
              {procLabel && <span className="badge b-teal">{procLabel}</span>}
            </div>
            {editBtn}
          </div>

          <dl className="dos-kv-list">
            {kind === "litigation" && currentProcedure ? (
              <>
                <KvRow label="案号" mono muted={!dash(currentProcedure.caseNumber)}>
                  {dash(currentProcedure.caseNumber) ? (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <span>{currentProcedure.caseNumber}</span>
                      <CopyValue label="案号" value={currentProcedure.caseNumber!} />
                    </span>
                  ) : (
                    "未登记"
                  )}
                </KvRow>
                <KvRow
                  label={isArbitration ? "仲裁机构" : isCriminal ? "办案机关" : "受理机构"}
                  muted={!dash(currentProcedure.handlingAgency)}
                >
                  {dash(currentProcedure.handlingAgency) ?? "未登记"}
                </KvRow>
                {dash(currentProcedure.jurisdiction) ? (
                  <KvRow label="管辖地">{currentProcedure.jurisdiction}</KvRow>
                ) : null}
                <KvRow
                  label={isArbitration ? "受理时间" : "立案时间"}
                  mono
                  muted={!currentProcedure.acceptedAt}
                >
                  {currentProcedure.acceptedAt ? formatDate(currentProcedure.acceptedAt) : "未登记"}
                </KvRow>
                {([
                  { label: contactLabels.lead, name: dash(currentProcedure.presidingJudge), phone: dash(currentProcedure.presidingJudgeContact) },
                  { label: contactLabels.assistant, name: dash(currentProcedure.judgeAssistant), phone: dash(currentProcedure.judgeAssistantContact) }
                ] as const).map(({ label, name, phone }) => (
                  <KvRow key={label} label={label} muted={!name && !phone}>
                    {name || phone ? (
                      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>{name ?? "姓名待补"}</span>
                        {phone ? (
                          <span className="ds-phone-chip">
                            {phone}
                            <CopyValue label={label + "电话"} value={phone} />
                          </span>
                        ) : (
                          <span className="t-xs t-mute font-normal">电话未登记</span>
                        )}
                      </span>
                    ) : (
                      "未登记"
                    )}
                  </KvRow>
                ))}
                {dash(currentProcedure.panel) ? (
                  <KvRow label={isArbitration ? "仲裁庭" : "合议庭"}>{currentProcedure.panel}</KvRow>
                ) : null}
                {currentProcedure.concludedAt || outcome ? (
                  <KvRow label={isCriminal ? "处理结果" : "结案结果"}>
                    {[currentProcedure.concludedAt ? formatDate(currentProcedure.concludedAt) : null, outcome]
                      .filter(Boolean)
                      .join(" · ")}
                  </KvRow>
                ) : null}
              </>
            ) : (
              <>
                <KvRow label={kind === "counsel" ? "顾问类型" : "业务类型"}>
                  {[matterCategoryLabel[matter.category], causeOrType].filter(Boolean).join(" · ")}
                </KvRow>
                <KvRow
                  label={kind === "counsel" ? "顾问期限" : "服务期间"}
                  mono
                  muted={!matter.serviceStart && !matter.serviceEnd}
                >
                  {matter.serviceStart || matter.serviceEnd
                    ? `${matter.serviceStart ? formatDate(matter.serviceStart) : "—"} ~ ${matter.serviceEnd ? formatDate(matter.serviceEnd) : "—"}`
                    : "未登记"}
                </KvRow>
                {(kind === "project" || money(matter.claimAmount)) ? (
                  <KvRow label="项目金额" mono muted={!money(matter.claimAmount)}>
                    {money(matter.claimAmount) ?? "未登记"}
                  </KvRow>
                ) : null}
                {procedureProgress ? <KvRow label={procLabel ?? "程序进度"}>{procedureProgress}</KvRow> : null}
              </>
            )}
          </dl>

          <details className="ds-more">
            <summary>
              <span>更多案件信息</span>
              <ChevronDown className="ds-more-chevron h-3.5 w-3.5" aria-hidden />
            </summary>
            <dl className="dos-kv-list !pt-1">
              {kind === "litigation" ? (
                <>
                  <KvRow label={isCriminal ? "涉嫌罪名" : "类别/案由"}>
                    {[matterCategoryLabel[matter.category], causeOrType].filter(Boolean).join(" · ")}
                  </KvRow>
                  <KvRow label="我方地位" muted={!standing}>
                    {standing ? litigationStandingLabel[standing] : "未登记"}
                  </KvRow>
                  {!isCriminal && matter.category !== "ADMINISTRATIVE" ? (
                    <KvRow label={isArbitration ? "是否反请求" : "是否反诉"}>
                      {hasCounterclaim ? "是" : "否"}
                    </KvRow>
                  ) : null}
                  {!isCriminal && money(matter.claimAmount) ? (
                    <KvRow label="标的额" mono>{money(matter.claimAmount)}</KvRow>
                  ) : null}
                  {matter.barFiling ? (
                    <KvRow label="律协备案">{barFilingLabel[matter.barFiling]}</KvRow>
                  ) : null}
                  {!isCriminal && matter.intake?.claimDescription?.trim() ? (
                    <KvRow label={isArbitration ? "仲裁请求" : "诉讼请求"}>
                      <ClampText text={matter.intake.claimDescription.trim()} />
                    </KvRow>
                  ) : null}
                </>
              ) : (
                <>
                  {matter.serviceScope?.trim() ? (
                    <KvRow label="服务范围">
                      <ClampText text={matter.serviceScope.trim()} />
                    </KvRow>
                  ) : null}
                  {kind === "project" && dash(matter.deliverables) ? (
                    <KvRow label="交付成果">{matter.deliverables}</KvRow>
                  ) : null}
                </>
              )}
              {matter.intake?.description?.trim() ? (
                <KvRow label="事实摘要">
                  <ClampText text={matter.intake.description.trim()} />
                </KvRow>
              ) : null}
              {intakeRecorder ? <KvRow label="收案登记">{intakeRecorder}</KvRow> : null}
              {intakeContact ? <KvRow label="客户联系">{intakeContact}</KvRow> : null}
              {customFieldDefs.filter((def) => customValues[def.key]?.trim()).map((def) => (
                <KvRow key={def.id} label={def.label} mono={def.fieldType === "NUMBER" || def.fieldType === "DATE"}>
                  {customValues[def.key]}
                </KvRow>
              ))}
              {(related.length > 0 || canManageRelated) ? (
                <KvRow label="关联案件">
                  <RelatedMattersField matterId={matter.id} related={related} canManage={canManageRelated} />
                </KvRow>
              ) : null}
            </dl>
          </details>
        </section>
        <section className="card dos-vs dos-party-details" aria-label="当事人">
          <div className="panel-head">
            <div className="panel-title">
              <UserRound className="ic" strokeWidth={1.8} />
              当事人 <span className="t-xs t-mute">共 {parties.length} 方{procLabel && " · " + procLabel}</span>
            </div>
            {editBtn}
          </div>
          {partyRows}
        </section>

      </>
    );
  }

  return (
    <>
      {/* 案件档案（当前程序 + 案情与登记要素，紧凑键值列表） */}
      <section className="card" aria-label="案件基本信息" data-proc={currentProcedure?.id ?? "none"}>
        <div className="rail-sec-head">
          <FileText className="h-[15px] w-[15px] text-[var(--t-muted)]" strokeWidth={1.8} />
          <span>案件基本信息</span>
          {procLabel ? <span className="badge b-white">{procLabel}</span> : null}
          {editBtn}
        </div>

        <dl className="dos-kv-list">
          {kind === "litigation" && currentProcedure ? (
            <>
              <KvRow label="案号" mono muted={!dash(currentProcedure.caseNumber)}>
                {dash(currentProcedure.caseNumber) ?? "未登记"}
              </KvRow>
              <KvRow
                label={isArbitration ? "仲裁机构" : isCriminal ? "办案机关" : "受理机构"}
                muted={!dash(currentProcedure.handlingAgency)}
              >
                {dash(currentProcedure.handlingAgency) ?? "未登记"}
              </KvRow>
              {dash(currentProcedure.jurisdiction) ? (
                <KvRow label="管辖地">{currentProcedure.jurisdiction}</KvRow>
              ) : null}
              {currentProcedure.acceptedAt ? (
                <KvRow label={isArbitration ? "受理日期" : "立案日期"} mono>
                  {formatDate(currentProcedure.acceptedAt)}
                </KvRow>
              ) : null}
              {currentProcedure.presidingJudge?.trim() || currentProcedure.presidingJudgeContact?.trim() ? (
                <KvRow label={contactLabels.lead}>
                  <span>
                    {currentProcedure.presidingJudge?.trim() || "—"}
                    {currentProcedure.presidingJudgeContact ? (
                      <span className="ml-1.5 font-mono text-[12px] font-normal text-[var(--t-secondary)]">
                        {currentProcedure.presidingJudgeContact}
                      </span>
                    ) : null}
                  </span>
                </KvRow>
              ) : null}
              {currentProcedure.judgeAssistant?.trim() || currentProcedure.judgeAssistantContact?.trim() ? (
                <KvRow label={contactLabels.assistant}>
                  <span>
                    {currentProcedure.judgeAssistant?.trim() || "—"}
                    {currentProcedure.judgeAssistantContact ? (
                      <span className="ml-1.5 font-mono text-[12px] font-normal text-[var(--t-secondary)]">
                        {currentProcedure.judgeAssistantContact}
                      </span>
                    ) : null}
                  </span>
                </KvRow>
              ) : null}
              {currentProcedure.panel?.trim() ? (
                <KvRow label={isArbitration ? "仲裁庭" : "合议庭"}>{currentProcedure.panel}</KvRow>
              ) : null}
              {currentProcedure.concludedAt || outcome ? (
                <KvRow label={isCriminal ? "处理结果" : "结案结果"}>
                  {[currentProcedure.concludedAt ? formatDate(currentProcedure.concludedAt) : null, outcome]
                    .filter(Boolean)
                    .join(" · ")}
                </KvRow>
              ) : null}
            </>
          ) : procedureProgress ? (
            <KvRow label={procLabel ?? "程序进度"}>{procedureProgress}</KvRow>
          ) : null}

          <KvRow label={isCriminal ? "罪名" : kind === "litigation" ? "类别/案由" : "业务类别"}>
            {[matterCategoryLabel[matter.category], causeOrType].filter(Boolean).join(" · ")}
          </KvRow>

          {kind === "litigation" && standingTags.length ? (
            <KvRow label="我方地位">{standingTags.join(" · ")}</KvRow>
          ) : null}

          {!isCriminal && money(matter.claimAmount) ? (
            <KvRow label={kind === "litigation" ? "标的额" : "项目金额"} mono>
              {money(matter.claimAmount)}
            </KvRow>
          ) : null}

          {kind !== "litigation" && (matter.serviceStart || matter.serviceEnd) ? (
            <KvRow label={kind === "counsel" ? "顾问期限" : "服务期间"} mono>
              {`${matter.serviceStart ? formatDate(matter.serviceStart) : "—"} ~ ${matter.serviceEnd ? formatDate(matter.serviceEnd) : "—"}`}
            </KvRow>
          ) : null}

          {kind === "litigation" && !isCriminal && matter.intake?.claimDescription?.trim() ? (
            <KvRow label={isArbitration ? "仲裁请求" : "诉讼请求"}>
              <ClampText text={matter.intake.claimDescription.trim()} />
            </KvRow>
          ) : null}

          {kind !== "litigation" && matter.serviceScope?.trim() ? (
            <KvRow label="服务范围">
              <ClampText text={matter.serviceScope.trim()} />
            </KvRow>
          ) : null}

          {kind === "project" && dash(matter.deliverables) ? (
            <KvRow label="交付成果">{matter.deliverables}</KvRow>
          ) : null}

          {matter.intake?.description?.trim() ? (
            <KvRow label="事实摘要">
              <ClampText text={matter.intake.description.trim()} />
            </KvRow>
          ) : null}

          {intakeContact ? <KvRow label="客户联系">{intakeContact}</KvRow> : null}
          {intakeRecorder ? <KvRow label="收案登记">{intakeRecorder}</KvRow> : null}

          {customFieldDefs.map((def) =>
            customValues[def.key]?.trim() ? (
              <KvRow key={def.id} label={def.label} mono={def.fieldType === "NUMBER" || def.fieldType === "DATE"}>
                {customValues[def.key]}
              </KvRow>
            ) : null
          )}

          {(related.length > 0 || canManageRelated) ? (
            <KvRow label="关联案件">
              <RelatedMattersField matterId={matter.id} related={related} canManage={canManageRelated} />
            </KvRow>
          ) : null}
        </dl>
      </section>

      {/* 当事人 */}
      <section className="card dos-vs" aria-label="当事人">
        <div className="rail-sec-head">
          <UserRound className="h-[15px] w-[15px] text-[var(--t-muted)]" strokeWidth={1.8} />
          <span>当事人</span>
          <span className="mo-count">{parties.length}</span>
          {editBtn}
        </div>
        {partyRows}
      </section>
    </>
  );
}

/** 收费约定（保留导出兼容） */
export function FeeTermsCard({ intake }: { intake: MatterPayload["intake"] }) {
  if (!intake?.feeType) return null;
  const contingency = intake.feeType === "CONTINGENCY";
  return (
    <section className="card dos-facts" aria-label="收费约定">
      <div className="dos-group-h">
        <Wallet className="ic" strokeWidth={1.9} />
        <span className="t">收费约定</span>
      </div>
      <div className="dos-group-b">
        <FieldGrid cols={2} className="mo-field-grid-auto">
          <FieldItem label="收费方式">{feeTypeLabel[intake.feeType]}</FieldItem>
          <FieldItem label={contingency ? "基础办案费" : "约定收费"} mono>
            {intake.feeAmount ? formatCurrency(Number(intake.feeAmount)) : null}
          </FieldItem>
          <FieldItem label="付款节点">{dash(intake.feeSchedule)}</FieldItem>
          {contingency ? (
            <FieldItem label="风险收费" wide>
              <span className="whitespace-pre-wrap">{intake.contingencyTerms?.trim() || "—"}</span>
            </FieldItem>
          ) : null}
          {intake.feeNote?.trim() ? (
            <FieldItem label="收费说明" wide>
              <span className="whitespace-pre-wrap">{intake.feeNote}</span>
            </FieldItem>
          ) : null}
        </FieldGrid>
      </div>
    </section>
  );
}

/** 侧栏：承办团队 */
export function TeamRailCard({
  matter,
  canManage,
  onManage
}: {
  matter: MatterPayload;
  canManage: boolean;
  onManage: () => void;
}) {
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
  return (
    <div className="card">
      <div className="rail-sec-head">
        <Users className="h-[15px] w-[15px] text-[var(--t-muted)]" strokeWidth={1.8} />
        承办团队
        {canManage ? (
          <button type="button" className="link border-0 bg-transparent p-0" onClick={onManage}>
            管理
          </button>
        ) : null}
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
              {m.role === "LEAD" ? "主办" : m.role === "CO_LEAD" ? "协办" : "助理"}
            </span>
          </div>
        ))
      )}
      {(matter as { teamAccessRestricted?: boolean }).teamAccessRestricted ? (
        <div className="panel-body" style={{ padding: "8px 14px" }}>
          <span className="t-xs t-mute">受限事项：不进入团队汇总视图</span>
        </div>
      ) : null}
    </div>
  );
}
