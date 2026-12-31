"use client";
import { RelatedDeliveries } from "@/components/matters/related-deliveries";
import type { MergeCandidate } from "@/server/events/core";

/**
 * 第4步（阶段二）：由快递 / 法院短信来源登记文书送达事件并生成 PENDING 期限草稿。
 *
 * 签收时间与短信时间仅作线索，生成的期限草稿一律 PENDING，须律师对照送达回证核对后确认才生效。
 */
import { useEffect, useState, useTransition } from "react";
import type { ProcedureType } from "@prisma/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { actionErrorMessage } from "@/lib/action-error";
import { litigationStandingLabel, procedureTypeLabel } from "@/lib/enums";
import type { CandidatePreview } from "@/server/events/core";
import {
  previewExpressServiceEventRules,
  registerServiceEventFromExpress
} from "@/server/express/actions";
import {
  previewSmsServiceEventRules,
  registerServiceEventFromSms
} from "@/server/sms/actions";
import {
  SERVICE_EVENT_DOC_TYPES,
  SERVICE_EVENT_ROLES,
  serviceEventAwardTypeLabel,
  serviceEventCustodyLabel,
  serviceEventDocTypeLabel,
  serviceEventDomicileLabel,
  serviceEventRoleLabel,
  serviceEventSideLabel,
  serviceEventUnrelatedLabel,
  type ServiceEventAwardType,
  type ServiceEventCustody,
  type ServiceEventDocType,
  type ServiceEventDomicile,
  type ServiceEventRole,
  type ServiceEventSide,
  type ServiceEventUnrelated
} from "@/lib/service-events/vocab";

type ProcedureOption = {
  id: string;
  type: ProcedureType;
  customLabel: string | null;
  caseNumber: string | null;
};

export type SourceServiceEventTarget =
  | {
      sourceType: "EXPRESS";
      expressId: string;
      trackingNo: string;
      direction: "OUTBOUND" | "INBOUND";
      recipient?: string | null;
      purpose?: string | null;
      lastState?: string | null;
      matterTitle: string;
      procedures: ProcedureOption[];
    }
  | {
      sourceType: "SMS";
      smsId: string;
      summary: string;
      matterTitle: string;
      procedures: ProcedureOption[];
      files: { id: string; label: string; docType?: string | null }[];
    };

