"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Inbox, Gavel, Clock, CheckCircle2, Trash2, Link as LinkIcon, Briefcase, ExternalLink, Phone, Loader2, Sparkles, AlertCircle, ArrowRight, CalendarClock, FileCheck2, FileDigit, FileDown, KeyRound, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from "@/components/ui/command";
import { SourceProgressLine } from "@/components/matters/source-progress";
import { dispositionReasons } from "@/lib/sms/disposition";
import { Textarea } from "@/components/ui/textarea";
import { cn, formatDateTime } from "@/lib/utils";
import {
  extractSmsAttachments,
  matchSmsToMatter,
  markSmsProcessed,
  deleteSms,
  uploadSmsInboundFile
} from "@/server/sms/actions";
import {
  SMS_TYPE_CN,
  SMS_TYPE_ACCENT,
  SMS_STATE_CN,
  SMS_STATE_ACCENT,
  SMS_FILE_STATE_CN,
  SMS_FILE_SOURCE_CN,
  SMS_ANALYSIS_CN,
  SMS_SUGGESTION_CN,
  type SmsRow,
  type MatterOption,
  type ParsedJson
} from "./sms-types";
import { NoticeReview } from "./notice-review";
import { prepareHearingChange, retryInboundFiling, analyzeSmsInboundFiles, decideSmsSuggestions } from "@/server/sms/confirm-actions";
import { canInferProcedure, matchProceduresByCaseNumber } from "@/lib/sms/procedure-match";
import { procedureTypeLabel } from "@/lib/enums";
import { SmsPasteDialog } from "./sms-paste-dialog";
import {
  BackfillCaseNumberDialog,
  GenerateHearingDialog,
  GenerateDeadlineDialog
} from "./sms-actions-dialogs";
import { matterHref } from "@/lib/matters/route";
import { PageHeader } from "@/components/patterns/moan";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { useTopbarAction } from "@/components/layout/topbar-action";
import { useSearchParams, useRouter } from "next/navigation";
import { actionErrorMessage } from "@/lib/action-error";
import { SourceServiceEventDialog, type SourceServiceEventTarget } from "@/components/matters/source-service-event-dialog";

type Tab = "unprocessed" | "needsManual" | "needsMatch" | "processed";

type SmsDraft = {
  note?: string;
  procChoice?: Record<string, string>;

};

