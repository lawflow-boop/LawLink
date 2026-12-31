"use client";
import { RelatedDeliveries } from "@/components/matters/related-deliveries";
import type { MergeCandidate } from "@/server/events/core";

/**
 * 送达登记（回执台账）。
 *
 * 登记事实 → 预览可生成的期限 → 勾选规则 → 同事务生成 PENDING 草稿。
 * 草稿的确认、改期、忽略、办结与配套手续在「节点」清单办理，本面板只保留事实登记、更正与作废。
 */
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDateTime } from "@/lib/utils";
import { litigationStandingLabel } from "@/lib/enums";
import { resolveDeadlineReview } from "@/server/deadlines/confirm";
import { serviceEventKindSchema } from "@/lib/service-events/vocab";
import { promptDialog } from "@/components/patterns/confirm-dialog";
import {
  addServiceRules,
  correctServiceEvent,
  listServiceEvents,
  previewServiceEventRules,
  registerServiceEvent,
  voidServiceEvent
} from "@/server/events/actions";
import type { CandidatePreview, ServiceEventView } from "@/server/events/core";
import {
  SERVICE_EVENT_DOC_TYPES,
  SERVICE_EVENT_METHODS,
  SERVICE_EVENT_ROLES,
  serviceEventAwardTypeLabel,
  serviceEventCustodyLabel,
  serviceEventDocTypeLabel,
  serviceEventDomicileLabel,
  serviceEventKindLabel,
  serviceEventMethodLabel,
  serviceEventRoleLabel,
  serviceEventSideLabel,
  serviceEventSourceTypeLabel,
  serviceEventUnrelatedLabel,
  serviceEventVerificationLabel,
  type ServiceEventAwardType,
  type ServiceEventCustody,
  type ServiceEventDocType,
  type ServiceEventDomicile,
  type ServiceEventKind,
  type ServiceEventMethod,
  type ServiceEventRole,
  type ServiceEventSide,
  type ServiceEventUnrelated
} from "@/lib/service-events/vocab";

import { shDayKey, shTime } from "@/lib/ui/sh-time";

function localValue(instant: string | null) {
  return instant ? shDayKey(instant) + "T" + shTime(instant) : "";
}

type FormState = {
  kind: ServiceEventKind;
  docType: string;
  method: string;
  subjectName: string;
  standing: string;
  side: string;
  role: string;
  domicile: string;
  custody: string;
  custodyNote: string;
  awardType: string;
  unrelated: string;
  servedDate: string;
  signedAt: string;
  submittedAt: string;
  factDate: string;
  signedBy: string;
  receiptRef: string;
  notes: string;
  procedureNote: string;
  verified: boolean;
};

const EMPTY_FORM: FormState = {
  kind: "INSTITUTION_SERVICE",
  docType: "JUDGMENT",
  method: "DIRECT",
  subjectName: "",
  standing: "",
  side: "OUR",
  role: "",
  domicile: "UNKNOWN",
  custody: "UNKNOWN",
  custodyNote: "",
  awardType: "UNKNOWN",
  unrelated: "UNKNOWN",
  servedDate: "",
  signedAt: "",
  submittedAt: "",
  factDate: "",
  signedBy: "",
  receiptRef: "",
  notes: "",
  procedureNote: "",
  verified: false
};