export function SourceServiceEventDialog({
  target,
  onClose,
  onSuccess
}: {
  target: SourceServiceEventTarget | null;
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const isOutbound = target?.sourceType === "EXPRESS" && target.direction === "OUTBOUND";
  const [procedureId, setProcedureId] = useState("");
  const [fileId, setFileId] = useState("");
  const [docType, setDocType] = useState<ServiceEventDocType>("JUDGMENT");
  const [subjectName, setSubjectName] = useState("");
  const [side, setSide] = useState<ServiceEventSide>("OUR");
  const [standing, setStanding] = useState("");
  const [role, setRole] = useState("");
  const [domicile, setDomicile] = useState<ServiceEventDomicile>("UNKNOWN");
  const [custody, setCustody] = useState<ServiceEventCustody>("UNKNOWN");
  const [awardType, setAwardType] = useState<ServiceEventAwardType>("UNKNOWN");
  const [unrelated, setUnrelated] = useState<ServiceEventUnrelated>("UNKNOWN");
  const [signedBy, setSignedBy] = useState("");
  const [submittedAt, setSubmittedAt] = useState("");
  const [receiptRef, setReceiptRef] = useState("");
  const [servedDate, setServedDate] = useState("");
  const [notes, setNotes] = useState("");
  const [related,setRelated]=useState<MergeCandidate[]>([]);
  const [choice,setChoice]=useState("");
  const [candidates, setCandidates] = useState<CandidatePreview[] | null>(null);
  const [clueHint, setClueHint] = useState<string | null>(null);
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!target) return;
    setProcedureId(target.procedures.length === 1 ? target.procedures[0].id : "");
    setFileId(target.sourceType === "SMS" && target.files.length === 1 ? target.files[0].id : "");
    setDocType(isOutbound ? "APPEAL_COPY" : "JUDGMENT");
    setSubjectName("");
    setSignedBy("");
    setSubmittedAt("");
    setReceiptRef("");
    setSide("OUR");
    setStanding("");
    setRole("");
    setDomicile("UNKNOWN");
    setCustody("UNKNOWN");
    setAwardType("UNKNOWN");
    setUnrelated("UNKNOWN");
    setServedDate("");
    setNotes(target.sourceType === "EXPRESS" ? (target.purpose ?? "") : target.summary);
    setCandidates(null); setChoice(""); setRelated([]);
    setClueHint(null);
    setManual({});
  }, [target, isOutbound]);

  const previewKey = JSON.stringify([
    target?.sourceType,
    target?.sourceType === "EXPRESS" ? target.expressId : target?.smsId,
    procedureId,
    fileId,
    docType,
    subjectName,
    side,
    standing,
    role,
    domicile,
    custody,
    awardType,
    unrelated,
    servedDate
  ]);

  useEffect(() => {
    setCandidates(null); setChoice(""); setRelated([]);
    setManual({});
    setClueHint(null);
    if (!target || isOutbound || !subjectName.trim()) {
      setCandidates(null); setChoice(""); setRelated([]);
      return;
    }
    if (target.procedures.length > 1 && !procedureId) {
      setCandidates(null); setChoice(""); setRelated([]);
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const subject = {
          name: subjectName.trim(),
          standing: standing || null,
          side,
          role: (role || null) as ServiceEventRole | null,
          domicile,
          custody,
          awardType,
          unrelatedToOriginalJudgment: unrelated
        };
        if (target.sourceType === "EXPRESS") {
          const res = await previewExpressServiceEventRules({
            expressId: target.expressId,
            procedureId: procedureId || undefined,
            docType,
            subject,
            servedDate: servedDate || null
          });
          if (!stale) {
            setCandidates(res.candidates);
            setClueHint(
              res.clue.returned
                ? `该快递处于退签/退回（${res.clue.returnReason ?? "退签"}），不可生成期限`
                : res.clue.traceTime
                  ? `轨迹签收时间线索：${res.clue.traceTime}${res.clue.signedBy ? `（签收人：${res.clue.signedBy}）` : ""}`
                  : "尚无签收轨迹时间，请填写送达日或先刷新物流"
            );
          }
        } else {
          const res = await previewSmsServiceEventRules({
            smsId: target.smsId,
            procedureId: procedureId || undefined,
            fileId: fileId || null,
            docType,
            subject,
            servedDate: servedDate || null
          });
          if (!stale) {
            setCandidates(res.candidates);
            setClueHint(res.triggerDateKey ? `起算日线索：${res.triggerDateKey}（短信时间仅作线索，请对照送达回证核实）` : null);
          }
        }
      } catch (err) {
        if (!stale) setClueHint("无法预览期限规则，请核对输入后重试。" + actionErrorMessage(err));
      }
    }, 350);
    return () => { stale = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  if (!target) return null;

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
  const selectedIds = (candidates ?? []).filter(isSelected).map((c) => c.ruleId);

  const submit = () => {
    if (!subjectName.trim()) return toast.error("请填写主体名称");
    if (target.procedures.length > 1 && !procedureId) return toast.error("多程序案件请先选择归属程序");
    startTransition(async () => {
      try {
        const subject = {
          name: subjectName.trim(),
          standing: standing || null,
          side,
          role: (role || null) as ServiceEventRole | null,
          domicile,
          custody,
          awardType,
          unrelatedToOriginalJudgment: unrelated
        };
        const res =
          target.sourceType === "EXPRESS"
            ? await registerServiceEventFromExpress({
                expressId: target.expressId,
                procedureId: procedureId || undefined,
                docType,
                subject,
                servedDate: servedDate || null,
                notes: notes.trim() || null,
                receiptRef: receiptRef.trim() || null,
                signedBy: isOutbound ? null : signedBy.trim() || null,
                submittedAt: isOutbound && submittedAt ? new Date(submittedAt + "+08:00") : null,
                resolution:choice||undefined,ruleIds: isOutbound ? [] : selectedIds
              })
            : await registerServiceEventFromSms({
                smsId: target.smsId,
                procedureId: procedureId || undefined,
                fileId: fileId || null,
                docType,
                subject,
                servedDate: servedDate || null,
                notes: notes.trim() || null,
                receiptRef: receiptRef.trim() || null,
                resolution:choice||undefined,ruleIds: selectedIds
              });

        if(res.needsResolution){setRelated(res.mergeCandidates);setChoice("");toast.warning("请核对相似送达记录，尚未保存");return;}
        if (res.duplicated) {
          toast.warning("该来源明细事件已登记，未重复生成", { description: res.warnings[0] });
        } else {
          toast.success(res.drafts.length ? `已登记并生成 ${res.drafts.length} 条待核期限草稿` : "已登记文书送达事件");
          if (res.warnings.length) toast.warning("请核对", { description: res.warnings.slice(0, 2).join("；") });
        }
        onSuccess?.();
        onClose();
      } catch (err) {
        toast.error("登记失败", { description: actionErrorMessage(err) });
      }
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !pending && !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {target.sourceType === "EXPRESS"
              ? isOutbound
                ? `登记我方交邮提交 · ${target.trackingNo}`
                : `登记快递送达线索 · ${target.trackingNo}`
              : "登记法院短信送达线索"}
          </DialogTitle>
          <DialogDescription>
            案件：{target.matterTitle}。签收与短信仅作线索，生成的期限草稿一律待核，须律师确认后生效。
          </DialogDescription>
        </DialogHeader>

        {clueHint ? (
          <div className="rounded-md border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-2 text-[12px] text-[var(--amber)]">
            {clueHint}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>归属程序 *</Label>
            <Select value={procedureId || "__AUTO__"} onValueChange={(v) => setProcedureId(v === "__AUTO__" ? "" : v)}>
              <SelectTrigger aria-label="归属程序">
                <SelectValue placeholder={target.procedures.length > 1 ? "请选择程序…" : "自动归属当前程序"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__AUTO__">{target.procedures.length > 1 ? "请选择程序…" : "自动归属当前程序"}</SelectItem>
                {target.procedures.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.customLabel ?? procedureTypeLabel[p.type]}
                    {p.caseNumber ? ` · ${p.caseNumber}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {target.sourceType === "SMS" && target.files.length > 0 ? (
            <div className="space-y-1">
              <Label>关联来件附件</Label>
              <Select value={fileId || "__ALL__"} onValueChange={(v) => setFileId(v === "__ALL__" ? "" : v)}>
                <SelectTrigger aria-label="关联来件附件">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__ALL__">整条短信（不指定单份附件）</SelectItem>
                  {target.files.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.label}
                      {f.docType ? `（${f.docType}）` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1">
            <Label>文种 *</Label>
            <Select value={docType} onValueChange={(v) => setDocType(v as ServiceEventDocType)}>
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
            <Label>{isOutbound ? "提交主体 *" : "受送达主体 *"}</Label>
            <Input value={subjectName} onChange={(e) => setSubjectName(e.target.value)} placeholder="当事人名称" />
          </div>

          <div className="space-y-1">
            <Label>主体方位</Label>
            <Select value={side} onValueChange={(v) => setSide(v as ServiceEventSide)}>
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

          {!isOutbound ? (
            <div className="space-y-1">
              <Label>送达日（留空按来件线索推算）</Label>
              <Input type="date" value={servedDate} onChange={(e) => setServedDate(e.target.value)} />
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="postal-at">交邮时间（北京时间，留空取揽收轨迹）</Label>
              <Input id="postal-at" type="datetime-local" value={submittedAt} onChange={e=>setSubmittedAt(e.target.value)} />
            </div>
          )}
          {target.sourceType === "EXPRESS" && !isOutbound && <div className="space-y-1">
            <Label htmlFor="postal-signer">实际签收人（含代签人）</Label>
            <Input id="postal-signer" maxLength={80} placeholder="留空仅保留签收轨迹线索" value={signedBy} onChange={e=>setSignedBy(e.target.value)} />
          </div>}
          <div className="space-y-1">
            <Label htmlFor="source-ref">回执编号或凭证位置</Label>
            <Input id="source-ref" maxLength={200} value={receiptRef} onChange={e=>setReceiptRef(e.target.value)} />
          </div>
        </div>

        <details className="rounded-lg border border-[var(--bd-subtle)] bg-card px-3.5 py-2.5 text-sm">
          <summary className="cursor-pointer select-none text-xs font-medium text-[var(--t-secondary)]">
            展开补充推算条件（涉外住所 / 刑事在押 / 劳动仲裁 / 执行异议 / 备注，按需选填）
          </summary>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>诉讼地位</Label>
              <Select value={standing || "__NONE__"} onValueChange={(v) => setStanding(v === "__NONE__" ? "" : v)}>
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

            {!isOutbound ? (
              <>
                <div className="space-y-1">
                  <Label>事件角色</Label>
                  <Select value={role || "__NONE__"} onValueChange={(v) => setRole(v === "__NONE__" ? "" : v)}>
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
                  <Select value={domicile} onValueChange={(v) => setDomicile(v as ServiceEventDomicile)}>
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
                  <Select value={custody} onValueChange={(v) => setCustody(v as ServiceEventCustody)}>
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
                <div className="space-y-1">
                  <Label>裁决类型（劳动仲裁）</Label>
                  <Select value={awardType} onValueChange={(v) => setAwardType(v as ServiceEventAwardType)}>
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
                  <Label>与原裁判是否无关（执行异议之诉）</Label>
                  <Select value={unrelated} onValueChange={(v) => setUnrelated(v as ServiceEventUnrelated)}>
                    <SelectTrigger aria-label="与原裁判是否无关">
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
              </>
            ) : null}

            <div className="space-y-1 sm:col-span-2">
              <Label>备注</Label>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>
        </details>

        {!isOutbound ? (
          <div className="space-y-2 border-t pt-3">
            <div className="text-[13px] font-medium">可生成的待核期限草稿</div>
            {candidates === null ? (
              <p className="text-[12px] text-muted-foreground">填写主体并选择程序后预览，请等待规则加载。</p>
            ) : candidates.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">当前程序与案件类别下无适用规则，可仅登记送达线索。</p>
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
                      <span className="space-y-0.5 text-[12px]">
                        <span className="block font-medium">
                          {c.name}
                          <Badge variant="outline" className="ml-2 h-5 px-1.5 text-[9px]">
                            {c.status === "AUTO" ? "系统建议" : c.status === "NEEDS_INFO" ? "待核" : "律师选用"}
                          </Badge>
                        </span>
                        <span className="block text-[11px] text-muted-foreground">{c.legalBasis}</span>
                        {c.conditionMessage ? <span className="block text-[11px] text-[var(--amber)]">{c.conditionMessage}</span> : null}
                        {c.draft ? (
                          <span className="block font-mono text-[11px]">
                            建议届满 {c.draft.dueKey}
                            {c.draft.rolled ? `（原算 ${c.draft.rawDueKey}）` : ""}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </div>
                );
              })
            )}
          </div>
        ) : null}

        <RelatedDeliveries rows={related} choice={choice} onSelect={setChoice}/>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button onClick={submit} disabled={pending || (!!related.length&&!choice) || !subjectName.trim() || (!isOutbound && candidates === null)}>
            {choice&&choice!=="DISTINCT"?"仅追加凭证":isOutbound ? "登记交邮事实" : selectedIds.length ? `登记并生成 ${selectedIds.length} 条草稿` : "仅登记送达线索"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