export function InboxView({
  unprocessed,
  processed,
  needsManual,
  needsMatch,
  canSchedule=true,
  matters
}: {
  unprocessed: SmsRow[];
  processed: SmsRow[];
  /** v0.48: 电子送达待人工处理（需登录/验证码/未关联案件） */
  needsManual: SmsRow[];
  /** B1 私有来件区：已取件、未匹配案件（先取件后匹配） */
  needsMatch?: SmsRow[];
  canSchedule?:boolean;
  matters: MatterOption[];
}) {
  // 顶栏短信入口点「去处理」带 ?focus=<id> 过来：自动切到该条所在页签并高亮滚动到它
  const focusId = useSearchParams().get("focus");
  const focusTab: Tab | null = focusId
    ? unprocessed.some((s) => s.id === focusId)
      ? "unprocessed"
      : needsManual.some((s) => s.id === focusId)
        ? "needsManual"
        : (needsMatch ?? []).some((s) => s.id === focusId)
          ? "needsMatch"
          : processed.some((s) => s.id === focusId)
            ? "processed"
            : null
    : null;
  const [tab, setTab] = useState<Tab>(focusTab ?? (unprocessed.length > 0 ? "unprocessed" : "processed"));
  const [chosenId, setChosenId] = useState(focusId);
  const [keyword, setKeyword] = useState("");
  // 只在当前收件箱保留未提交的内容，不写入本机存储或业务库。
  const [drafts, setDrafts] = useState(() => new Map<string, SmsDraft>());
  function updateDraft(id: string, patch: SmsDraft) {
    setDrafts(prev => new Map(prev).set(id, { ...prev.get(id), ...patch }));
  }
  const [pasteOpen, setPasteOpen] = useState(false);
  const [hearingTarget, setHearingTarget] = useState<{
    sms: SmsRow;
    matter: NonNullable<SmsRow["matchedMatter"]>;
  } | null>(null);
  const [deadlineTarget, setDeadlineTarget] = useState<{
    sms: SmsRow;
    matter: NonNullable<SmsRow["matchedMatter"]>;
  } | null>(null);
  const [backfillTarget, setBackfillTarget] = useState<{
    sms: SmsRow;
    matter: NonNullable<SmsRow["matchedMatter"]>;
  } | null>(null);
  const [serviceEventTarget, setServiceEventTarget] = useState<SourceServiceEventTarget | null>(null);

  const rows = tab === "unprocessed" ? unprocessed : tab === "needsManual" ? needsManual : tab === "needsMatch" ? (needsMatch ?? []) : processed;

  const search = keyword.trim().toLowerCase();
  const visible = rows.filter(sms => {
    if (!search) return true;
    const parsed = normalizeParsedJson(sms);
    return [
      sms.rawText, sms.matchedMatter?.title, sms.matchedMatter?.internalCode, SMS_TYPE_CN[sms.smsType],
      parsed.court, parsed.summary, ...parsed.caseNumbers
    ].some(value => typeof value === "string" && value.toLowerCase().includes(search));
  });
  const active = visible.find(sms => sms.id === chosenId) ?? visible[0];
  useEffect(() => {
    if (!focusId) return;
    setChosenId(focusId);
    setKeyword("");
    if (focusTab) setTab(focusTab);
  }, [focusId, focusTab]);

  useTopbarAction({ label: "粘贴短信", onClick: () => setPasteOpen(true) }, []);

  useEffect(() => {
    if (!focusId || active?.id !== focusId) return;
    const el = document.getElementById(`sms-${focusId}`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.classList.add("sms-focus");
    const timer = setTimeout(() => el.classList.remove("sms-focus"), 2400);
    return () => clearTimeout(timer);
  }, [focusId, tab, active?.id]);

  return (
    <div className="oa-inbox space-y-4">
      <PageHeader
        className="!mb-0"
        title="法院短信"
        sub="核对短信原文和来件，登记送达、开庭或待核期限"
      />

      {/* Tab */}
      <div className="oa-line flex-wrap">
        <div className="segmented">
          <TabBtn active={tab === "unprocessed"} onClick={() => setTab("unprocessed")}>
            待处理
            <Count n={unprocessed.length} hot={unprocessed.length > 0} />
          </TabBtn>
          <TabBtn active={tab === "needsManual"} onClick={() => setTab("needsManual")}>
            待人工
            <Count n={needsManual.length} hot={needsManual.length > 0} />
          </TabBtn>
          <TabBtn active={tab === "needsMatch"} onClick={() => setTab("needsMatch")}>
            待匹配
            <Count n={(needsMatch ?? []).length} hot={(needsMatch ?? []).length > 0} />
          </TabBtn>
          <TabBtn active={tab === "processed"} onClick={() => setTab("processed")}>
            已处理
            <Count n={processed.length} />
          </TabBtn>
        </div>
        <label className="mo-toolbar-input">
          <Inbox aria-hidden />
          <input type="search" value={keyword} onChange={e => setKeyword(e.target.value)}
            placeholder="搜索当前列表的短信、案号或案件" aria-label="筛选法院来件" />
        </label>
      </div>

      <div className={cn("card overflow-hidden",visible.length > 0 && "oa-review")}>
        {visible.length > 0 && <div className="oa-review-list" aria-label="法院来件队列">
          {visible.map(sms => {
            const parsed = normalizeParsedJson(sms);
            return <button key={sms.id} type="button" className="oa-queue-item" aria-pressed={active?.id === sms.id}
              onClick={() => {
                setChosenId(sms.id);
                if (window.matchMedia?.("(max-width: 1020px)").matches) {
                  requestAnimationFrame(() => document.getElementById("sms-" + sms.id)?.scrollIntoView({block:"start"}));
                }
              }}>
              <span className="oa-line"><span className="badge b-teal">{SMS_TYPE_CN[sms.smsType]}</span>
                <span className="t-xs">{formatDateTime(new Date(sms.receivedAt))}</span></span>
              <strong>{parsed.court || sms.matchedMatter?.title || "法院来件"}</strong>
              <span className="line-clamp-2">{parsed.summary || sms.rawText}</span>
              <span className="oa-line"><span className="truncate">{sms.matchedMatter?.title ?? "未匹配案件"}</span>
                {sms.processingState && <span className="badge b-slate shrink-0">{SMS_STATE_CN[sms.processingState]}</span>}</span>
            </button>
          })}
        </div>}
        {visible.length === 0 ? (
          <div className="ll-surface rounded-lg border border-border p-12 text-center text-sm text-muted-foreground">
            <Inbox className="mx-auto mb-2 h-6 w-6 opacity-40" />
            {search ? "没有匹配的来件，请调整搜索条件" : tab === "unprocessed"
              ? "无待处理短信"
              : tab === "needsManual"
                ? "没有需要人工处理的电子送达"
                : tab === "needsMatch"
                  ? "没有待匹配案件的来件（文件已安全保存在您的私有来件区）"
                  : "暂无已处理记录"}
          </div>
        ) : (
          <div className="oa-reader oa-letter">
          {rows.map((sms) => (
            <div key={sms.id} hidden={active?.id !== sms.id}>
            <SmsCard canSchedule={canSchedule}
              key={sms.id}
              domId={`sms-${sms.id}`}
              sms={sms}
              draft={drafts.get(sms.id)}
              onDraftChange={patch => updateDraft(sms.id, patch)}
              matters={matters}
              onGenerateHearing={() => {
                if (sms.matchedMatter) setHearingTarget({ sms, matter: sms.matchedMatter });
              }}
              onGenerateDeadline={() => {
                if (sms.matchedMatter) setDeadlineTarget({ sms, matter: sms.matchedMatter });
              }}
              onBackfillCaseNumber={() => {
                if (sms.matchedMatter) setBackfillTarget({ sms, matter: sms.matchedMatter });
              }}
              onRegisterServiceEvent={() => {
                if (!sms.matchedMatter) return;
                const parsed = normalizeParsedJson(sms);
                setServiceEventTarget({
                  sourceType: "SMS",
                  smsId: sms.id,
                  summary: parsed.summary,
                  matterTitle: `${sms.matchedMatter.internalCode} ${sms.matchedMatter.title}`,
                  procedures: sms.matchedMatter.procedures,
                  files: (sms.inboundFiles ?? []).map((f) => ({
                    id: f.id,
                    label: f.displayName ?? f.originalName,
                    docType: f.docType
                  }))
                });
              }}
            />
            </div>
          ))}
          </div>
        )}
      </div>

      <SmsPasteDialog open={pasteOpen} onOpenChange={setPasteOpen} />

      {hearingTarget && (
        <GenerateHearingDialog
          open
          onOpenChange={(o) => !o && setHearingTarget(null)}
          sms={hearingTarget.sms}
          matter={hearingTarget.matter}
        />
      )}
      {deadlineTarget && (
        <GenerateDeadlineDialog
          open
          onOpenChange={(o) => !o && setDeadlineTarget(null)}
          sms={deadlineTarget.sms}
          matter={deadlineTarget.matter}
        />
      )}
      {backfillTarget && (
        <BackfillCaseNumberDialog
          open
          onOpenChange={(o) => !o && setBackfillTarget(null)}
          sms={backfillTarget.sms}
          matter={backfillTarget.matter}
        />
      )}
      <SourceServiceEventDialog target={serviceEventTarget} onClose={() => setServiceEventTarget(null)} />
    </div>
  );
}

function TabBtn({
  active,
  onClick,
  children
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn("seg", active && "active")}
    >
      {children}
    </button>
  );
}