/** datetime-local（无时区）按北京时间解释 */
function shInstant(value: string): string | null {
  if (!value) return null;
  const date = new Date(`${value}:00+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function statusLabel(status: string): string {
  return status === "PENDING" ? "待确认" : status === "ADJUSTED" ? "已调整" : "已确认";
}

export function ServiceEventsPanel({
  procedureId,
  canManage,
  version,
  filingPreset,filingOptions=[],registerOpen = false,
  onRegisterOpenChange = () => undefined,
  embedded = false
}: {
  procedureId: string;
  canManage: boolean;
  /** 期限状态指纹：在节点清单确认、改期或办结后变化，触发重新读取 */
  version?: string;
  /** 登记入口在节点清单头部，弹窗开合由页面控制 */
  filingPreset?:string;filingOptions?:{id:string;title:string;pending:boolean;receipt?:string|null}[];
  registerOpen?: boolean;
  onRegisterOpenChange?: (open: boolean) => void;
  /** 嵌入节点卡底部时以紧凑折叠条呈现，不再另起独立白卡 */
  embedded?: boolean;
}) {
  const router = useRouter();
  const [events, setEvents] = useState<ServiceEventView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filingId,setFilingId]=useState(filingPreset??"");
  const [finish,setFinish]=useState(false);
  const [verifyReceipt,setVerifyReceipt]=useState(false);
  const filing=filingOptions.find(o=>o.id===filingId);
  const [form, setForm] = useState<FormState>(filingPreset?{...EMPTY_FORM,kind:"OUR_SUBMISSION",docType:"OTHER"}:EMPTY_FORM);
  const [related,setRelated]=useState<MergeCandidate[]>([]);
  const [choice,setChoice]=useState("");
  const [candidates, setCandidates] = useState<CandidatePreview[] | null>(null);
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const [pending, startTransition] = useTransition();
  const [correcting, setCorrecting] = useState<ServiceEventView | null>(null);
  const [correctForm, setCorrectForm] = useState({ servedDate: "", factDate: "", signedAt: "", submittedAt: "", notes: "", reason: "", verified: false });
  const formRef = useRef(form);
  const [previewError, setPreviewError] = useState("");
  // 预览防抖在定时器触发时读取最新表单；此 effect 声明在预览 effect 之前，先于其更新
  useEffect(() => {
    formRef.current = form;
  }, [form]);

  const reload = async () => {
    try {
      const rows = await listServiceEvents(procedureId);
      setEvents(rows);
      setLoadError(null);
    } catch (err) {
      setLoadError(actionErrorMessage(err) || "读取失败");
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [procedureId, version]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  const previewKey = JSON.stringify([
    form.kind,
    form.docType,
    form.subjectName,
    form.side,
    form.standing,
    form.role,
    form.domicile,
    form.custody,
    form.awardType,
    form.unrelated,
    form.servedDate,
    form.factDate,
    form.signedAt
  ]);

  // 候选规则预览：只读，不落库；按输入防抖，序号防止旧结果覆盖新结果
  useEffect(() => {
    setCandidates(null); setChoice(""); setRelated([]);
    setManual({});
    setPreviewError("");
    if (!registerOpen||formRef.current.kind==="OUR_SUBMISSION") return;
    const current = formRef.current;
    if (!current.subjectName.trim()) {
      setCandidates(null); setChoice(""); setRelated([]);
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const res = await previewServiceEventRules({
          procedureId,
          kind: current.kind,
          docType: current.docType,
          subject: {
            name: current.subjectName.trim(),
            standing: current.standing || null,
            side: current.side as ServiceEventSide,
            role: (current.role || null) as ServiceEventRole | null,
            domicile: current.domicile as ServiceEventDomicile,
            custody: current.custody as ServiceEventCustody,
            awardType: current.awardType as ServiceEventAwardType,
            unrelatedToOriginalJudgment: current.unrelated as ServiceEventUnrelated
          },
          servedDate: current.servedDate || null,
          factDate: current.factDate || null,
          signedAt: shInstant(current.signedAt)
        });
        if (!stale) setCandidates(res.candidates);
      } catch (err) {
        if (!stale) setPreviewError("无法预览，请核对输入。" + actionErrorMessage(err));
      }
    }, 400);
    return () => { stale = true; clearTimeout(timer); };
  }, [registerOpen, previewKey, procedureId]);

  // 勾选口径：系统建议（AUTO）默认勾选；律师手动选择覆盖默认；条件不符者不可选。
  // 继承期间（管辖异议）须与答辩规则同时勾选。
  function baseSelected(c: CandidatePreview): boolean {
    if (!c.selectable) return false;
    return c.ruleId in manual ? manual[c.ruleId] : c.status === "AUTO";
  }
  const baseCodes = new Set((candidates ?? []).filter(baseSelected).map((c) => c.code));
  function isSelected(c: CandidatePreview): boolean {
    if (!baseSelected(c)) return false;
    if (c.inheritsFrom?.length && !c.inheritsFrom.some((code) => baseCodes.has(code))) return false;
    return true;
  }
  const selectedIds = form.kind==="OUR_SUBMISSION"?[]:(candidates ?? []).filter(isSelected).map((c) => c.ruleId);
  const filingLabel=finish&&verifyReceipt?"登记提交、办结并核验回执":finish?"登记提交并办结期限":verifyReceipt?"登记提交并核验回执":"仅登记提交";

  function submitRegister() {
    if (!form.subjectName.trim()) return toast.error("请填写主体");
    if(form.kind==="OUR_SUBMISSION"&&(!form.submittedAt||((finish||verifyReceipt)&&!form.receiptRef.trim())))return toast.error("请核对提交时间，办结或核验时须填写回执或交邮凭证号");
    if(form.kind==="OUR_SUBMISSION"&&(finish||verifyReceipt)&&(!filing||(verifyReceipt&&!filing.receipt)))return toast.error("关联手续已变化，请刷新");
    startTransition(async () => {
      try {
        const result = await registerServiceEvent({
          ...(form.kind==="OUR_SUBMISSION"&&filing&&(finish||verifyReceipt)?{filing:{deadlineId:filing.id,finish,receiptTaskId:verifyReceipt?filing.receipt??undefined:undefined}}:{}),
          procedureId,
          kind: form.kind,
          servedDate: form.kind==="OUR_SUBMISSION"?null:form.servedDate||null,
          signedAt: form.kind==="OUR_SUBMISSION"?null:shInstant(form.signedAt),
          submittedAt: form.kind==="OUR_SUBMISSION"?shInstant(form.submittedAt):null,
          factDate: form.kind==="BACKFILL"?form.factDate||null:null,
          meta: {
            subject: {
              name: form.subjectName.trim(),
              standing: form.standing || null,
              side: form.side as ServiceEventSide,
              role: (form.role || null) as ServiceEventRole | null,
              domicile: form.domicile as ServiceEventDomicile,
              custody: form.custody as ServiceEventCustody,
              custodyNote: form.custodyNote || null,
              awardType: form.awardType as ServiceEventAwardType,
              unrelatedToOriginalJudgment: form.unrelated as ServiceEventUnrelated
            },
            method: form.method as ServiceEventMethod,
            docType: form.docType as ServiceEventDocType,
            source: { type: "MANUAL", signedBy: form.kind === "OUR_SUBMISSION" ? null : form.signedBy.trim() || null, receiptRef: form.receiptRef || null },
            notes: form.notes || null,
            verification: { status: form.verified ? "VERIFIED" : "UNVERIFIED" },
            procedureNote: form.procedureNote || null
          },
          resolution:choice||undefined, ruleIds: selectedIds
        });
        if(result.needsResolution){setRelated(result.mergeCandidates);setChoice("");toast.warning("请核对相似送达记录，尚未保存");return;}
        if (result.duplicated) {
          toast.warning("同一事件此前已登记，未重复生成", { description: result.warnings[0] });
        } else {
          toast.success(form.kind==="OUR_SUBMISSION"?"已"+filingLabel.replace("仅",""):result.drafts.length ? `已登记并生成 ${result.drafts.length} 条待核期限草稿` : "已登记送达事件");
          if (result.warnings.length) toast.warning("请核对", { description: result.warnings.slice(0, 3).join("；") });
        }
        onRegisterOpenChange(false);
        setFilingId("");setFinish(false);setVerifyReceipt(false);setForm(EMPTY_FORM);
        setManual({});
        setCandidates(null); setChoice(""); setRelated([]);
        await reload();
        router.refresh();
      } catch (err) {
        toast.error("登记失败", { description: actionErrorMessage(err) });
      }
    });
  }

  function openCorrect(event: ServiceEventView) {
    setCorrecting(event);
    setCorrectForm({
      servedDate: event.servedDate ?? "",
      factDate: event.factDate ?? "",
      signedAt: localValue(event.signedAt),
      submittedAt: localValue(event.submittedAt),
      notes: event.meta.notes ?? "",
      reason: "",
      verified: event.meta.verification.status === "VERIFIED"
    });
  }

  function submitCorrect() {
    if (!correcting) return;
    if (!correctForm.reason.trim()) return toast.error("请填写更正原因");
    startTransition(async () => {
      try {
        const result = await correctServiceEvent({
          id: correcting.id,
          reason: correctForm.reason.trim(),
          servedDate: correctForm.servedDate || null,
          factDate: correctForm.factDate || null,
          signedAt: correctForm.signedAt === localValue(correcting.signedAt) ? correcting.signedAt : shInstant(correctForm.signedAt),
          submittedAt: correctForm.submittedAt === localValue(correcting.submittedAt) ? correcting.submittedAt : shInstant(correctForm.submittedAt),
          meta: {
            ...correcting.meta,
            notes: correctForm.notes || null,
            verification: { ...correcting.meta.verification, status: correctForm.verified ? "VERIFIED" : correcting.meta.verification.status === "NEEDS_CHECK" ? "NEEDS_CHECK" : "UNVERIFIED" }
          }
        });
        toast.success(`已更正（版本 ${result.version}）`, {
          description: [
            result.updatedDraftIds.length ? `重算 ${result.updatedDraftIds.length} 条待核草稿` : "",
            result.recheckIds.length ? `${result.recheckIds.length} 条已确认期限待复核（系统未改动）` : "",
            result.warnings[0] ?? ""
          ]
            .filter(Boolean)
            .join("；")
        });
        setCorrecting(null);
        await reload();
        router.refresh();
      } catch (err) {
        toast.error("更正失败", { description: actionErrorMessage(err) });
      }
    });
  }

  const [supplement,setSupplement]=useState<{event:ServiceEventView;rules:CandidatePreview[];ids:string[]}|null>(null);
  function openAdditional(event:ServiceEventView) {
    startTransition(async()=>{
      try {
        const preview=await previewServiceEventRules({
          procedureId,kind:serviceEventKindSchema.parse(event.kind),subject:event.meta.subject,
          docType:event.meta.docType,servedDate:event.servedDate,factDate:event.factDate,signedAt:event.signedAt
        });
        setSupplement({event,rules:preview.candidates.filter(r=>r.selectable&&!event.deadlines.some(d=>d.ruleId===r.ruleId)),ids:[]});
      }catch(e){toast.error(actionErrorMessage(e));}
    });
  }
  function reviewDeadline(d:ServiceEventView["deadlines"][number],version:number,useSuggestion:boolean) {
    const flag=d.recheck;
    if(!flag)return;
    startTransition(async()=>{
      const reason=await promptDialog({title:useSuggestion?"采用建议日期":"维持原期限",description:d.title+" · "+d.dueKey,
        label:"复核依据",required:true,maxLength:500,confirmText:"确认复核"});
      if(!reason)return;
      try{
        await resolveDeadlineReview({id:d.id,reason,useSuggestion,eventVersion:version,expectedReviewAt:flag.at});
        await reload();router.refresh();toast.success("已记录复核结果");
      }catch(e){toast.error(actionErrorMessage(e));}
    });
  }

  function handleVoid(event: ServiceEventView) {
    void (async () => {
      const reason = await promptDialog({
        title: "作废这条送达事件？",
        description: "作废后记录保留并标注理由；须先处置该事件生成的未办结期限。",
        label: "作废理由（必填，记入审计）",
        required: true,
        maxLength: 500,
        confirmText: "作废"
      });
      if (!reason) return;
      startTransition(async () => {
        try {
          await voidServiceEvent({ id: event.id, reason });
          toast.success("事件已作废");
          await reload();
          router.refresh();
        } catch (err) {
          toast.error("作废失败", { description: actionErrorMessage(err) });
        }
      });
    })();
  }

  const listBody = (
    <div className={embedded ? "nd-fold-body space-y-2.5" : "panel-body space-y-3"}>
      {loadError ? <p className="text-[12px] text-destructive">{loadError}</p> : null}
      {(events ?? []).map((event) => {
        const meta = event.meta;
        const subject = meta.subject;
        return (
          <article key={event.id} className={cnCard(meta.voided ? "opacity-60" : "")}>
            <div className="flex flex-wrap items-center gap-1.5">
              <strong className="text-[13px]">
                {event.kindLabel} · {serviceEventDocTypeLabel[meta.docType]} · {subject.name}
              </strong>
              <Badge variant="outline" className="h-5 px-1.5 text-[10.5px]">
                {serviceEventSourceTypeLabel[meta.source.type]}
              </Badge>
              <Badge variant="outline" className="h-5 px-1.5 text-[10.5px]">
                {serviceEventVerificationLabel[meta.verification.status]}
              </Badge>
              {meta.voided ? (
                <Badge className="h-5 bg-[var(--amber-bg)] px-1.5 text-[10.5px] text-[var(--amber)]">已作废</Badge>
              ) : null}
              <span className="text-[11px] text-muted-foreground">登记于 {formatDateTime(new Date(event.occurredAt))}</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {[
                event.triggerDateKey ? `${meta.verification.status==="VERIFIED"?"起算事实日":"待核日期"} ${event.triggerDateKey}` : null,
                event.signedAt ? `${meta.source.type==="SMS"?"来件时间线索":"签收线索"} ${formatDateTime(new Date(event.signedAt))}` : null,
                meta.source.signedBy ? `签收人 ${meta.source.signedBy}` : null,
                event.submittedAt ? `提交时间 ${formatDateTime(new Date(event.submittedAt))}` : null,
                `方式：${serviceEventMethodLabel[meta.method]}`,
                subject.standing ? `地位：${litigationStandingLabel[subject.standing as keyof typeof litigationStandingLabel] ?? subject.standing}` : null,
                subject.role ? `角色：${serviceEventRoleLabel[subject.role]}` : null,
                subject.domicile !== "UNKNOWN" ? serviceEventDomicileLabel[subject.domicile] : null,
                subject.custody !== "UNKNOWN" ? serviceEventCustodyLabel[subject.custody] : null,
                subject.awardType !== "UNKNOWN" ? serviceEventAwardTypeLabel[subject.awardType] : null,
                subject.unrelatedToOriginalJudgment !== "UNKNOWN" ? serviceEventUnrelatedLabel[subject.unrelatedToOriginalJudgment] : null,
                meta.source.receiptRef ? `回执：${meta.source.receiptRef}` : null,
                meta.source.trackingNo ? `单号：${meta.source.trackingNo}` : null,
                meta.procedureNote
              ]
                .filter(Boolean)
                .join("；")}
            </p>
            {subject.custodyNote ? <p className="text-[11px] text-muted-foreground">在押记录：{subject.custodyNote}</p> : null}
            {meta.notes ? <p className="text-[11px] text-muted-foreground">备注：{meta.notes}</p> : null}
            {meta.voided ? <p className="text-[11px] text-[var(--amber)]">作废理由：{meta.voided.reason}</p> : null}
            {meta.versions.length ? (
              <p className="text-[11px] text-muted-foreground">
                已更正 {meta.versions.length} 次（当前版本 {meta.version}）：{meta.versions[meta.versions.length - 1].reason}
              </p>
            ) : null}

            {event.deadlines.map((d) => (
              <div key={d.id} className="pt-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={d.completed ? "text-[12.5px] line-through text-muted-foreground" : "text-[12.5px] font-medium"}>{d.title}</span>
                  <Badge variant="outline" className="h-5 px-1.5 text-[10.5px]">
                    {d.completed ? "已处置" : statusLabel(d.confirmStatus)}
                  </Badge>
                  {d.recheck ? (
                    <Badge className="h-5 bg-[var(--amber-bg)] px-1.5 text-[10.5px] text-[var(--amber)]">
                      {d.recheck.suggestedDueAt === d.dueKey ? "待复核 · 原期限未变" : `待复核 · 建议 ${d.recheck.suggestedDueAt}`}
                    </Badge>
                  ) : null}
                  <span className="font-mono text-[12px] tabular">届满 {d.dueKey}</span>
                  {canManage && d.recheck && !d.completed && meta.verification.status==="VERIFIED" && <>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={()=>reviewDeadline(d,meta.version,false)}>维持原日</button>
                    {d.dueKey!==d.recheck.suggestedDueAt && <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={()=>reviewDeadline(d,meta.version,true)}>采用建议日</button>}
                  </>}
                  {d.owner && <span className="text-xs">责任人 {d.owner}</span>}
                  {d.rawDueKey && d.rawDueKey !== d.dueKey ? (
                    <span className="text-[11px] text-muted-foreground">（原算日 {d.rawDueKey}）</span>
                  ) : null}
                </div>
                {d.warnings.map((w) => (
                  <p key={w} className="text-[11px] text-[var(--amber)]">
                    {w}
                  </p>
                ))}
              </div>
            ))}

            {meta.linkedEventId && <p className="text-xs text-muted-foreground">本次仅追加凭证，期限在原事件中办理。</p>}
            {canManage && !meta.voided ? (
              <div className="flex flex-wrap gap-1.5">
                {event.kind!=="OUR_SUBMISSION"&&!meta.linkedEventId&&<button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={()=>openAdditional(event)}>补选规则</button>}
                <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => openCorrect(event)}>
                  更正
                </button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => handleVoid(event)}>
                  作废
                </button>
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );

  return (
    <>
      {loadError || events?.length ? (
        embedded ? (
          <details className="nd-fold" open={Boolean(loadError)}>
            <summary className="nd-fold-sum">
              <Send className="h-3.5 w-3.5 text-[var(--t-muted)]" strokeWidth={1.8} />
              <span>送达登记</span>
              <span className="mo-count">{(events ?? []).length}</span>
              <span className="nd-fold-hint">已登记的送达与提交事实</span>
            </summary>
            {listBody}
          </details>
        ) : (
          <section className="card" aria-label="送达登记">
            <div className="panel-head">
              <div className="panel-title">
                <Send className="ic" strokeWidth={1.8} />
                送达登记
                <span className="t-xs t-mute" style={{ fontWeight: 400 }}>生成的期限在节点清单中核对和办理</span>
              </div>
            </div>
            {listBody}
          </section>
        )
      ) : null}

      {/* 登记 */}
      <Dialog open={registerOpen} onOpenChange={(o) => !pending && onRegisterOpenChange(o)}>
        <DialogContent className="max-h-[88vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>登记文书送达 / 提交</DialogTitle>
            <DialogDescription>{form.kind==="OUR_SUBMISSION"?"按实际提交情况填写。办结期限、核验回执分别选择。":"登记送达事实并勾选适用规则。期限草稿须由律师确认。"}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>事件类型 *</Label>
              <Select value={form.kind} onValueChange={(v) => {setForm(prev=>({...prev,kind:v as ServiceEventKind,docType:v==="OUR_SUBMISSION"?"OTHER":prev.docType,verified:false}));setFinish(false);setVerifyReceipt(false);setFilingId("")}}>
                <SelectTrigger aria-label="事件类型">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(serviceEventKindLabel) as ServiceEventKind[]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {serviceEventKindLabel[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>文种 *</Label>
              <Select value={form.docType} onValueChange={(v) => set("docType", v)}>
                <SelectTrigger aria-label="文种">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SERVICE_EVENT_DOC_TYPES.map((d) => (
                    <SelectItem key={d} value={d}>
                      {serviceEventDocTypeLabel[d]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>受送达人 / 提交主体 *</Label>
              <Input value={form.subjectName} onChange={(e) => set("subjectName", e.target.value)} placeholder="输入当事人或主体名称" />
            </div>
            <div className="space-y-1">
              <Label>主体方位</Label>
              <Select value={form.side} onValueChange={(v) => set("side", v)}>
                <SelectTrigger aria-label="主体方位">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(serviceEventSideLabel).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>送达 / 提交方式 *</Label>
              <Select value={form.method} onValueChange={(v) => set("method", v)}>
                <SelectTrigger aria-label="送达 / 提交方式">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SERVICE_EVENT_METHODS.map((m) => (
                    <SelectItem key={m} value={m}>
                      {serviceEventMethodLabel[m]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>回执 / 交邮凭证号</Label>
              <Input value={form.receiptRef} onChange={(e) => set("receiptRef", e.target.value)} placeholder="送达回证或交邮单号" />
            </div>
            {form.kind === "OUR_SUBMISSION" ? (
              <div className="space-y-1 sm:col-span-2">
                {filingOptions.length>0&&<div className="mb-3 space-y-2">
                  <label>对应期限<select className="block w-full rounded-md border bg-background p-2" value={filingId} onChange={e=>{setFilingId(e.target.value);setFinish(false);setVerifyReceipt(false);}}>
                    <option value="">仅登记本次提交</option>{filingOptions.map(o=><option key={o.id} value={o.id}>{o.title}</option>)}</select></label>
                  {filing&&!filing.pending&&<label className="flex gap-2"><input type="checkbox" checked={finish} onChange={e=>setFinish(e.target.checked)}/>同时办结对应期限</label>}
                  {filing?.receipt&&<label className="flex gap-2"><input type="checkbox" checked={verifyReceipt} onChange={e=>setVerifyReceipt(e.target.checked)}/>同时核验本次提交回执</label>}
                  {filing&&<p className="text-xs text-muted-foreground">提交、签收和受理分别核对。办结或核验须有凭证。</p>}
                </div>}
                <Label>提交时间（北京时间）*</Label>
                <Input type="datetime-local" value={form.submittedAt} onChange={(e) => set("submittedAt", e.target.value)} />
              </div>
            ) : null}
            {form.kind === "BACKFILL" ? (
              <div className="space-y-1 sm:col-span-2">
                <Label>补录事实日 *</Label>
                <Input type="date" value={form.factDate} onChange={(e) => set("factDate", e.target.value)} />
              </div>
            ) : null}
            {form.kind === "INSTITUTION_SERVICE" || form.kind === "PARTY_DELIVERY" ? (
              <>
                <div className="space-y-1">
                  <Label>送达日期</Label>
                  <Input type="date" value={form.servedDate} onChange={(e) => set("servedDate", e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="manual-signer">签收人（含代签人）</Label>
                  <Input id="manual-signer" maxLength={80} value={form.signedBy} onChange={e=>set("signedBy",e.target.value)} />
                  <Label>签收时刻（可选）</Label>
                  <Input type="datetime-local" value={form.signedAt} onChange={(e) => set("signedAt", e.target.value)} />
                </div>
              </>
            ) : null}
            <label className="flex items-center gap-2 pt-1 text-[13px] sm:col-span-2">
              <Checkbox checked={form.verified} onCheckedChange={(v) => set("verified", v === true)} />
              {form.kind==="OUR_SUBMISSION"?"已核对提交凭证":"已对照送达回证原件核验（未勾选记为未核验线索）"}
            </label>
          </div>

          <details className="rounded-lg border border-[var(--bd-subtle)] bg-card px-3.5 py-2.5 text-sm">
            <summary className="cursor-pointer select-none text-xs font-medium text-[var(--t-secondary)]">
              展开补充推算条件（涉外住所 / 刑事在押 / 劳动仲裁 / 执行异议 / 备注，按需选填）
            </summary>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>诉讼地位</Label>
                <Select value={form.standing || "__NONE__"} onValueChange={(v) => set("standing", v === "__NONE__" ? "" : v)}>
                  <SelectTrigger aria-label="诉讼地位">
                    <SelectValue placeholder="未填" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__NONE__">未填</SelectItem>
                    {Object.entries(litigationStandingLabel).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>事件角色（按主体分流时填）</Label>
                <Select value={form.role || "__NONE__"} onValueChange={(v) => set("role", v === "__NONE__" ? "" : v)}>
                  <SelectTrigger aria-label="事件角色">
                    <SelectValue placeholder="未填" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__NONE__">未填</SelectItem>
                    {SERVICE_EVENT_ROLES.map((r) => (
                      <SelectItem key={r} value={r}>
                        {serviceEventRoleLabel[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>境内有无住所</Label>
                <Select value={form.domicile} onValueChange={(v) => set("domicile", v)}>
                  <SelectTrigger aria-label="境内有无住所">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(serviceEventDomicileLabel).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>在押状态（刑事）</Label>
                <Select value={form.custody} onValueChange={(v) => set("custody", v)}>
                  <SelectTrigger aria-label="在押状态">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(serviceEventCustodyLabel).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {form.custody !== "UNKNOWN" ? (
                <div className="space-y-1 sm:col-span-2">
                  <Label>在押人及起止、凭证</Label>
                  <Input value={form.custodyNote} onChange={(e) => set("custodyNote", e.target.value)} placeholder="据羁押、释放凭证记载" />
                </div>
              ) : null}
              <div className="space-y-1">
                <Label>裁决类型（劳动仲裁）</Label>
                <Select value={form.awardType} onValueChange={(v) => set("awardType", v)}>
                  <SelectTrigger aria-label="裁决类型">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(serviceEventAwardTypeLabel).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>与原判决、裁定是否无关（执行异议之诉）</Label>
                <Select value={form.unrelated} onValueChange={(v) => set("unrelated", v)}>
                  <SelectTrigger aria-label="与原判决、裁定是否无关">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(serviceEventUnrelatedLabel).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>程序备注</Label>
                <Input value={form.procedureNote} onChange={(e) => set("procedureNote", e.target.value)} placeholder="如：督促程序" />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>备注说明</Label>
                <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
              </div>
            </div>
          </details>

          {form.kind!=="OUR_SUBMISSION"&&<div className="space-y-2 border-t pt-3">
            <div className="text-[13px] font-medium">可生成的期限（勾选后同事务生成待核草稿）</div>
            {previewError ? <p role="alert" className="text-xs text-destructive">{previewError}</p> : candidates === null ? (
              <p className="text-[12px] text-muted-foreground">填写主体后显示候选规则。</p>
            ) : candidates.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">当前程序与案件类别下没有适用的规则。</p>
            ) : (
              candidates.map((c) => {
                const blocked = !c.selectable || (c.inheritsFrom?.length ? !c.inheritsFrom.some((code) => baseCodes.has(code)) : false);
                return (
                  <div key={c.ruleId} className="rounded border border-border/60 p-2">
                    <label className="flex items-start gap-2">
                      <Checkbox
                        className="mt-0.5"
                        checked={isSelected(c)}
                        disabled={blocked}
                        onCheckedChange={(v) => setManual((prev) => ({ ...prev, [c.ruleId]: v === true }))}
                      />
                      <span className="space-y-0.5">
                        <span className="block text-[13px]">
                          {c.name}
                          <span className="ml-2 text-[11px] text-muted-foreground">
                            {c.periodValue} {c.periodUnit === "DAYS" ? "日" : c.periodUnit === "MONTHS" ? "个月" : "年"} · 起算：{c.triggerLabel}
                          </span>
                          {c.status === "AUTO" ? (
                            <Badge variant="outline" className="ml-2 h-5 px-1.5 text-[9px]">
                              系统建议
                            </Badge>
                          ) : c.status === "NEEDS_INFO" ? (
                            <Badge className="ml-2 h-5 bg-[var(--amber-bg)] px-1.5 text-[10.5px] text-[var(--amber)]">待核</Badge>
                          ) : (
                            <Badge variant="outline" className="ml-2 h-5 px-1.5 text-[9px] text-muted-foreground">
                              律师选用
                            </Badge>
                          )}
                        </span>
                        <span className="block text-[11px] text-muted-foreground">{c.legalBasis}</span>
                        {c.reviewNote ? <span className="block text-[11px] text-muted-foreground">复核：{c.reviewNote}</span> : null}
                        {c.conditionMessage ? <span className="block text-[11px] text-[var(--amber)]">{c.conditionMessage}</span> : null}
                        {c.blockedReason ? <span className="block text-[11px] text-destructive">不适用：{c.blockedReason}</span> : null}
                        {c.inheritsFrom?.length ? (
                          <span className="block text-[11px] text-muted-foreground">须与一审答辩同时勾选（沿用答辩期间，不独算）</span>
                        ) : null}
                        {c.draft ? (
                          <span className="block text-[11px]">
                            {c.draft.inherited ? "原算日" : "建议届满日"}{" "}
                            <span className="font-mono tabular">{c.draft.inherited ? c.draft.rawDueKey : c.draft.dueKey}</span>
                            {c.draft.rolled ? `（原算日 ${c.draft.rawDueKey}，顺延）` : ""}
                            {c.draft.warnings.map((w) => (
                              <span key={w} className="block text-[var(--amber)]">
                                {w}
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="block text-[11px] text-muted-foreground">填写起算事实日期后显示建议届满日</span>
                        )}
                      </span>
                    </label>
                  </div>
                );
              })
            )}
          </div>}
          <RelatedDeliveries rows={related} choice={choice} onSelect={setChoice}/>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onRegisterOpenChange(false)} disabled={pending}>
              取消
            </Button>
            <Button onClick={submitRegister} disabled={pending || (!!related.length&&!choice) || !form.subjectName.trim() || (form.kind !== "OUR_SUBMISSION" && candidates === null)}>
              {form.kind==="OUR_SUBMISSION"?filingLabel:choice&&choice!=="DISTINCT"?"仅追加凭证":selectedIds.length ? `登记并生成 ${selectedIds.length} 条草稿` : "仅登记事实"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!supplement} onOpenChange={open=>{if(!open)setSupplement(null);}}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>补选期限规则</DialogTitle><DialogDescription>沿用原送达事实，只生成缺少的待核期限。原日期有误请先更正。</DialogDescription></DialogHeader>
          {supplement && <>
            <div className="text-sm">{supplement.event.meta.subject.name} · {supplement.event.triggerDateKey} · {serviceEventVerificationLabel[supplement.event.meta.verification.status]}</div>
            {!supplement.rules.length && <p>没有可补选的期限规则。</p>}
            {supplement.rules.map(r=><label key={r.ruleId} className="flex gap-2 text-sm"><input type="checkbox" checked={supplement.ids.includes(r.ruleId)} onChange={e=>setSupplement({...supplement,ids:e.target.checked?[...supplement.ids,r.ruleId]:supplement.ids.filter(i=>i!==r.ruleId)})}/>
              {r.name}　{r.draft?.dueKey??r.reviewNote??"请核对适用条件"}</label>)}
            <DialogFooter><Button disabled={pending||!supplement.ids.length} onClick={()=>startTransition(async()=>{
              try{
                const count=await addServiceRules({eventId:supplement.event.id,version:supplement.event.meta.version,ruleIds:supplement.ids});
                toast.success(`本次新增 ${count} 条待核期限`);setSupplement(null);await reload();router.refresh();
              }catch(e){toast.error(actionErrorMessage(e));}
            })}>生成待核期限</Button></DialogFooter>
          </>}
        </DialogContent>
      </Dialog>

      {/* 更正 */}
      <Dialog open={correcting !== null} onOpenChange={(o) => !pending && !o && setCorrecting(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>更正文书送达事件</DialogTitle>
            <DialogDescription>
              更正留版本。待核草稿按新事实重算；已确认或已调整的期限不自动改动，仅提示复核。
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {correcting?.kind === "BACKFILL" ? (
              <div className="space-y-1">
                <Label>补录事实日</Label>
                <Input type="date" value={correctForm.factDate} onChange={(e) => setCorrectForm((p) => ({ ...p, factDate: e.target.value }))} />
              </div>
            ) : null}
            {correcting?.kind === "INSTITUTION_SERVICE" || correcting?.kind === "PARTY_DELIVERY" ? (
              <>
                <div className="space-y-1">
                  <Label>送达日</Label>
                  <Input type="date" value={correctForm.servedDate} onChange={(e) => setCorrectForm((p) => ({ ...p, servedDate: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label>签收时间（北京时间）</Label>
                  <Input type="datetime-local" value={correctForm.signedAt} onChange={(e) => setCorrectForm((p) => ({ ...p, signedAt: e.target.value }))} />
                </div>
              </>
            ) : null}
            {correcting?.kind === "OUR_SUBMISSION" ? (
              <div className="space-y-1">
                <Label>提交时间（北京时间）</Label>
                <Input type="datetime-local" value={correctForm.submittedAt} onChange={(e) => setCorrectForm((p) => ({ ...p, submittedAt: e.target.value }))} />
              </div>
            ) : null}
            <div className="space-y-1 sm:col-span-2">
              <Label>备注</Label>
              <Textarea rows={2} value={correctForm.notes} onChange={(e) => setCorrectForm((p) => ({ ...p, notes: e.target.value }))} />
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={correctForm.verified} onCheckedChange={(v) => setCorrectForm((p) => ({ ...p, verified: v === true }))} />
              已对照原件核验
            </label>
            <div className="space-y-1 sm:col-span-2">
              <Label>更正原因 *</Label>
              <Textarea rows={2} value={correctForm.reason} maxLength={500} onChange={(e) => setCorrectForm((p) => ({ ...p, reason: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCorrecting(null)} disabled={pending}>
              取消
            </Button>
            <Button onClick={submitCorrect} disabled={pending}>
              保存更正
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function cnCard(extra: string): string {
  return `space-y-1.5 border-t border-[var(--bd-hair)] pt-3 text-sm first:border-t-0 first:pt-0 ${extra}`.trim();
}
