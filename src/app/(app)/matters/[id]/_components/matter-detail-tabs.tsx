"use client";
import Link from "next/link";
import { MandateCoverage } from "./mandate-coverage";
import "./matter-preview.css";
import { hasCustomPermission, type RoleGrant } from "@/lib/roles/catalog";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ClientType, DocumentCategory, Prisma } from "@prisma/client";
import {
  Archive,
  Upload,
  Banknote,
  ShieldCheck,
  FileSpreadsheet,
  Wallet,
  ChevronDown,
  ChevronLeft,
  CalendarPlus,
  FileSignature,
  MessageSquare,
  Paperclip,
  Clock3,
  Gavel,
  Pencil,
  Receipt,
  Send,
  Stamp,
  Truck,
  Zap,
  X
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { matterStatusTone } from "@/lib/ui/moan-tones";
import { useTopbarAction } from "@/components/layout/topbar-action";
import {
  feeTypeLabel,
  litigationStandingLabel,
  matterStatusLabel,
  procedureTypeLabel,
  matterCategoryKind,
  matterCategoryLabel
} from "@/lib/enums";

import { cn, formatCurrency, formatDateTime } from "@/lib/utils";
import { missingSummaryFields } from "@/lib/matters/summary-fields";
import { buildMatterNodes, overdueNodeCount, type NodeProcedure } from "@/lib/matters/nodes";
import { buildFollowups, type FollowupNote } from "@/lib/matters/followups";
import { deleteProcedure } from "@/server/procedures/actions";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { shDayKey, shDaysFromToday, shMonthDay, shTime } from "@/lib/ui/sh-time";
import { actionErrorMessage } from "@/lib/action-error";
import type { UserOption as PresUserOption } from "@/app/(app)/preservation/_components/preservation-types";
import { MatterApprovals, type MatterApproval } from "./matter-approvals";
import { dossierHits, DossierViews, ProcedureCards, useDossierLocation } from "./dossier-navigation";
import { NodeProcedureActions } from "./node-procedure-actions";
import { unsuitableReceipt } from "@/lib/service-events/companion-evidence";
import { SealRequestButton } from "./approvals-panel";

import { ArchiveStatusBanner } from "./archive-status-banner";
import type { getClosureBoard } from "@/server/archive/closure-actions";
import { AddBillingSheet, AddFeeEntrySheet } from "./finance-forms";
import { InvoiceRequestSheet } from "./invoice-request-sheet";
import type { FolderPayload, TemplateSummary } from "./folder-types";
import type { ExpressItem, SealContractItem } from "./info-extras";
import { LifecycleActions } from "./lifecycle-actions";
import { MatterArchive, TeamRailCard } from "./matter-archive";
import { SourceServiceEventDialog, type SourceServiceEventTarget } from "@/components/matters/source-service-event-dialog";
import { FollowupLog, type FollowupFilter } from "./matter-followups";
import {
  CaseFilesCard,
  ExpressCard,
  previewUrl,
  PreviewApprovals,
  UnifiedFormalitiesCard,
  UploadFileDialog,
  type CaseFile
} from "./matter-formalities";
import { MatterNodesCard } from "./matter-nodes";
import { AddTaskDialog } from "./node-dialogs";
import { PreservationPanel, type MatterPreservationCase } from "./preservation-panel";
import { ImportantItemDialog, type ImportantCategory } from "./procedure-content";
import { AddDeadlineDialog, AddProcedureSheet } from "./procedure-forms";
import { ProgressDialog } from "./progress-dialog";
import { ServiceEventsPanel } from "./service-events-panel";
import { TeamEditorDialog } from "./team-editor-dialog";
import { TemplatePickerDialog } from "./template-picker-dialog";

type MatterPayloadBase = Prisma.MatterGetPayload<{
  include: {
    primaryClient: { include: { contacts: { where: { isPrimary: true }; take: 1 } } };
    clientLinks: { include: { client: { select: { id: true; name: true; type: true; idType: true; idNumber: true; formerNames: true } } } };
    owner: { select: { id: true; name: true; role: true } };
    members: { include: { user: { select: { id: true; name: true; role: true } } } };
    cause: true;
    parties: true;
    relatedEntities: true;
    intake: {
      select: {
        counterclaim: true;
        claimDescription: true;
        description: true;
        contactName: true;
        contactPhone: true;
        receivedAt: true;
        feeType: true;
        feeAmount: true;
        feeSchedule: true;
        feeNote: true;
        contingencyTerms: true;
        createdBy: { select: { name: true } };
      };
    };
    linksFrom: {
      include: { relatedMatter: { select: { id: true; internalCode: true; firmCaseNo: true; title: true } } };
    };
    linksTo: {
      include: { matter: { select: { id: true; internalCode: true; firmCaseNo: true; title: true } } };
    };
    procedures: {
      include: {
        deadlines: true;
        hearings: true;
        procedureParties: { include: { party: true } };
      };
    };
    tasks: true;
    timelineEvents: true;
  };
}>;

type MatterPayload = Omit<MatterPayloadBase, "claimAmount" | "members" | "intake"> & {
  intake: (Omit<NonNullable<MatterPayloadBase["intake"]>, "feeAmount"> & { feeAmount: number | null }) | null;
  claimAmount: number | null;
  members: (MatterPayloadBase["members"][number] & { user: MatterPayloadBase["members"][number]["user"] & { roleName?: string } })[];
};

export type FinancePayload = {
  ledgerReady?: boolean;
  billings: {
    id: string;
    title: string;
    contractAmount: number;
    schedule: string | null;
    status: "DRAFT" | "ACTIVE" | "CLOSED";
    sourceBillingId?: string | null;
    amendmentType?: string | null;
    signedAt: Date | null;
    createdAt: Date;
  }[];
  entries: {
    id: string;
    type: "RECEIVABLE" | "RECEIVED" | "REFUND" | "COST" | "COMMISSION";
    amount: number;
    occurredAt: Date;
    billingId: string | null;
    invoiceNo: string | null;
    payerOrPayee: string | null;
    method: string | null;
    note: string | null;
    paymentEligible?:boolean;
    parentFeeEntryId: string | null;
    beneficiaryUserId: string | null;
    beneficiaryUser: { id: string; name: string } | null;
    parentFeeEntry: { id: string; type: string } | null;
    confirmState: "PENDING" | "CONFIRMED";
    recordedById: string;
  }[];
  plans: {
    id: string;
    userId: string;
    percent: number;
    label: string | null;
    active: boolean;
    user: { id: string; name: string; role: string; roleName?: string; isTeammate?: boolean; active?: boolean };
  }[];
  stats: {
    outstanding: number;
    allocated: number;
    clientFunds: number;
    contractAmount: number;
    receivable: number;
    received: number;
    /** 已登记、待确认到账的实收，不计入已收 */
    pendingReceived: number;
    refund: number;
    cost: number;
    commission: number;
    invoiced: number;
  };
};

type UserOption = { id: string; name: string; role: string; roleName?: string; isTeammate?: boolean; active?: boolean };

export function MatterDetailTabs({
  matter,
  finance,
  paidReimbursements = [],
  nodeOwners,
  userOptions,
  documents,
  folders,
  templates,
  colleagues,
  procedureStatuses={},canVerifyPayment,
  currentUserRole,
  rolePermissions,
  canAssociateThisMatter,
  canPrepareArchive,
  canLeadThisMatter,
  canOwnThisMatter,
  exportEligible = false,
  sealContracts,
  expresses,
  latestArchive,
  customFieldDefs,
  preservationCases,
  notes,
  headerExtraActions,
  previewLayout = false,
  contracts,
  requestNode,
  approvals,
  closureBoard
}: {
  matter: MatterPayload;
  nodeOwners?: Record<string, { name: string; mine: boolean }>;
  finance: FinancePayload;
  paidReimbursements?: { id: string; label: string }[];
  userOptions: UserOption[];
  documents: CaseFile[];
  folders: FolderPayload[];
  templates: TemplateSummary[];
  colleagues: PresUserOption[];
  procedureStatuses?:Record<string,string>;canVerifyPayment?:boolean;
  currentUserRole: string | null;
  rolePermissions?: RoleGrant[];
  canAssociateThisMatter: boolean;
  canPrepareArchive?: boolean;
  canLeadThisMatter: boolean;
  canOwnThisMatter: boolean;
  exportEligible?: boolean;
  sealContracts: SealContractItem[];
  expresses: ExpressItem[];
  latestArchive: {
    id: string;
    archiveNo: string;
    status: "PENDING_REVIEW" | "REJECTED" | "APPROVED";
    reviewedAt: Date | null;
    reviewNote: string | null;
    archivedBy: string;
    missingItems: string[];
  } | null;
  customFieldDefs: {
    id: string;
    key: string;
    label: string;
    fieldType: "TEXT" | "NUMBER" | "DATE" | "SELECT";
    options: string[];
    required: boolean;
  }[];
  preservationCases: MatterPreservationCase[];
  notes: FollowupNote[];
  previewLayout?: boolean;
  contracts?: React.ComponentProps<typeof MandateCoverage>["contracts"] | null;
  requestNode?: React.ReactNode;
  approvals?: MatterApproval[];
  headerExtraActions?: React.ReactNode;
  closureBoard?: Awaited<ReturnType<typeof getClosureBoard>>;
}) {
  const allowed = (key: import("@/lib/roles/catalog").PermissionKey) =>
    hasCustomPermission({ role: currentUserRole ?? "", rolePermissions }, key);
  const isArchived = matter.status === "ARCHIVED";
  const canViewFinance = allowed("finance.read") || (canAssociateThisMatter && !isArchived);
  const { setView, mine, setMine, selected: selectedProcId, select: setSelectedProcId } = useDossierLocation(canViewFinance, !previewLayout);
  const [addingNode, setAddingNode] = useState(false);
  const [addProcOpen, setAddProcOpen] = useState(false);
  const [matterEditorOpen, setMatterEditorOpen] = useState(false);
  const [focusKey, setFocusKey] = useState<string>();
  const [paperKey, setPaperKey] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [followupFilter, setFollowupFilter] = useState<FollowupFilter>(previewLayout ? "all" : "records");
  const [jump, setJump] = useState(0);
  const [itemDialog, setItemDialog] = useState<ImportantCategory | null>(null);
  const [recordOpen, setRecordOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [sourceBasis, setSourceBasis] = useState("");
  const [expressTarget, setExpressTarget] = useState<SourceServiceEventTarget | null>(null);
  const [serviceRevision, setServiceRevision] = useState(0);
  const [filingPreset,setFilingPreset]=useState<string>();
  const [serviceOpen, setServiceOpen] = useState(false);
  const [preservationOpen, setPreservationOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [uploadCategory, setUploadCategory] = useState<DocumentCategory | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [sealOpenSeq, setSealOpenSeq] = useState(0);
  const [, startTransition] = useTransition();
  const router = useRouter();

  function handleDeleteProcedure(id: string) {
    startTransition(async () => {
      try {
        await deleteProcedure(id);
        toast.success("程序已删除");
        router.refresh();
      } catch (err) {
        toast.error("删除失败", { description: actionErrorMessage(err) });
      }
    });
  }

  const engagedProcedures = matter.procedures
    .filter((p) => p.engagement === "ENGAGED")
    .sort((a, b) => a.order - b.order);

  const currentProcedure = engagedProcedures.find(p => p.id === selectedProcId)
    ?? engagedProcedures.find((p) => p.status !== "CONCLUDED") ?? engagedProcedures[0] ?? null;
  const canEditMatterInfo = canLeadThisMatter;
  const canOpenUnifiedEditor =
    !isArchived && (canEditMatterInfo || canOwnThisMatter || Boolean(currentProcedure && canAssociateThisMatter));
  const missing = missingSummaryFields(matter);
  const canCompleteSummary = missing.some((field) =>
    field === "客户" || field === "对方当事人" ? currentProcedure && canAssociateThisMatter : canEditMatterInfo
  );
  const canWriteRecords = canAssociateThisMatter && allowed("schedule.write") && !isArchived;

  useTopbarAction(
    previewLayout && canWriteRecords
      ? { label: "记录沟通", onClick: () => setRecordOpen(true) }
      : null,
    [canWriteRecords, previewLayout]
  );

  const canManage = canAssociateThisMatter && !isArchived;
  const canDeleteProcedure = canLeadThisMatter && canWriteRecords;
  const canUpload = canManage && allowed("documents.write");
  const multiProcedure = engagedProcedures.length > 1;
  const procLabel = (p: ProcedureItem) => p.customLabel ?? procedureTypeLabel[p.type] ?? p.type;

  // 节点与跟进覆盖全案：切换程序不隐藏其他程序的未办结期限
  const { nodes, settledCount, followups } = useMemo(() => {
    const userName = (id: string) => userOptions.find((user) => user.id === id)?.name ?? null;
    const procedures: NodeProcedure[] = matter.procedures
      .filter((p) => p.engagement === "ENGAGED")
      .map((p) => ({
        id: p.id,
        label: [p.customLabel ?? procedureTypeLabel[p.type] ?? p.type, p.caseNumber].filter(Boolean).join(" · "),
        deadlines: p.deadlines,
        hearings: p.hearings
      }));
    const { open, settledCount } = buildMatterNodes({
      procedures,
      tasks: matter.tasks,
      preservationCases,
      userName
    });
    return {
      nodes: open.map(n=>{
        const notice=procedureStatuses["notice:"+n.id];
        if(notice)return {...n,meta:notice+" · "+n.meta,paymentNotice:false};
        const reviewed=n.companions.some(i=>i.taskId&&procedureStatuses[i.taskId]==="待复核")||procedureStatuses[n.id]==="待复核";
        return reviewed?{...n,meta:"关联凭证已变化，请复核 · "+n.meta}:n;
      }),
      settledCount,
      followups: buildFollowups({
        procedures,
        tasks: matter.tasks,
        notes,
        events: matter.timelineEvents,
        expresses,
        userName
      })
    };
  }, [matter, preservationCases, userOptions, notes, expresses,procedureStatuses]);

  function openFollowups(filter: FollowupFilter) {
    if (!previewLayout) setView("log");
    if (previewLayout) setShowLog(true);
    setFollowupFilter(filter);
    setJump((n) => n + 1);
  }
  useEffect(() => {
    if (jump) document.getElementById("matter-followups")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [jump]);

  const procedureParties = buildProcedurePartyOptions(matter);
  const customValues =
    matter.customValues && typeof matter.customValues === "object" && !Array.isArray(matter.customValues)
      ? (matter.customValues as Record<string, string>)
      : {};
  const restricted = Boolean((matter as { teamAccessRestricted?: boolean }).teamAccessRestricted);

  const moreItems = [
    ...(canManage ? [{
      key: "review", label: "前往冲突复核", icon: ShieldCheck,
      onSelect: () => router.push("/conflicts?matterId=" + encodeURIComponent(matter.id))
    }] : []),
    ...(canOpenUnifiedEditor
      ? [{ key: "edit", label: "编辑信息与团队", icon: Pencil, onSelect: () => setMatterEditorOpen(true) }]
      : [])
  ];

  const archiveBadge =
    matter.status === "ARCHIVED"
      ? { tone: "bronze", text: "已归档" }
      : latestArchive?.status === "PENDING_REVIEW"
        ? { tone: "bronze", text: "预归档中" }
        : latestArchive?.status === "REJECTED"
          ? { tone: "outline-red", text: "归档被驳回" }
          : null;

  const categoryKind = matterCategoryKind(matter.category);
  const parties = procedureParties;
  const ours = parties.filter((p) => p.role === "CLIENT_PARTY");
  const opposing = parties.filter((p) => p.role === "OPPOSING_PARTY");

  const overdueCount = overdueNodeCount(nodes);
  const expiringProps = preservationCases
    .flatMap((c) => c.targets.flatMap((t) => t.properties))
    .filter((p) => (p.status === "ACTIVE" || p.status === "RENEWED") && shDaysFromToday(p.expiryDate) <= 30);
  const nearestExpiry = expiringProps.length
    ? Math.min(...expiringProps.map((p) => shDaysFromToday(p.expiryDate)))
    : null;

  const money = (n: number | null | undefined) => (n != null && n > 0 ? `¥${n.toLocaleString("zh-CN")}` : null);
  const statusBadgeTone = matter.status === "IN_PROGRESS" ? "teal" : matterStatusTone(matter.status);
  const claimMoney = money(matter.claimAmount);
  const contractMoney = allowed("finance.read") ? money(finance.stats.contractAmount) : null;


  const procedureOptions = engagedProcedures.map((p) => ({ id: p.id, label: procLabel(p) }));
  const canApplyArchive =
    !isArchived && canLeadThisMatter && allowed("archive.submit") && allowed("archive.read") && latestArchive?.status !== "PENDING_REVIEW";

  const viewSwitch = previewLayout ? (
    <div className="preview-views" role="group" aria-label="办案记录">
      <button type="button" aria-pressed={!showLog} onClick={() => setShowLog(false)}>
        重要时限 <span className="mo-count">{nodes.length}</span>
      </button>
      <button type="button" aria-pressed={showLog} onClick={() => setShowLog(true)}>
        跟进记录 <span className="mo-count">{followups.length}</span>
      </button>
    </div>
  ) : undefined;
  const archiveInfo = (
    <MatterArchive
      primary={previewLayout}
      finance={allowed("finance.read") ? finance : undefined}
      onFinance={() => setView("finance")}
      matter={matter}
      currentProcedure={currentProcedure}
      parties={parties}
      customFieldDefs={customFieldDefs}
      customValues={customValues}
      canEdit={canOpenUnifiedEditor}
      canManageRelated={canManage}
      onEdit={() => setMatterEditorOpen(true)}
    />
  );
  const servicePanel = currentProcedure ? (
    <ServiceEventsPanel
      key={currentProcedure.id+"-"+(filingPreset??"")}
      filingPreset={filingPreset}
      procedureId={currentProcedure.id}
      canManage={canWriteRecords}
      version={serviceRevision + ":" + currentProcedure.deadlines
        .map((d) => `${d.id}:${d.confirmStatus}:${d.completed}:${new Date(d.dueAt).getTime()}`)
        .join("|")}
      filingOptions={nodes.flatMap(n=>n.kind==="deadline" && n.procedureId===currentProcedure.id?[{id:n.id,title:n.title,pending:n.pendingConfirm,receipt:n.companions.find(i=>i.gate==="HANDLER_RECEIPT"&&i.state==="OPEN")?.taskId}]:[])}
      registerOpen={serviceOpen}
      onRegisterOpenChange={open=>{setServiceOpen(open);if(!open)setFilingPreset(undefined)}}
      embedded
    />
  ) : null;
  const followupLog = (
    <FollowupLog
      focusKey={focusKey}
      viewSwitch={viewSwitch}
      items={followups}
      tools={previewLayout ? undefined : {
        servicePanel,
        registerService: canWriteRecords && currentProcedure ? () => {
          setFollowupFilter("records");
          setServiceOpen(true);
        } : undefined,
        registerExpress: canManage && allowed("express.manage") ? () => {
          setFollowupFilter("records");
          setItemDialog("express");
        } : undefined,
        fromNote: canWriteRecords && currentProcedure ? (item) => {
          setSourceBasis(`${formatDateTime(item.at)} · ${item.title}`);
          setDeadlineOpen(true);
        } : undefined,
        fromExpress: canWriteRecords && currentProcedure ? (key) => {
          const express = expresses.find(e => `express-${e.id}` === key);
          if (!express) return;
          setExpressTarget({
            sourceType: "EXPRESS", expressId: express.id, trackingNo: express.trackingNo,
            direction: express.direction, purpose: express.purpose, lastState: express.lastState,
            matterTitle: matter.title, procedures: engagedProcedures
          });
        } : undefined
      }}
      filter={followupFilter}
      onFilterChange={setFollowupFilter}
      onAdd={canWriteRecords ? () => {
        if (!previewLayout) setFollowupFilter("records");
        setRecordOpen(true);
      } : undefined}
    />
  );
  const contractFiles = documents.filter(file => file.billingAttachments?.length ||
    (file.category === "CONTRACT" && file.isLatest !== false));
  const financePanel = (
    <FinanceRail
      full={!previewLayout}
      procedureId={currentProcedure?.id}
      matterId={matter.id}
      intake={matter.intake}
      finance={finance}
      coverageNode={contracts && <MandateCoverage compact matterId={matter.id} contracts={contracts}
        activeProcedureId={currentProcedure?.id} procedures={engagedProcedures} />}
      rail={{
        ledgerReady: Boolean(finance.ledgerReady),
        canWrite: allowed("finance.write"),
        files: contractFiles
      }}
      canReadFinance={allowed("finance.read")}
      canManage={canManage}
      canAssociate={canManage}
    />
  );

  const hits = [
    ...dossierHits(engagedProcedures, setSelectedProcId, nodes, followups, item => {
      setFocusKey(item.key);
      setFollowupFilter(item.kind);
      requestAnimationFrame(() => {
        const row = document.getElementById("followup-" + item.key);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: "center" });
      });
    }, () => setMine(false)),
    ...documents.map(file => ({ title: file.name, context: "卷宗文件", open: () => setPaperKey("doc-" + file.id) })),
    ...sealContracts.map(seal => ({ title: seal.documentTitle, context: "用印 · " + seal.code, open: () => setPaperKey("seal-" + seal.id) })),
    ...expresses.map(item => ({ title: item.purpose, context: "快递 · " + item.trackingNo, open: () => setPaperKey("exp-" + item.id) }))
  ];

  return (
    <div className={cn("mo-matter mo-dossier", previewLayout ? "dos-public dos-preview" : "ds-page")}>
      {/* ① 案卷头 */}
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
              <span>{[matterCategoryLabel[matter.category], matter.cause?.name ?? matter.causeFreeText].filter(Boolean).join(" · ")}</span>
            </div>
            <h1 className="ctx-title dos-title">{matter.title}</h1>
            <div className="dos-sides">
              {categoryKind === "litigation" ? (
                <>
                  <span className="k">委托方</span>
                  <span className="v">{ours.map((p) => p.name).join("、") || matter.primaryClient?.name || "—"}</span>
                  <span className="k">{matter.category === "CRIMINAL" ? "办案机关" : "对方"}</span>
                  <span className="v">{matter.category === "CRIMINAL" ? currentProcedure?.handlingAgency || "—" : opposing.map((p) => p.name).join("、") || "—"}</span>
                </>
              ) : (
                <>
                  <span className="k">委托人</span>
                  <span className="v">{matter.primaryClient?.name ?? matter.clientLinks[0]?.client.name ?? "—"}</span>
                  <span className="k">{categoryKind === "counsel" ? "顾问期限" : "服务期间"}</span>
                  <span className="v mono">{[matter.serviceStart ? formatShortDate(matter.serviceStart) : null, matter.serviceEnd ? formatShortDate(matter.serviceEnd) : null].filter(Boolean).join(" — ") || "—"}</span>
                </>
              )}
            </div>
            <div className="ctx-badges">
                {isArchived && archiveBadge ? null : (
                  <span className={cn("badge", `b-${statusBadgeTone}`)}>
                    <span className="bdot" />
                    {matterStatusLabel[matter.status]}
                  </span>
                )}
                {overdueCount > 0 ? (
                  <span className="badge b-red">
                    <span className="bdot" />
                    {overdueCount} 项逾期
                  </span>
                ) : null}
                {nearestExpiry !== null ? (
                  <span className="badge b-amber">
                    保全 {nearestExpiry < 0 ? "已过期" : `${nearestExpiry} 天后到期`}
                  </span>
                ) : null}
                {claimMoney && <span className="badge b-white">{categoryKind === "litigation" ? "标的" : "金额"} <span className="mono">{claimMoney}</span></span>}
                {contractMoney && <span className="badge b-white">合同额 <span className="mono">{contractMoney}</span></span>}
                {matter.intakeDate && <span className="badge b-white">收案 <span className="mono">{formatShortDate(matter.intakeDate)}</span></span>}
                {archiveBadge ? (
                  <span className={cn("badge", `b-${archiveBadge.tone}`)}>
                    <Archive className="h-3 w-3" />
                    {archiveBadge.text}
                  </span>
                ) : null}
                {missing.length > 0 ? (
                  canCompleteSummary && !isArchived ? (
                    <button
                      type="button"
                      className="badge b-amber cursor-pointer hover:opacity-90"
                      title={`待补录概要项：${missing.join("、")}`}
                      onClick={() => setMatterEditorOpen(true)}
                    >
                      待补录 · {missing.length} 项
                    </button>
                  ) : (
                    <span className="badge b-amber" title={`待补录概要项：${missing.join("、")}`}>
                      待补录 · {missing.length} 项
                    </span>
                  )
                ) : null}
                {restricted ? (
                  <span className="badge b-slate" title="受限事项不进入团队汇总视图">
                    受限事项
                  </span>
                ) : null}
            </div>
          </div>
          <div className="ctx-actions">
              {previewLayout ? (
                <>
                  {canUpload && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setUploadCategory("JUDGMENT")}>
                    <Upload />上传材料
                  </button>}
                  {canManage && allowed("seals.request") ? (
                    <SealRequestButton matterId={matter.id} matterTitle={matter.title} />
                  ) : null}
                </>
              ) : (() => {
                const progressTiles = [
                  ...(canWriteRecords ? [
                    { key: "node", icon: CalendarPlus, title: "新增节点事项", sub: "期限 / 开庭 / 任务 / 保全", run: () => setAddingNode(true) },
                    { key: "note", icon: MessageSquare, title: "记录沟通", sub: "客户联系 / 法院沟通", run: () => setRecordOpen(true) },
                    ...(currentProcedure ? [{
                      key: "service", icon: Send, title: "登记送达", sub: "签收文书并核算期限",
                      run: () => { setFollowupFilter("records"); setServiceOpen(true); }
                    }] : [])
                  ] : []),
                  ...(canManage && allowed("express.manage") ? [{
                    key: "express", icon: Truck, title: "登记快递", sub: "收发单号与物流追踪",
                    run: () => { setFollowupFilter("records"); setItemDialog("express"); }
                  }] : [])
                ];
                const adminTiles = [
                  ...(canManage && allowed("seals.request") ? [{
                    key: "seal", icon: Stamp, title: "申请用印", sub: "联动下方审批与用印",
                    run: () => setSealOpenSeq((n) => n + 1)
                  }] : []),
                  ...(canUpload ? [{
                    key: "upload", icon: Upload, title: "上传卷宗材料", sub: "定稿 / 盖章件 / 裁决书",
                    run: () => setUploadCategory("JUDGMENT")
                  }] : []),
                  ...(canViewFinance && canManage ? [{
                    key: "finance", icon: Wallet, title: "收付与开票", sub: "定位至委托与财务模块",
                    run: () => setView("finance")
                  }] : []),
                  ...(canManage ? [{
                    key: "reimburse", icon: Receipt, title: "申请案件报销", sub: "差旅 / 查档 / 办案支出",
                    run: () => router.push(`/approvals/reimbursements/new?matterId=${encodeURIComponent(matter.id)}`)
                  }] : [])
                ];
                if (!progressTiles.length && !adminTiles.length) return null;
                return (
                  <Popover open={quickOpen} onOpenChange={setQuickOpen}>
                    <PopoverTrigger asChild>
                      <button type="button" className="btn btn-sm ds-quick-btn" aria-label="快捷办理">
                        <Zap className="h-3.5 w-3.5" aria-hidden />
                        快捷办理
                        <ChevronDown className="h-3.5 w-3.5 opacity-85" aria-hidden />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" sideOffset={6} className="ds-quick-pop">
                      {progressTiles.length > 0 && (
                        <>
                          <div className="ds-quick-group">推进与记录</div>
                          <div className="ds-quick-grid">
                            {progressTiles.map(({ key, icon: Icon, title, sub, run }) => (
                              <button key={key} type="button" className="ds-quick-tile" onClick={() => { setQuickOpen(false); run(); }}>
                                <span className="ds-quick-ic" aria-hidden><Icon strokeWidth={1.9} /></span>
                                <span className="min-w-0"><b>{title}</b><small>{sub}</small></span>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                      {adminTiles.length > 0 && (
                        <>
                          <div className="ds-quick-group">手续、用印与财务</div>
                          <div className="ds-quick-grid">
                            {adminTiles.map(({ key, icon: Icon, title, sub, run }) => (
                              <button key={key} type="button" className="ds-quick-tile" onClick={() => { setQuickOpen(false); run(); }}>
                                <span className="ds-quick-ic" aria-hidden><Icon strokeWidth={1.9} /></span>
                                <span className="min-w-0"><b>{title}</b><small>{sub}</small></span>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </PopoverContent>
                  </Popover>
                );
              })()}
              {headerExtraActions}
              <LifecycleActions
                matterId={matter.id}
                status={matter.status}
                canPrepare={(canApplyArchive || canPrepareArchive) && latestArchive?.status!=="PENDING_REVIEW"}
                canArchive={canApplyArchive}
                canUpload={canUpload}
                documents={documents}
                closureBoard={closureBoard}
                rejected={latestArchive?.status === "REJECTED"}
                canChangeStatus={Boolean(currentUserRole && canLeadThisMatter)}
                canExportArchive={exportEligible && allowed("matters.export") && allowed("matters.read") &&
                  allowed("archive.read") && allowed("documents.download")}
                canExportBundle={exportEligible &&
                  currentUserRole !== "FINANCE" &&
                  allowed("matters.export") &&
                  allowed("matters.read") &&
                  allowed("finance.read") &&
                  allowed("documents.download")
                }
                extraItems={moreItems}
              />
          </div>
        </div>
      </section>

      {/* 吸顶摘要：标题滚出视野后常驻案件身份与下一节点 */}
      <MatterStickyBar title={matter.title} procedure={currentProcedure} label={currentProcedure ? procLabel(currentProcedure) : ""} />

      <div className="ds-strip">
      <ProcedureCards procedures={engagedProcedures} categoryKind={categoryKind}
        activeId={currentProcedure?.id} onSelect={setSelectedProcId}
        onAdd={canWriteRecords ? () => setAddProcOpen(true) : undefined}
        renderDelete={canDeleteProcedure ? (procedure, label) => (
          <button
            type="button"
            className="dos-proc-del"
            title="删除此程序"
            aria-label={`删除程序 ${label}`}
            onClick={async () => {
              if (await confirmDialog({ title: `删除程序「${label}」？`, description: deleteProcedureWarning(procedure, label).replace(/^确定删除程序「[^」]*」？\s*/, ""), confirmText: "删除程序", danger: true })) handleDeleteProcedure(procedure.id);
            }}
          >
            <X className="h-3 w-3" />
          </button>
        ) : undefined}
      />

      {!previewLayout && <DossierViews hits={hits} setView={setView}
        canViewFinance={canViewFinance} pending={approvals?.filter(row => row.pending).length ?? 0} />}
      </div>
      {latestArchive && latestArchive.status !== "APPROVED" ? (
        <div style={{ margin: "12px 0 0" }}>
          <ArchiveStatusBanner
            record={latestArchive}
          />
        </div>
      ) : null}

      <div className="dos-work">
        <div className="dos-main" id="matter-view" tabIndex={-1}>
          {previewLayout && archiveInfo}
            {previewLayout && showLog ? followupLog : (
              <MatterNodesCard
                addDialog={!previewLayout && canWriteRecords ? { open: addingNode, onChange: setAddingNode } : undefined}
                mine={mine}
                onMineChange={setMine}
                owners={previewLayout ? undefined : nodeOwners}
                renderActions={isArchived?undefined:node=><NodeProcedureActions key={node.key} node={node} nodes={nodes}
                  matterId={matter.id} title={matter.title} files={documents}
                  canRequest={canManage&&allowed("seals.request")} canSchedule={canWriteRecords}
                  canFinance={!!canVerifyPayment} statuses={procedureStatuses}
                  register={id=>{setFilingPreset(node.id);setSelectedProcId(id);setFollowupFilter("records");setServiceOpen(true)}}/>}
                onShowSeals={previewLayout || !sealContracts.length ? undefined : () => setPaperKey("seals")}

                viewSwitch={viewSwitch}
                nodes={nodes}
                settledCount={settledCount}
                multiProcedure={multiProcedure}
                canManage={canManage}
                canSchedule={canWriteRecords}
                canCloseCompanion={!isArchived}
                closeGates={{HANDLER_RECEIPT:canWriteRecords,FINANCE_PAYMENT:!!canVerifyPayment,SEAL_BACKFILL:sealContracts.some(s=>s.stampedByMe&&s.status==="STAMPED")}}
                evidence={{
                  includeEvents:canWriteRecords,stampedSeals: sealContracts
                    .filter((seal) => seal.status === "STAMPED"&&seal.stampedByMe)
                    .map((seal) => ({ id: seal.id, label: [seal.code,seal.documentTitle,seal.sealDocTypeLabel,seal.purpose,seal.requesterName,seal.stampedDoc?.name].filter(Boolean).join(" · ") })),
                  costs: finance.entries
                    .filter((entry) => entry.type === "COST"&&entry.paymentEligible!==false)
                    .map((entry) => ({
                      id: entry.id,
                      label: [formatShortDate(entry.occurredAt), `¥${entry.amount.toLocaleString("zh-CN")}`, entry.note]
                        .filter(Boolean)
                        .join(" · ")
                    })),
                  paidReimbursements,
                  documents:documents.filter(doc=>!doc.sealAttachment&&!unsuitableReceipt({...doc,isLatest:doc.isLatest!==false,status:doc.status??""}))
                }}
                add={{
                  onRegisterService: previewLayout && canWriteRecords && currentProcedure ? () => setServiceOpen(true) : undefined,
                  onAddTask: canWriteRecords ? () => setTaskOpen(true) : undefined,
                  onAddDeadline: canWriteRecords && currentProcedure ? () => setDeadlineOpen(true) : undefined,
                  onAddHearing: canWriteRecords && currentProcedure ? () => setItemDialog("hearing") : undefined,
                  onAddPreservation: () => setPreservationOpen(true)
                }}
                onShowSettled={() => openFollowups("settled")}
              >
                {previewLayout && servicePanel}
                <PreservationPanel
                  matter={{ id: matter.id, internalCode: matter.internalCode, title: matter.title }}
                  cases={preservationCases}
                  users={colleagues}
                  canManage={canManage}
                  createOpen={preservationOpen}
                  onCreateOpenChange={setPreservationOpen}
                  embedded
                />
              </MatterNodesCard>
            )}
          {!previewLayout && <>
            <div id="matter-papers" tabIndex={-1}>
            <UnifiedFormalitiesCard
              selectedKey={paperKey}
              onSelect={setPaperKey}
              documents={documents}
              onGenerate={canUpload && templates.length ? () => setTemplateOpen(true) : undefined}
              seals={sealContracts}
              expresses={expresses}
              canManage={canManage}
              onUpload={canUpload ? () => setUploadCategory("JUDGMENT") : undefined}
            />
            </div>
            {canViewFinance && <div id="matter-finance" tabIndex={-1}>{financePanel}</div>}
            {followupLog}
            <div id="matter-approvals" tabIndex={-1}>
              <MatterApprovals
                rows={approvals ?? []}
                seals={sealContracts}
                documents={documents}
                full
                action={canManage && allowed("seals.request") ? (
                  <SealRequestButton matterId={matter.id} matterTitle={matter.title} externalOpenSeq={sealOpenSeq} />
                ) : null}
              />
            </div>
          </>}
          {previewLayout && (documents.length > 0 || canUpload) && (
            <details className="card preview-attachments">
              <summary><Paperclip size={15} /> 关联附件 <span className="mo-count">{documents.length}</span></summary>
              <CaseFilesCard files={documents} seals={sealContracts}
                onUpload={canUpload ? () => setUploadCategory("JUDGMENT") : undefined} />
            </details>
          )}

        </div>
        <aside className="dos-rail">
          {!previewLayout && <div id="matter-facts" tabIndex={-1} className="ds-facts">{archiveInfo}</div>}
          <TeamRailCard matter={matter} canManage={canOwnThisMatter && !isArchived} onManage={() => setMatterEditorOpen(true)} />
          {previewLayout && financePanel}
          {previewLayout && (
            <>
              <PreviewApprovals seals={sealContracts} documents={documents} requests={canAssociateThisMatter ? requestNode : null} />
              <ExpressCard rail expresses={expresses} canManage={canManage}
                onAdd={canManage ? () => setItemDialog("express") : undefined} />
            </>
          )}
        </aside>
      </div>

      {expressTarget && <SourceServiceEventDialog
        target={expressTarget}
        onClose={() => setExpressTarget(null)}
        onSuccess={() => {
          setServiceRevision(v => v + 1);
          setFollowupFilter("records");
          router.refresh();
        }}
      />}
      {itemDialog && (currentProcedure || itemDialog === "express") ? (
        <ImportantItemDialog
          open
          onOpenChange={(open) => !open && setItemDialog(null)}
          matterId={matter.id}
          defaultType={itemDialog}
          types={[itemDialog]}
          procedures={procedureOptions}
          defaultProcedureId={currentProcedure?.id ?? ""}
          hearingCounts={Object.fromEntries(engagedProcedures.map((p) => [p.id, p.hearings.length]))}
          proceduresDetail={Object.fromEntries(
            engagedProcedures.map((p) => [
              p.id,
              { handlingAgency: p.handlingAgency, panel: p.panel, jurisdiction: p.jurisdiction }
            ])
          )}
        />
      ) : null}
      {recordOpen ? (
        <ProgressDialog
          open
          onOpenChange={setRecordOpen}
          matterId={matter.id}
          onAddTask={canWriteRecords ? () => setTaskOpen(true) : undefined}
          onAddDeadline={canWriteRecords && currentProcedure ? () => setDeadlineOpen(true) : undefined}
          onAddHearing={canWriteRecords && currentProcedure ? () => setItemDialog("hearing") : undefined}
        />
      ) : null}
      {taskOpen ? <AddTaskDialog matterId={matter.id} users={colleagues} onClose={() => setTaskOpen(false)} /> : null}
      {currentProcedure && deadlineOpen ? (
        <AddDeadlineDialog
          open
          initialBasis={sourceBasis}
          onOpenChange={(open) => {
            setDeadlineOpen(open);
            if (!open) setSourceBasis("");
          }}
          procedures={procedureOptions}
          defaultProcedureId={currentProcedure.id}
        />
      ) : null}
      {uploadCategory ? (
        <UploadFileDialog
          matterId={matter.id}
          procedureId={currentProcedure?.id ?? null}
          sourceOptions={(currentProcedure?.procedureParties ?? []).map(
            (row) => `${litigationStandingLabel[row.standing] ?? row.standing}·${row.party.name}`
          )}
          initialCategory={uploadCategory}
          onClose={() => setUploadCategory(null)}
        />
      ) : null}
      <TemplatePickerDialog
        open={templateOpen}
        onOpenChange={setTemplateOpen}
        matterId={matter.id}
        matterCategory={matter.category}
        folders={folders}
        templates={templates}
      />

      {canWriteRecords && (
        <AddProcedureSheet
          open={addProcOpen}
          onOpenChange={setAddProcOpen}
          matterId={matter.id}
          category={matter.category}
          nextOrder={matter.procedures.length + 1}
          colleagues={colleagues}
          existingTypes={matter.procedures.map((p) => p.type)}
        />
      )}
      {canOpenUnifiedEditor && (
        <TeamEditorDialog
          open={matterEditorOpen}
          onOpenChange={setMatterEditorOpen}
          matterId={matter.id}
          matterMeta={{
            firmCaseNo: matter.firmCaseNo,
            intakeDate: matter.intakeDate ?? null,
            category: matter.category,
            title: matter.title,
            causeId: matter.causeId ?? null,
            causeFreeText: matter.causeFreeText ?? null,
            claimAmount:
              matter.claimAmount === null || matter.claimAmount === undefined ? null : Number(matter.claimAmount),
            ourStanding: matter.ourStanding ?? null,
            teamAccessRestricted: restricted
          }}
          currentProcedure={currentProcedure}
          parties={procedureParties}
          currentOwnerId={matter.ownerId}
          currentMembers={matter.members.map((m) => ({
            userId: m.userId,
            role: m.role,
            name: m.user.name
          }))}
          userOptions={userOptions}
          customFieldDefs={customFieldDefs}
          customValues={customValues}
          canEditMatterInfo={canEditMatterInfo}
          canManageTeam={canOwnThisMatter}
          canManageProcedure={Boolean(currentProcedure && canAssociateThisMatter)}
        />
      )}
    </div>
  );
}

type ProcedureItem = MatterPayload["procedures"][number];

function deleteProcedureWarning(procedure: ProcedureItem, label: string): string {
  const parts: string[] = [];
  if (procedure.deadlines.length > 0) parts.push(`${procedure.deadlines.length} 条期限`);
  if (procedure.hearings.length > 0) parts.push(`${procedure.hearings.length} 场开庭`);

  if (parts.length === 0) {
    return `确定删除程序「${label}」？该程序下暂无期限和开庭记录。`;
  }
  return (
    `确定删除程序「${label}」？\n\n` +
    `该程序下的 ${parts.join("、")} 将被一并删除，此操作不可撤销。\n` +
    `（材料不会被删除，仅解除与本程序的关联。）`
  );
}

/**
 * 财务卡展示收支、合同文件及申请。
 */
function FinanceRail({
  procedureId,
  full,
  rail,
  coverageNode,
  matterId,
  intake,
  finance,
  canReadFinance,
  canManage,
  canAssociate
}: {
  matterId: string;
  coverageNode?: React.ReactNode;
  full: boolean;
  procedureId?: string;
  rail: { files: CaseFile[]; canWrite: boolean; ledgerReady: boolean };
  intake: MatterPayload["intake"];
  finance: FinancePayload;
  canReadFinance: boolean;
  canManage: boolean;
  canAssociate: boolean;
}) {
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [addBillingOpen, setAddBillingOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);

  const { stats, billings, entries } = finance;
  const received = entries
    .filter((e) => e.type === "RECEIVED")
    .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());

  const base = stats.receivable;
  const gotPct = base > 0 ? Math.min(100, Math.round((stats.allocated / base) * 100)) : 0;

  const cells: [string, number, string][] = [
    ["合同额", stats.contractAmount, ""],
    ["已收", stats.received, "green"],
    ["待收", stats.outstanding, "amber"],
    ["已开票", stats.invoiced, "blue"],
    ...(stats.pendingReceived > 0 ? ([["待确认", stats.pendingReceived, "amber"]] as [string, number, string][]) : []),
    ...(stats.cost > 0 ? ([["支出", stats.cost, "red"]] as [string, number, string][]) : [])
  ];

  const feeSummary = intake?.feeType
    ? [
        feeTypeLabel[intake.feeType],
        intake.feeAmount ? formatCurrency(Number(intake.feeAmount)) : null,
        intake.feeSchedule?.trim(),
        intake.contingencyTerms?.trim(),
        intake.feeNote?.trim()
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  const signed = billings.filter(b => b.signedAt && b.status !== "DRAFT");
  const contractFiles = rail.files.map(file => {
    const links = signed.filter(b => file.billingAttachments?.some(a => a.billingId === b.id));
    const pdf = file.mimeType === "application/pdf" || (!file.mimeType && /\.pdf$/i.test(file.name));
    const href = previewUrl(file);
    return (
      <a key={file.id} className="dos-contract-file" href={href ?? `/api/documents/${file.id}/download`}
        title={file.name} target="_blank" rel="noreferrer">
        <span className="dos-file-icon" data-pdf={pdf} aria-hidden>
          <FileSignature size={21} strokeWidth={1.6} />{pdf && <b>PDF</b>}
        </span>
        <span className="min-w-0">
          <strong>{file.name}</strong>
          {links.map(b => <small key={b.id}>{b.title} · 签署于 {formatShortDate(b.signedAt!)}</small>)}
        </span>
        {href ? <span>查看</span> : <span>下载</span>}
      </a>
    );
  });
  const unlinked = signed.filter(b => !rail.files.some(f => f.billingAttachments?.some(a => a.billingId === b.id)));
  const receipts = (
    <>
      {received.map((e) => (
        <div key={`fee-${e.id}`} className="nd-line">
          <span className="k">{e.confirmState === "PENDING" ? "登记实收" : "实收到账"}</span>
          <span className="v">
            {[e.payerOrPayee, e.note, e.method, e.invoiceNo ? `参考发票 ${e.invoiceNo}` : null]
              .filter(Boolean)
              .join(" · ") || "律师费收款"}
          </span>
          <span className="r">
            {e.confirmState === "PENDING" ? <span className="badge b-amber">待确认</span> : null}
            <span className="mono t-mute">{formatShortDate(e.occurredAt)}</span>
            <span
              className={cn(
                "mono font-semibold",
                e.confirmState === "PENDING" ? "text-[var(--amber)]" : "text-[var(--green)]"
              )}
            >
              +{formatCurrency(Number(e.amount))}
            </span>
          </span>
        </div>
      ))}
    </>
  );

  const ledger = `/finance/reconciliation?matterId=${matterId}&from=matter` +
    (procedureId ? "&procedure=" + encodeURIComponent(procedureId) : "");
  const canWrite = canReadFinance && rail.canWrite && canManage;
  return (
    <>
      {(canReadFinance || canAssociate) && (
        <>
        <section className="card preview-finance" aria-label="财务">
          <div className="rail-sec-head">
            <Wallet /> {full ? "委托与财务" : "财务"}
            {canReadFinance && <Link href={ledger} className="link ml-auto">对账分配</Link>}
          </div>
          {full && canReadFinance && <FinanceHero stats={stats} />}
          {canReadFinance && (
            <>
              {!full && <div className="preview-collection">
                {base > 0 && (
                  <div className="preview-ring" role="img" aria-label={`回款率 ${gotPct}%`}>
                    <svg viewBox="0 0 80 80" aria-hidden="true">
                      <circle cx="40" cy="40" r="35" fill="none" stroke="var(--bg-sunken)" strokeWidth="7" />
                      <circle cx="40" cy="40" r="35" fill="none" stroke="var(--teal)" strokeWidth="7"
                        pathLength="100" strokeDasharray={`${Math.max(0, gotPct)} 100`} transform="rotate(-90 40 40)" />
                    </svg>
                    <strong>{gotPct}%</strong>
                    <span>回款率</span>
                  </div>
                )}
                <dl className="preview-money">
                  {cells.map(([label, value, tone]) => (
                    <div key={label} className={tone}>
                      <dt>{label}</dt><dd className="mono">{formatCurrency(value)}</dd>
                    </div>
                  ))}
                </dl>
              </div>}
              <div className="dos-fin-contracts" aria-label="合同文件">
                <div className="dos-contract-heading">
                  <span>{full ? "合同与补充协议" : "合同文件"}</span>
                  {canWrite && (rail.ledgerReady ? (
                    <Link className="link" href={ledger + "&tab=contracts"}>合同管理</Link>
                  ) : (
                    <button type="button" className="link" onClick={() => setAddBillingOpen(true)}>合同/补充协议</button>
                  ))}
                </div>
                {full && billings.map(b => (
                  <div className="dos-agreement" key={b.id}>
                    <strong>{b.title}</strong>
                    <span className={cn("badge", b.status === "ACTIVE" ? "b-teal" : "b-slate")}>
                      {b.status === "DRAFT" ? "草稿" : b.status === "ACTIVE" ? "执行中" : "已结束"}
                    </span>
                    {b.signedAt && b.status !== "DRAFT" && <time>{formatShortDate(b.signedAt)} 签署</time>}
                    <span className="mono ml-auto">{formatCurrency(b.contractAmount)}</span>
                    {b.schedule && <div className="w-full t-xs t-mute">{b.schedule}</div>}
                  </div>
                ))}
                {contractFiles}
                {!full && unlinked.map(b => (
                  <div className="dos-signed" key={b.id}>
                    <span>{b.title}</span><time>{formatShortDate(b.signedAt!)} 签署</time>
                  </div>
                ))}
                {!contractFiles.length && (full || !unlinked.length) && <p className="t-xs t-mute">暂无可查看的合同文件</p>}
                {feeSummary && <details className="dos-terms"><summary>收费约定</summary>{feeSummary}</details>}
                {coverageNode}
                {canWrite && !rail.ledgerReady && <AddBillingSheet open={addBillingOpen} onOpenChange={setAddBillingOpen} matterId={matterId} />}
              </div>
              {received.length > 0 && <details open={full} className="preview-receipts">
                <summary>实收记录 · {received.length}</summary>
                {receipts}
              </details>}
            </>
          )}
          {(canAssociate || (canReadFinance && canManage)) && (
            <div className="preview-actions">
              {canWrite && (rail.ledgerReady ? (
                <Link className="btn btn-secondary btn-sm" href={ledger + "&action=receipt"}><Banknote aria-hidden />登记实收</Link>
              ) : (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReceiptOpen(true)}><Banknote aria-hidden />登记实收</button>
              ))}
              {canReadFinance && canManage && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setInvoiceOpen(true)}><FileSpreadsheet aria-hidden />申请开票</button>
              )}
              {canAssociate && <Link className="btn btn-secondary btn-sm" href={`/approvals/reimbursements/new?matterId=${matterId}`}><Receipt aria-hidden />申请报销</Link>}
            </div>
          )}
          {canWrite && !rail.ledgerReady && <AddFeeEntrySheet open={receiptOpen} onOpenChange={setReceiptOpen} matterId={matterId} billings={billings} />}
          {canReadFinance && canManage && <InvoiceRequestSheet open={invoiceOpen} onOpenChange={setInvoiceOpen} matterId={matterId} />}
        </section>
        </>
      )}
    </>
  );
}

/** 委托与财务：收费概览（大号数字 + 回款进度） */
function FinanceHero({ stats }: { stats: FinancePayload["stats"] }) {
  const outstanding = stats.outstanding;
  const base = stats.receivable;
  const received = base > 0 ? Math.min(100, Math.round((stats.allocated / base) * 100)) : 0;
  const pending = base > 0 ? Math.min(100 - received, Math.round((outstanding / base) * 100)) : 0;
  const money = (n: number) => (n > 0 ? `¥${n.toLocaleString("zh-CN")}` : "—");
  const cells: [string, number, string][] = [
    ["合同额", stats.contractAmount, ""],
    ["已收", stats.received, "green"],
    ["待收", outstanding, "amber"],
    ["已开票", stats.invoiced, "blue"],
    ...(stats.pendingReceived > 0 ? [["待确认实收", stats.pendingReceived, "amber"] as [string, number, string]] : []),
    ...(stats.cost > 0 ? [["支出", stats.cost, "red"] as [string, number, string]] : [])
  ];
  return (
    <section className="dos-fin-hero" aria-label="收费概览">
      <div className="dos-fin-cells">
        {cells.map(([k, v, tone]) => (
          <div key={k} className={cn("dos-fin-cell", tone)}>
            <span className="k">{k}</span>
            <span className="v">{money(v)}</span>
          </div>
        ))}
      </div>
      {base > 0 ? (
        <div className="dos-fin-bar">
          <div className="track" aria-hidden>
            <i className="got" style={{ width: `${received}%` }} />
            <i className="due" style={{ width: `${pending}%` }} />
          </div>
          <div className="legend">
            <span><b className="dot got" />回款 {received}%</span>
            <span><b className="dot due" />待收 {pending}%</span>
            <span className="t-mute">按有效应收核销计算</span>
          </div>
        </div>
      ) : (
        <p className="t-xs t-mute" style={{ margin: "10px 0 0" }}>尚无有效应收，暂不计算核销进度</p>
      )}
    </section>
  );
}

function MatterStickyBar({ title, procedure, label }: {
  title: string;
  procedure: ProcedureItem | null;
  label: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const [rect, setRect] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      setRect({ left: box.left, width: box.width });
    };
    measure();
    window.addEventListener("resize", measure);
    const onScroll = () => {
      setPinned(el.getBoundingClientRect().top < 60);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  const deadlines = (procedure?.deadlines ?? []).filter(d => !d.completed)
    .sort((a, b) => +new Date(a.dueAt) - +new Date(b.dueAt));
  const deadline = deadlines.find(d => daysFromToday(d.dueAt) >= 0) ?? deadlines[0];
  const hearing = (procedure?.hearings ?? []).filter(h => +new Date(h.startsAt) > Date.now())
    .sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt))[0];
  const caseNumber = [label, procedure?.caseNumber].filter(Boolean).join(" · ");
  const days = deadline ? daysFromToday(deadline.dueAt) : null;
  const deadlineTone =
    days === null ? "" : days < 0 || days <= 3 ? "text-[var(--red)]" : days <= 7 ? "text-[var(--amber)]" : "text-[var(--t-muted)]";
  const deadlineText =
    days === null ? "" : days < 0 ? `逾期 ${-days} 天` : days === 0 ? "今天到期" : `剩 ${days} 天`;

  return (
    <div ref={wrapRef} className="h-0 w-full" aria-hidden={!pinned}>
      {pinned && rect && (
        <div className="fixed top-[58px] z-10" style={{ left: rect.left, width: rect.width }}>
          <div className="flex items-center gap-2.5 rounded-[10px] border border-[var(--bd-hair)] bg-[var(--bg-glass)] px-3 py-1.5 shadow-[var(--sh-hover)] backdrop-blur-xl">
            <span className="min-w-0 truncate text-[13px] font-semibold" title={title}>
              {title}
            </span>
            {caseNumber && (
              <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground tabular md:inline">
                {caseNumber}
              </span>
            )}
            <button
              type="button"
              className="ml-auto flex shrink-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-[11px] hover:opacity-80"
              title="定位至全案节点"
              onClick={() => document.getElementById("matter-view")?.scrollIntoView?.({ behavior: "smooth", block: "start" })}
            >
              {deadline ? (
                <span className={cn("inline-flex items-center gap-1", deadlineTone)}>
                  <Clock3 className="h-3 w-3" />
                  <span className="max-w-[160px] truncate">{deadline.confirmStatus === "PENDING" && "待核 · "}{deadline.title}</span>
                  <span className="font-mono tabular">
                    {formatMonthDay(deadline.dueAt)} · {deadlineText}
                  </span>
                </span>
              ) : (
                <span className="hidden text-muted-foreground sm:inline">本程序无未完成期限</span>
              )}
              {hearing && (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Gavel className="h-3 w-3" />
                  <span className="font-mono tabular">
                    开庭 {formatMonthDay(hearing.startsAt)} {shTime(hearing.startsAt)}
                  </span>
                </span>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function daysFromToday(date: Date) {
  return shDaysFromToday(date);
}

function formatShortDate(date: Date) {
  return shDayKey(date);
}

function formatMonthDay(date: Date) {
  return shMonthDay(date);
}

function clientTypeToPartyType(type: ClientType) {
  if (type === "INDIVIDUAL") return "NATURAL_PERSON";
  if (type === "COMPANY") return "COMPANY";
  return "OTHER_ORG";
}

function buildProcedurePartyOptions(matter: MatterPayload) {
  const parties = [...matter.parties];
  const seenClientNames = new Set(
    parties.filter((party) => party.role === "CLIENT_PARTY").map((party) => party.name.trim())
  );
  const clients = [
    ...(matter.primaryClient ? [matter.primaryClient] : []),
    ...matter.clientLinks.map((link) => link.client)
  ];
  const seenClientIds = new Set<string>();

  for (const client of clients) {
    if (seenClientIds.has(client.id) || seenClientNames.has(client.name.trim())) continue;
    seenClientIds.add(client.id);
    parties.push({
      id: `client:${client.id}`,
      matterId: matter.id,
      intakeId: null,
      role: "CLIENT_PARTY",
      standing: null,
      ordinal: 0,
      name: client.name,
      partyType: clientTypeToPartyType(client.type),
      idType: client.idType,
      idNumber: client.type === "INDIVIDUAL" ? client.idNumber : null,
      phone: null,
      address: null,
      legalRep: null,
      contactName: null,
      enterpriseId: null,
      enterpriseSocialCode: client.type === "INDIVIDUAL" ? null : client.idNumber,
      enterpriseName: client.type === "INDIVIDUAL" ? null : client.name,
      formerNames: client.type === "INDIVIDUAL" ? [] : ((client as { formerNames?: string[] }).formerNames ?? []),
      enterpriseBoundAt: null,
      notes: "案件关联客户",
      createdAt: new Date(),
      updatedAt: new Date()
    });
  }

  return parties;
}

export type { MatterPayload, UserOption };