function Count({ n, hot }: { n: number; hot?: boolean }) {
  if (n === 0) return null;
  return (
    <span
      className={cn(
        "ml-1 inline-flex items-center justify-center rounded-full px-1.5 font-mono text-[10px]",
        hot ? "bg-[var(--amber-bg)] text-[var(--amber)]" : "bg-muted/60 text-muted-foreground"
      )}
    >
      {n}
    </span>
  );
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function SmsCard({
  canSchedule,
  sms,
  draft,
  onDraftChange,
  domId,
  matters,
  onGenerateHearing,
  onGenerateDeadline,
  onBackfillCaseNumber,
  onRegisterServiceEvent
}: {
  sms: SmsRow;
  draft?: SmsDraft;
  canSchedule:boolean;
  onDraftChange: (patch: SmsDraft) => void;
  domId?: string;
  matters: MatterOption[];
  onGenerateHearing: () => void;
  onGenerateDeadline: () => void;
  onBackfillCaseNumber: () => void;
  onRegisterServiceEvent: () => void;
}) {
  const parsed = normalizeParsedJson(sms);
  const accent = SMS_TYPE_ACCENT[sms.smsType];
  const [pending, startTransition] = useTransition();
  const [reviewIds,setReviewIds]=useState<string[]>([]);
  const [showRaw, setShowRaw] = useState(false);
  const [uploading, setUploading] = useState(false);
  const router = useRouter();
  const note = draft?.note ?? "";
  const reasons = dispositionReasons(sms);
  const linked = Boolean(sms.generatedDeadlineId || sms.generatedHearingId || sms.progress?.registered);
  const onMarkProcessed = () =>
    startTransition(async () => {
      try {
        await markSmsProcessed({ id: sms.id, note });
        toast.success("已标记处理");
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "失败");
      }
    });

  const onDelete = async () => {
    if (!(await confirmDialog({ title: "删除这条短信记录？", description: "删除后不可在列表中恢复。", confirmText: "删除", danger: true }))) return;
    startTransition(async () => {
      try {
        await deleteSms({ id: sms.id });
        toast.success("已删除");
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "失败");
      }
    });
  };

  // v0.51: 解析出新案号 + 案件里有缺案号的程序 → 可回填
  const usedCaseNumbers = new Set(
    (sms.matchedMatter?.procedures ?? []).map((p) => p.caseNumber).filter(Boolean) as string[]
  );
  const canBackfillCaseNumber = Boolean(
    sms.matchedMatter &&
      parsed.caseNumbers.some((n) => !usedCaseNumbers.has(n)) &&
      sms.matchedMatter.procedures.some((p) => !p.caseNumber)
  );

  const onExtractAttachments = () =>
    startTransition(async () => {
      try {
        const res = await extractSmsAttachments({ id: sms.id });
        const downloaded = res.attachmentResults.filter((r) => r.status === "DOWNLOADED").length;
        const needsManual = res.attachmentResults.filter((r) => r.status === "LOGIN_REQUIRED").length;
        toast.success(
          downloaded > 0
            ? `已提取 ${downloaded} 个附件`
            : needsManual > 0
              ? "送达入口需要人工处理"
              : "附件提取已完成"
        );
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "提取失败");
      }
    });

  return (
    <div id={domId} className="ll-surface rounded-lg border border-border p-4">
      {/* 头：类型徽 + 法院 + 案号 + 时间 + 来源标 */}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span
          className="rounded-full px-2 py-0.5 text-[10px] font-medium"
          style={{ background: `${accent}1A`, color: accent }}
        >
          {SMS_TYPE_CN[sms.smsType]}
        </span>
        {sms.processingState && sms.processingState !== "READY_FOR_REVIEW" && (
          <span
            className="rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{ background: `${SMS_STATE_ACCENT[sms.processingState]}14`, color: SMS_STATE_ACCENT[sms.processingState] }}
          >
            {SMS_STATE_CN[sms.processingState]}
          </span>
        )}
        {parsed.court && <span className="text-foreground/80">{parsed.court}</span>}
        {parsed.caseNumbers.length > 0 && (
          <span className="font-mono text-[10px] text-muted-foreground">
            {parsed.caseNumbers.join("、")}
          </span>
        )}
        <span className="ml-auto font-mono text-[10px] text-muted-foreground">
          {formatDateTime(new Date(sms.receivedAt))}
        </span>
      </div>

      {Boolean((sms.parsedJson as {triage?:unknown})?.triage)&&<p className="mt-2 text-sm text-muted-foreground">
        代收人　{String((sms.parsedJson as {triage:{from:string}}).triage.from)}　{String((sms.parsedJson as {triage:{note:string}}).triage.note||"")}
      </p>}
      <SourceProgressLine progress={sms.progress} />
      {!sms.processed&&sms.matchedMatter&&sms.inboundFiles.some(f=>f.state==="PENDING_REVIEW"&&!f.documentId)&&
        <Button disabled={pending} variant="outline" size="sm" onClick={()=>startTransition(async()=>{
          try{const n=await retryInboundFiling(sms.id);if(n)toast.success(`已入卷 ${n} 份`);else toast.warning("暂无成功入卷的文件，请核对文件和授权");router.refresh();}
          catch(e){toast.error(actionErrorMessage(e));}
        })}>重试未入卷附件</Button>}
      {sms.generatedHearingId && <p className="mt-2 text-xs">已关联开庭，请在案件和日程中核对最新安排。</p>}
      {sms.processed && <p className="mt-2 break-words text-xs text-muted-foreground">
        {sms.receivedBy.name} · {sms.processedAt && formatDateTime(new Date(sms.processedAt))} 已处理
        {sms.processingNote && ` · ${sms.processingNote}`}
      </p>}
      {/* 摘要 + AI 增强字段 */}
      <div className="mt-2 space-y-1">
        <div className="flex items-start gap-2">
          {parsed.aiEnriched && (
            <span
              className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary"
              title="AI 增强解析"
            >
              <Sparkles className="h-3 w-3" />
              AI
            </span>
          )}
          <p className="line-clamp-2 text-[13px] text-foreground/85">{parsed.summary}</p>
        </div>
        {parsed.action && (
          <div className="flex items-baseline gap-1.5 text-[12px]">
            <ArrowRight className="h-3 w-3 shrink-0 text-primary/70" />
            <span className="text-muted-foreground">应对：</span>
            <span className="text-foreground/90">{parsed.action}</span>
            {parsed.urgency && <UrgencyBadge level={parsed.urgency} />}
          </div>
        )}
      </div>

      {/* 字段栏 */}
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {parsed.hearingDate && (
          <Field icon={<Gavel className="h-3 w-3" />}>开庭：{parsed.hearingDate}</Field>
        )}
        {parsed.courtRoom && <Field>{parsed.courtRoom}</Field>}
        {parsed.judge && <Field>法官：{parsed.judge}</Field>}
        {parsed.clerk && <Field>书记员：{parsed.clerk}</Field>}
        {parsed.phones.map((p) => (
          <Field key={p} icon={<Phone className="h-3 w-3" />}>
            <a href={`tel:${p}`} className="hover:text-foreground">
              {p}
            </a>
          </Field>
        ))}
        {parsed.appealDeadline && <Field>上诉期：{parsed.appealDeadline}</Field>}
        {parsed.judgmentDate && <Field>判决日：{parsed.judgmentDate}</Field>}
        {parsed.urls.length > 0 &&
          parsed.urls.map((u, i) => (
            <Field key={u} icon={<ExternalLink className="h-3 w-3" />}>
              <a
                href={u}
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline"
              >
                {parsed.platforms[i] ?? `链接 ${i + 1}`}
              </a>
            </Field>
          ))}
      </div>

      {parsed.importantItems.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground/80">
            <CalendarClock className="h-3.5 w-3.5 text-primary" />
            短信解析线索 · 日期请核对原文
          </div>
          <div className="grid gap-1.5 md:grid-cols-2">
            {parsed.importantItems.slice(0, 4).map((item, i) => (
              <div
                key={`${item.kind}-${item.dateText ?? i}-${i}`}
                className="rounded-md bg-muted/30 px-2.5 py-2"
              >
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="font-medium text-foreground/85">{item.title}</span>
                  {item.dateText && (
                    <span className="text-[11px] text-muted-foreground">原文日期 {item.dateText}</span>
                  )}
                </div>
                <p className="mt-0.5 line-clamp-1 text-[10px] text-muted-foreground">
                  {item.sourceText}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* B1 来件文件清单：自动取件与人工补传统一列出，逐件状态（v3 §3.2「文件」块） */}
      {sms.inboundFiles?.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground/80">
            <FileCheck2 className="h-3.5 w-3.5 text-primary" />
            来件文件（{sms.inboundFiles.filter(f => f.state === "FILED").length}/{sms.inboundFiles.length} 已入卷）
          </div>
          <div className="space-y-1">
            {sms.inboundFiles.map((f) => (
              <div key={f.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-[11px]">
                <span className="font-medium text-foreground/85">{f.displayName ?? f.originalName}</span>
                {f.documentId&&<a href={`/api/documents/${f.documentId}/download?inline=1`} target="_blank" rel="noreferrer" className="text-primary underline">查看原件</a>}
                {(f.analysisState==="FAILED"||f.analysisState==="NEEDS_OCR"||f.analysisError)&&<button type="button" disabled={pending} className="btn btn-secondary btn-sm"
                  onClick={()=>startTransition(async()=>{try{
                    const result=await analyzeSmsInboundFiles({smsId:sms.id,fileIds:[f.id]});
                    if(result.results[0]?.state==="ANALYZED")toast.success("已重新阅读，请核对阅读范围");else toast.warning("未完成阅读，请核对服务配置或手工登记");
                    router.refresh();
                  }catch(e){toast.error(actionErrorMessage(e));}})}>重试阅读</button>}
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{SMS_FILE_STATE_CN[f.state]}</span>
                <span className="text-[10px] text-muted-foreground">{SMS_FILE_SOURCE_CN[f.uploadSource]}</span>
                {f.analysisState && f.analysisState !== "PENDING" && (
                  <span className={`rounded px-1.5 py-0.5 text-[10px] ${f.analysisState === "ANALYZED" ? "bg-emerald-50 text-emerald-700" : f.analysisState === "NEEDS_OCR" || f.analysisState === "FAILED" ? "bg-amber-50 text-amber-700" : "bg-muted text-muted-foreground"}`} title={f.analysisError ?? undefined}>{SMS_ANALYSIS_CN[f.analysisState] ?? f.analysisState}{f.docType ? ` · ${f.docType}` : ""}</span>
                )}
                {f.analysisError&&<span className="text-xs text-amber-700 break-all">{f.analysisError}</span>}
                <span className="font-mono text-[10px] text-muted-foreground">{(f.size / 1024).toFixed(0)} KB</span>
                <span className="ml-auto font-mono text-[10px] text-muted-foreground">{formatDateTime(f.downloadedAt)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* B2/B3 整理建议：系统已准备好的内容（归属/文件/事项/档案修正），律师核对一次确认（v3 §3.2）。
          文书分类仅供展示、登记即采纳，不在待确认队列（P2-7）；多程序案件的事项建议
          按案号选程序，歧义时逐条指定（P2-8）。 */}
      {(() => {
        const pendingSuggestions = (sms.suggestions ?? []).filter(g => g.status === "PENDING" && g.kind !== "DOC_TYPE");
        const decidedSuggestions = (sms.suggestions ?? []).filter(g => g.status !== "PENDING");
        const analyzable = (sms.inboundFiles ?? []).some(f => f.analysisState === "PENDING" || f.analysisState === "ANALYZING" || f.analysisState === "NEEDS_OCR" || f.analysisState === "FAILED" || !!f.analysisError);
        if (!pendingSuggestions.length && !decidedSuggestions.length && !analyzable) return null;
        const procs = sms.matchedMatter?.procedures ?? [];
        const procLabel = (p: (typeof procs)[number]) => p.customLabel || procedureTypeLabel[p.type];
        // 事项建议的程序归属（与服务端 confirm-core 同一口径）
        const eventProcedure = (g: (typeof pendingSuggestions)[number]) => {
          if (g.kind !== "HEARING" && g.kind !== "DEADLINE") return { needsChoice: false, label: null as string | null };
          const payload = (g.payload ?? {}) as { caseNumbers?: string[] };
          const caseNumbers = payload.caseNumbers?.length ? payload.caseNumbers : parsed.caseNumbers;
          const matched = matchProceduresByCaseNumber(procs, caseNumbers);
          if (!procs.length || canInferProcedure(procs,caseNumbers)) return { needsChoice: false, label: null };
          if (matched.length === 1) return { needsChoice: false, label: procLabel(matched[0]) };
          return { needsChoice: true, label: null };
        };
        // 重新匹配后，不再提交已失效的选择，也不覆盖案号唯一命中的程序。
        const procChoice: Record<string, string> = {};
        for (const suggestion of pendingSuggestions) {
          const id = draft?.procChoice?.[suggestion.id];
          if (id && procs.some(p => p.id === id) && eventProcedure(suggestion).needsChoice) {
            procChoice[suggestion.id] = id;
          }
        }
        const missingTime=(g:(typeof pendingSuggestions)[number])=>g.kind==="HEARING"&&!(g.payload as {timeText?:string}|null)?.timeText;
        const blocked=(g:(typeof pendingSuggestions)[number])=>
          ((g.kind==="HEARING"||g.kind==="DEADLINE")&&!canSchedule) || (eventProcedure(g).needsChoice&&!procChoice[g.id]) ||
          (!(sms.matchedMatter) && (g.kind==="HEARING"||g.kind==="DEADLINE"));
        const unresolvedChoice = pendingSuggestions.every(blocked);
        const decide = (ids: string[], decision: "ACCEPTED" | "REJECTED") =>
          startTransition(async () => {
            if(decision==="ACCEPTED"){setReviewIds(ids);return;}
            try {
              const res=await decideSmsSuggestions({ids,decision});
              toast.success(`已拒绝 ${res.count} 项建议`);
              router.refresh();
            } catch (e) {
              toast.error(e instanceof Error ? actionErrorMessage(e) : "处理失败");
            }
          });
        return (
          <div className="mt-3 border-t border-border pt-3">
            <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px] font-medium text-foreground/80">
              <FileDigit className="h-3.5 w-3.5 text-primary" />
              整理建议（{pendingSuggestions.length} 项待确认）
              {analyzable ? (
                <button type="button" disabled={pending || uploading} className="rounded border border-border px-2 py-0.5 text-[10px] font-normal text-muted-foreground hover:bg-muted/50" onClick={() =>
                  startTransition(async () => {
                    try {
                      const res = await analyzeSmsInboundFiles({ smsId: sms.id });
                      const analyzed = res.results.filter(r => r.state === "ANALYZED").length;
                      const needsOcr = res.results.filter(r => r.state === "NEEDS_OCR").length;
                      toast.success(`已分析 ${analyzed} 个文件（失败 ${res.results.filter(r=>r.state==="FAILED").length} 个）${needsOcr ? `，${needsOcr} 个需人工（阅读服务未配置或不可用）` : ""}，共产生 ${res.results.reduce((n, r) => n + r.suggestionCount, 0)} 项建议`);
                      router.refresh();
                    } catch (e) {
                      toast.error(e instanceof Error ? actionErrorMessage(e) : "分析失败");
                    }
                  })
                }>阅读并整理</button>
              ) : null}
              {pendingSuggestions.length > 1 ? (
                <button type="button" disabled={pending || unresolvedChoice} title={unresolvedChoice ? "请先补全时刻、核对程序及日程权限" : undefined} className="rounded border border-border px-2 py-0.5 text-[10px] font-normal text-primary hover:bg-primary/5 disabled:opacity-50" onClick={() => decide(pendingSuggestions.filter(g=>!blocked(g)).map(g => g.id), "ACCEPTED")}>集中核对</button>
              ) : null}
            </div>
            {reviewIds.length>0&&<NoticeReview sms={sms} ids={reviewIds} initialProcedures={procChoice} onClose={()=>setReviewIds([])}/>}
            <div className="space-y-1.5">
              {pendingSuggestions.map(g => {
                const proc = eventProcedure(g);
                return (
                  <div key={g.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-[11px]">
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">{SMS_SUGGESTION_CN[g.kind] ?? g.kind}</span>
                    <span className="text-foreground/85">
                      {g.kind === "FIELD_CHANGE"
                        ? `${g.fieldKey === "caseNumber" ? "案号" : "法院"}：${g.currentValue || "（空）"} → ${g.suggestedValue}`
                        : g.kind === "MATTER_MATCH"
                          ? `建议归属：${g.suggestedValue}（依据案号 ${g.sourceExcerpt ?? ""}）`
                          : `${g.suggestedValue}`}
                    </span>
                    {g.sourcePage ? <span className="text-[10px] text-muted-foreground">来源第 {g.sourcePage} 页</span> : null}
                    {missingTime(g)&&<span className="text-xs text-amber-700">时刻待核</span>}
                    {(g.kind==="DEADLINE"||g.kind==="HEARING")&&!canSchedule&&<span>请由有日程办理权限的经办人处理</span>}
                    {proc.label ? <span className="text-[10px] text-muted-foreground">程序：{proc.label}</span> : null}
                    {proc.needsChoice ? (
                      <Select
                        value={procChoice[g.id] ?? ""}
                        onValueChange={(v) => onDraftChange({ procChoice: { ...procChoice, [g.id]: v } })}
                      >
                        <SelectTrigger aria-label="选择程序" className="h-7 w-44 bg-card px-2 py-0.5 text-[11px]">
                          <SelectValue placeholder="指定程序…" />
                        </SelectTrigger>
                        <SelectContent>
                          {procs.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {procLabel(p)}{p.caseNumber ? ` · ${p.caseNumber}` : ""}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : null}
                    <span className="ml-auto flex gap-1.5">
                      <button type="button" disabled={pending || blocked(g)} className="rounded border border-border px-2 py-0.5 text-[10px] text-primary hover:bg-primary/5 disabled:opacity-50" onClick={() => decide([g.id], "ACCEPTED")}>核对并采用</button>
                      <button type="button" disabled={pending} className="rounded border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted/50" onClick={() => decide([g.id], "REJECTED")}>拒绝</button>
                    </span>
                  </div>
                );
              })}
              {decidedSuggestions.length > 0 ? (
                <p className="text-[10px] text-muted-foreground">已处理 {decidedSuggestions.filter(g => g.status === "ACCEPTED").length} 项 · 已拒绝 {decidedSuggestions.filter(g => g.status === "REJECTED").length} 项（拒绝过的建议内容变化时才会重新出现）</p>
              ) : null}
            </div>
          </div>
        );
      })()}

      {/* B1 人工接续：需登录/验证码平台的来件，律师平台下载后补传回本条（v3 §4.2） */}
      {sms.processingState === "NEEDS_MANUAL_FETCH" && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="text-[11px] text-muted-foreground">
            平台需登录 / 验证码时：打开链接完成必要步骤后，把下载的文书补传回本条来件
          </span>
          <label className="cursor-pointer rounded-md border border-border px-2.5 py-1 text-[11px] text-foreground/85 transition-colors hover:bg-muted/50">
            {uploading ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : <Upload className="mr-1 inline h-3 w-3" />}
            补传文件
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (!files.length) return;
                setUploading(true);
                const fd = new FormData();
                fd.set("smsId", sms.id);
                files.forEach((f) => fd.append("files", f));
                uploadSmsInboundFile(fd)
                  .then((res) => {
                    toast.success(res.saved.length > 0 ? `已补传 ${res.saved.length} 个文件` : "文件已在本次来件中，未重复保存");
                    if (res.skippedDuplicates.length) toast.info(`重复跳过：${res.skippedDuplicates.join("、")}`);
                    startTransition(() => router.refresh());
                  })
                  .catch((err) => toast.error(err instanceof Error ? actionErrorMessage(err) : "补传失败"))
                  .finally(() => setUploading(false));
              }}
            />
          </label>
        </div>
      )}

      {(parsed.documentLinks.length > 0 || parsed.credentials.length > 0 || parsed.attachmentResults.length > 0) && (
        <div className="mt-3 space-y-2 border-t border-border pt-3">
          {parsed.documentLinks.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground/80">
                <FileDown className="h-3.5 w-3.5 text-primary" />
                电子送达
              </div>
              {parsed.documentLinks.map((link, i) => (
                <div
                  key={`${link.url}-${i}`}
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground"
                >
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {link.platform ?? `送达链接 ${i + 1}`}
                  </a>
                  {link.requiresLogin && (
                    <span className="rounded bg-[var(--amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--amber)]">
                      需登录/校验
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {parsed.credentials.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 text-foreground/75">
                <KeyRound className="h-3 w-3 text-primary" />
                已识别凭证
              </span>
              {parsed.credentials.map((cred, i) => (
                <span
                  key={`${cred.kind}-${cred.valuePreview}-${i}`}
                  className="rounded bg-muted/50 px-1.5 py-0.5 text-[10px]"
                >
                  {cred.label}：{cred.valuePreview}
                </span>
              ))}
            </div>
          )}

          {parsed.attachmentResults.length > 0 && (
            <div className="space-y-1">
              {parsed.attachmentResults.map((result, i) => (
                <AttachmentResultRow key={`${result.url}-${i}`} result={result} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 关联案件 + 操作行 */}
      {!sms.processed && reasons.length > 0 && <div className="mt-3 space-y-1">
        <p className="text-xs text-[var(--amber)]">{reasons.join(" · ")}</p>
        <Textarea aria-label="来件处理说明" rows={2} maxLength={500} value={note}
          onChange={e => onDraftChange({ note: e.target.value })} placeholder="标为已处理前，请说明已登记的事项、转交去向或无需办理的原因" />
      </div>}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {sms.matchedMatter ? (
          <Link
            href={matterHref(sms.matchedMatter)}
            className="group inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/5 px-2 py-1 text-[11px] hover:bg-primary/10"
          >
            <Briefcase className="h-3 w-3 text-primary" />
            <span className="font-mono text-[10px] text-muted-foreground">
              {sms.matchedMatter.internalCode}
            </span>
            <span className="truncate font-medium">{sms.matchedMatter.title}</span>
            {sms.matchedBy === "AUTO_CASE_NUMBER" && (
              <span className="ml-0.5 rounded bg-muted/60 px-1 text-[9px] text-muted-foreground">
                自动
              </span>
            )}
          </Link>
        ) : (
          <MatterPicker sms={sms} matters={matters} />
        )}

        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          className="text-[11px] text-muted-foreground hover:text-foreground"
        >
          {showRaw ? "收起原文" : "查看原文"}
        </button>

        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {!sms.processed && sms.matchedMatter && (
            <>
              {canSchedule && !sms.suggestions.some(r=>r.kind==="HEARING"&&r.status==="PENDING") &&
                <Button variant="outline" size="sm" className="h-7 text-xs" disabled={pending} onClick={()=>startTransition(async()=>{
                  try{await prepareHearingChange(sms.id);router.refresh();toast.success("已加入待核建议，请选择原场次和办理方式");}
                  catch(e){toast.error(actionErrorMessage(e));}
                })}>核对开庭变更</Button>}
              {canSchedule && !/改期|变更|取消|延期|另行通知/.test(sms.rawText) && sms.smsType === "HEARING_NOTICE" && !sms.generatedHearingId && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onGenerateHearing}
                  className="h-7 gap-1 text-[11px]"
                >
                  <Gavel className="h-3 w-3" />
                  生成开庭
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={!canSchedule} onClick={onRegisterServiceEvent}
                className="h-7 gap-1 text-[11px]"
                title="按文书送达事实登记并生成待核法定期限草稿"
              >
                <FileCheck2 className="h-3 w-3" />
                登记送达
              </Button>
              {canSchedule && !sms.generatedDeadlineId && <Button
                size="sm"
                variant="outline"
                onClick={onGenerateDeadline}
                className="h-7 gap-1 text-[11px]"
              >
                <Clock className="h-3 w-3" />
                生成待核期限
              </Button>}
              {canBackfillCaseNumber && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onBackfillCaseNumber}
                  className="h-7 gap-1 text-[11px]"
                  title="把短信解析出的案号回填到缺案号的程序"
                >
                  <FileDigit className="h-3 w-3" />
                  回填案号
                </Button>
              )}
            </>
          )}
          {parsed.urls.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={onExtractAttachments}
              disabled={pending}
              className="h-7 gap-1 text-[11px]"
              title="提取短信中的送达附件（未匹配案件时文件入私有来件暂存，匹配后再转正）"
            >
              {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileDown className="h-3 w-3" />}
              提取附件
            </Button>
          )}
          {!sms.processed && (
            <Button
              size="sm"
              variant="ghost"
              onClick={onMarkProcessed}
              disabled={pending || sms.processingState === "PROCESSING" || (reasons.length > 0 && !note.trim())}
              className="h-7 gap-1 text-[11px]"
            >
              <CheckCircle2 className="h-3 w-3" />
              标为已处理
            </Button>
          )}
          <button
            type="button"
            onClick={onDelete}
            disabled={pending || linked}
            className="text-muted-foreground enabled:hover:text-destructive disabled:opacity-40"
            title={linked ? "已有送达或日程记录，须保留来件凭证" : "删除"}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {showRaw && (
        <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted/30 p-3 font-sans text-[11px] leading-relaxed text-foreground/80">
          {sms.rawText}
        </pre>
      )}
    </div>
  );
}

function Field({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      {icon && <span className="text-muted-foreground/70">{icon}</span>}
      {children}
    </span>
  );
}

function normalizeParsedJson(sms: SmsRow): ParsedJson {
  const raw = (sms.parsedJson ?? {}) as Partial<ParsedJson>;
  return {
    smsType: raw.smsType ?? sms.smsType,
    caseNumbers: Array.isArray(raw.caseNumbers) ? raw.caseNumbers : [],
    court: raw.court ?? null,
    dates: Array.isArray(raw.dates) ? raw.dates : [],
    hearingDate: raw.hearingDate ?? null,
    filingDate: raw.filingDate ?? null,
    judgmentDate: raw.judgmentDate ?? null,
    appealDeadline: raw.appealDeadline ?? null,
    courtRoom: raw.courtRoom ?? null,
    judge: raw.judge ?? null,
    clerk: raw.clerk ?? null,
    phones: Array.isArray(raw.phones) ? raw.phones : [],
    amounts: Array.isArray(raw.amounts) ? raw.amounts : [],
    urls: Array.isArray(raw.urls) ? raw.urls : [],
    platforms: Array.isArray(raw.platforms) ? raw.platforms : [],
    importantItems: Array.isArray(raw.importantItems) ? raw.importantItems : [],
    credentials: Array.isArray(raw.credentials) ? raw.credentials : [],
    documentLinks: Array.isArray(raw.documentLinks) ? raw.documentLinks : [],
    attachmentResults: Array.isArray(raw.attachmentResults) ? raw.attachmentResults : [],
    summary: raw.summary ?? sms.rawText.slice(0, 80),
    aiEnriched: raw.aiEnriched,
    action: raw.action ?? null,
    urgency: raw.urgency ?? null
  };
}

function AttachmentResultRow({ result }: { result: ParsedJson["attachmentResults"][number] }) {
  const meta = {
    DOWNLOADED: { label: "已保存", color: "text-[var(--green)]", bg: "bg-[var(--green-bg)]" },
    ALREADY_DOWNLOADED: { label: "已存在", color: "text-[var(--green)]", bg: "bg-[var(--green-bg)]" },
    LOGIN_REQUIRED: { label: "待人工", color: "text-[var(--amber)]", bg: "bg-[var(--amber-bg)]" },
    SKIPPED_NO_MATTER: { label: "未关联", color: "text-[var(--amber)]", bg: "bg-[var(--amber-bg)]" },
    NO_FILE_FOUND: { label: "未发现", color: "text-muted-foreground", bg: "bg-muted/50" },
    UNSUPPORTED_TYPE: { label: "不支持", color: "text-muted-foreground", bg: "bg-muted/50" },
    FAILED: { label: "失败", color: "text-destructive", bg: "bg-destructive/10" },
    PENDING: { label: "待提取", color: "text-muted-foreground", bg: "bg-muted/50" }
    // parsedJson 来自 DB JSON，status 可能是历史版本写入的未知值，需兜底
  }[result.status] ?? { label: "未知", color: "text-muted-foreground", bg: "bg-muted/50" };

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
      <span className={cn("rounded px-1.5 py-0.5 text-[10px]", meta.bg, meta.color)}>
        {meta.label}
      </span>
      {result.documentId ? (
        <a
          href={`/api/documents/${result.documentId}/download`}
          className="inline-flex items-center gap-1 text-primary hover:underline"
        >
          <FileCheck2 className="h-3 w-3" />
          {result.documentName ?? "已保存附件"}
        </a>
      ) : (
        <span className="line-clamp-1">{result.message}</span>
      )}
      {result.documentId && <span className="line-clamp-1">{result.message}</span>}
    </div>
  );
}

function UrgencyBadge({ level }: { level: "HIGH" | "MEDIUM" | "LOW" }) {
  const meta = {
    HIGH: { label: "紧急", color: "#B42318", bg: "rgb(248 113 113 / 0.12)" },
    MEDIUM: { label: "本周", color: "#96650B", bg: "rgb(252 211 77 / 0.15)" },
    LOW: { label: "知悉", color: "#68747F", bg: "rgb(229 229 229 / 0.5)" }
  }[level];
  return (
    <span
      className="ml-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px]"
      style={{ background: meta.bg, color: meta.color }}
    >
      <AlertCircle className="h-2.5 w-2.5" />
      {meta.label}
    </span>
  );
}

// 行内小 Combobox：手动指派 Matter
function MatterPicker({ sms, matters }: { sms: SmsRow; matters: MatterOption[] }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // 双栏切成单栏时，队列会把弹层锚点推到视口下方。
    const keepAnchorVisible = () => {
      const button = trigger.current;
      if (!button) return;
      const bounds = button.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
        button.scrollIntoView({ block: "center", behavior: "instant" });
      }
    };
    window.addEventListener("resize", keepAnchorVisible);
    return () => window.removeEventListener("resize", keepAnchorVisible);
  }, [open]);

  const onPick = (matterId: string) => {
    startTransition(async () => {
      try {
        await matchSmsToMatter({ smsId: sms.id, matterId });
        toast.success("已关联案件");
        setOpen(false);
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "失败");
      }
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          type="button"
          disabled={pending}
          className="inline-flex items-center gap-1 rounded border border-dashed border-border px-2 py-1 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground"
        >
          {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <LinkIcon className="h-3 w-3" />}
          指派案件
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="指派案件" className="w-80 max-w-[calc(100vw-1rem)] p-0" align="start" collisionPadding={8}>
        <Command className="max-h-[var(--radix-popover-content-available-height)]" label="指派案件">
          <CommandInput aria-label="搜索编号或案件名" placeholder="搜索编号或案件名…" />
          <CommandList>
            <CommandEmpty>未找到</CommandEmpty>
            <CommandGroup>
              {matters.map((m) => (
                <CommandItem
                  key={m.id}
                  value={`${m.internalCode} ${m.title}`}
                  onSelect={() => onPick(m.id)}
                >
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {m.internalCode}
                  </span>
                  <span className="ml-2 truncate text-[12px]">{m.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
