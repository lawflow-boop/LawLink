"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BookOpenCheck, ExternalLink, Loader2, AlertTriangle, FileCheck2, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useArchiveDraft } from "./use-archive-draft";
import { ArchiveMaterials, CatalogPreview } from "./archive-materials";
import { archiveUploadCategory, type ArchiveFile } from "@/lib/archive/matching";
import { orderedSelection } from "@/lib/archive/catalog";
import { archiveGaps } from "@/lib/archive/preparation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { archiveMatter, getArchivePrepData, previewArchiveCatalog } from "@/server/archive/actions";
import { uploadDocument } from "@/server/documents/actions";
import { shDayKey } from "@/lib/ui/sh-time";
import { prepareArchiveForm } from "@/server/archive/generate";
import { CLOSED_REASON_CN, formLabels, type FormKind } from "@/server/archive/schemas";
import type { ArchiveChecklist, ArchiveChecklistItem } from "@/lib/archive/checklists";
import type { ArchiveClosedReason } from "@prisma/client";
import { supplementLabels,supplementChecks } from "@/lib/archive/supplement";
import type { SupplementInput } from "@/server/archive/schemas";
import { ARCHIVE_MANUAL_CHECKS } from "@/lib/archive/snapshot";
import { actionErrorMessage } from "@/lib/action-error";

interface Props {
  matterId: string;
  onReviewClosure?: () => void;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

export function ArchiveWizardDialog({ matterId, open, onOpenChange, onReviewClosure }: Props) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [checklist, setChecklist] = useState<ArchiveChecklist | null>(null);
  const [assignments, setAssignments] = useState<Record<string, string[]>>({});
  const [itemStatuses, setItemStatuses] = useState<Record<string, "MISSING" | "NOT_APPLICABLE">>({});
  const [itemNotes, setItemNotes] = useState<Record<string, string>>({});
  const [manualChecks, setManualChecks] = useState<Record<string, boolean>>({});
  const [manualNotes, setManualNotes] = useState<Record<string, string>>({});
  const [availableDocuments, setAvailableDocuments] = useState<ArchiveFile[]>([]);
  const [policy, setPolicy] = useState<Awaited<ReturnType<typeof getArchivePrepData>>["policy"] | null>(null);
  const [closedReason, setClosedReason] = useState<ArchiveClosedReason | "">("");
  const [completedAt, setCompletedAt] = useState<string>(shDayKey(new Date()));
  const [judgmentSummary, setJudgmentSummary] = useState("");
  const [summary, setSummary] = useState("");
  const [summaryFromClose, setSummaryFromClose] = useState(false);
  const [forceWithMissing, setForceWithMissing] = useState(false);
  const [uploadingItemId, setUploadingItemId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingItemRef = useRef<ArchiveChecklistItem | null>(null);

  const [templateIssue, setTemplateIssue] = useState<string | null>(null);
  const [supplement, setSupplement] = useState(false);
  const [history,setHistory]=useState<Awaited<ReturnType<typeof getArchivePrepData>>["history"]>(null);
  const [change,setChange]=useState<SupplementInput>({kind:"ADD",reason:"",target:""});
  const checks=supplement ? supplementChecks : ARCHIVE_MANUAL_CHECKS;
  const [uploadFolderId, setUploadFolderId] = useState<string | null>(null);
  const [closureIssue, setClosureIssue] = useState<string | null>(null);
  const [revision, setRevision] = useState<Awaited<ReturnType<typeof getArchivePrepData>>["revision"]>(null);
  const [view, setView] = useState<"pending"|"all"|"unused">("pending");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewArchiveCatalog>> | null>(null);
  const [order,setOrder] = useState<string[] | undefined>();
  const [progress,setProgress] = useState("");
  const [issues,setIssues] = useState<string[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const busy = !!uploadingItemId || isPending;

  type Prep=Awaited<ReturnType<typeof getArchivePrepData>>;
  const [access,setAccess]=useState<Prep["access"]>();
  const [form,setForm]=useState<(Awaited<ReturnType<typeof prepareArchiveForm>>&{kind:FormKind})|null>(null);
  const [reasonDetail,setReasonDetail]=useState("");
  const [originals,setOriginals]=useState("");
  const [resumeChecks,setResumeChecks]=useState<NonNullable<Prep["resumed"]>["verification"]>();
  const prepareOnly=!!access && (!access.submit||!["CLOSED","ARCHIVED"].includes(access.status));
  const selectedIds=new Set(Object.values(assignments).flat());
  const {init,flush,message,failure}=useArchiveDraft(matterId,open&&!loading&&access?{
    status:access.status,assignments,order:(order??[]).filter(id=>selectedIds.has(id)),
    versions:Object.fromEntries(availableDocuments.filter(f=>selectedIds.has(f.id)).map(f=>[f.id,f.version+"-"+f.sha256])),
    details:access.submit?{summary,judgmentSummary,completedAt,closedReason,reasonDetail,originals,change,itemNotes,itemStatuses,manualNotes}:undefined,
    verification:preview?{fingerprint:preview.fingerprint,manualChecks}:resumeChecks
  }:null);
  function leave(after?:()=>void) {
    if (busy) return;
    startTransition(async()=>{
      try { await flush(); onOpenChange(false); after?.(); } catch { /* 保留当前窗口并显示失败提示 */ }
    });
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    getArchivePrepData(matterId).then((data) => {
      if (!active) return;
      if(data.pending) {toast.warning("已有归档申请待审");onOpenChange(false);return;}
      const prior = data.revision;
      const resume=data.resumed;
      const details=resume?.details;
      init(data.draftRevision,resume?"已恢复 "+data.savedBy+" 整理的第 "+data.draftRevision+" 版草稿":"填写后自动保存草稿");
      setAccess(data.access);
      setForm(null);
      setReasonDetail(details?.reasonDetail??data.priorDetails?.reasonDetail??"");
      setOriginals(details?.originals??data.priorDetails?.originals??"");
      setResumeChecks(resume?.verification);
      setChecklist(data.checklist);
      setPolicy(data.policy);
      setAvailableDocuments(data.availableDocuments);
      setClosureIssue(data.closureIssue);
      setTemplateIssue(data.templateIssue);
      setSupplement(data.matter.status === "ARCHIVED");
      setUploadFolderId(data.uploadFolderId);
      setRevision(prior);
      setHistory(data.history);
      setChange(details?.change ?? data.change ?? {kind:"ADD",reason:"",target:""});
      setAssignments(data.assignments);
      setItemStatuses(details?.itemStatuses ?? prior?.restored?.statuses ?? {});
      setItemNotes(details?.itemNotes ?? prior?.restored?.notes ?? {});
      setManualNotes(details?.manualNotes ?? prior?.restored?.manualNotes ?? {});
      setManualChecks({});
      setForceWithMissing(false);
      setView(data.history?"all":"pending"); setPreview(null); setOrder(resume?.order ?? prior?.restored?.order); setProgress("");
      setIssues([...(resume?.skipped?["有 "+resume.skipped+" 份材料版本变化或不可用，已取消选择，请复核。"]:[]),
        ...(resume?.statusChanged?["案件状态已变化，请重新核对结案信息。"]:[])]);
      const closed=data.history?.completedAt??data.matter.closedAt??prior?.completedAt;
      setCompletedAt(closed?shDayKey(closed):"");
      setClosedReason(data.history?.closedReason ?? details?.closedReason ?? prior?.closedReason ?? data.previousClosedReason ?? "");
      setJudgmentSummary(data.history?.judgmentSummary ?? details?.judgmentSummary ?? prior?.judgmentSummary ?? "");
      setSummary(data.history?.summary ?? (details && (!resume?.statusChanged||details.summary.trim()) ? details.summary : undefined) ?? prior?.summary ?? data.existingSummary ?? "");
      setSummaryFromClose(!details && !prior && !!data.existingSummary);
      setLoading(false);
    }).catch((err) => {
      if (!active) return;
      toast.error("加载归档数据失败", { description: actionErrorMessage(err) });
      onOpenChange(false);
    });
    return () => { active = false; };
  }, [open, matterId, onOpenChange, init]);

  function requestForm(kind:FormKind,confirmHash?:string) {
    startTransition(async()=>{
      try {
        const result=await prepareArchiveForm({matterId,kind,summary,closedReason,reasonDetail,originals,judgmentSummary,confirmHash});
        if(!result.id) {setForm({...result,kind});return;}
        const fresh=await getArchivePrepData(matterId);
        if(!fresh.availableDocuments.some(doc=>doc.id===result.id))throw new Error("请重新打开核对文件权限");
        setAvailableDocuments(fresh.availableDocuments);
        setIssues([]);
        setAssignments(current=>({...current,[kind]:[result.id!]}));
        setItemNotes(current=>({...current,[kind]:"已核对系统生成件"}));
        resetVerification();
        toast.success("已关联"+result.title+"，可下载核对或上传签署件");
      } catch(err) { setForm(null); toast.error(actionErrorMessage(err)); }
    });
  }

  function resetVerification() {
    setForm(null);
    setResumeChecks(undefined);
    setPreview(null);
    setManualChecks({});
    setForceWithMissing(false);
  }

  function triggerUpload(item: ArchiveChecklistItem | null) {
    pendingItemRef.current = item;
    fileInputRef.current?.click();
  }

  function selectFile(key:string, id:string, add:boolean) {
    const list=assignments[key] ?? [];
    const file=availableDocuments.find(f=>f.id===id);
    const other=availableDocuments.find(f=>file?.sha256 && f.sha256===file.sha256 && f.id!==id &&
      Object.values(assignments).some(ids=>ids.includes(f.id)));
    if (add && other) {
      toast.warning("已选相同内容的文件，请使用同一份材料关联多个项目", {description:other.name});
      return;
    }
    resetVerification();
    if(Object.hasOwn(formLabels,key))setItemNotes(current=>({...current,[key]:""}));
    setAssignments({...assignments,[key]:add?[...new Set([...list,id])]:list.filter(value=>value!==id)});
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const item = pendingItemRef.current;
    pendingItemRef.current = null;
    if (!files.length) return;
    setUploadingItemId(item?.id ?? "batch");
    const results: string[] = [];
    const ids = new Set<string>();
    let count=0;
    try {
      for (const [index,file] of files.entries()) {
        setProgress(`正在上传 ${index+1}/${files.length} · ${file.name}`);
        try {
          const fd = new FormData();
          fd.set("matterId", matterId);
          if (uploadFolderId) fd.set("folderId",uploadFolderId);
          fd.set("name",file.name.replace(/\.[^.]+$/,"") || file.name);
          fd.set("category",item ? archiveUploadCategory(item.id) : "OTHER");
          if (item) fd.set("archiveChecklistItemId",item.id);
          fd.set("archiveReuse","true");
          fd.set("encrypted","true");
          fd.set("file",file);
          const result = await uploadDocument(fd);
          ids.add(result.id);
          if ("reused" in result && result.reused) results.push(file.name+" · 已有相同文件，未重复上传");
          else count++;
        } catch(error) {
          results.push(file.name+" · 上传失败："+actionErrorMessage(error));
        }
      }
      if (ids.size) {
        const data = await getArchivePrepData(matterId);
        const available = new Map(data.availableDocuments.map(doc=>[doc.id,doc]));
        const next: Record<string,string[]> = {};
        for (const [key,values] of Object.entries(assignments)) {
          next[key]=values.filter(id=>available.has(id));
          if(next[key].length!==values.length) results.push("原选文件已不可用，请检查材料清单");
        }
        if (item) {
          const selected = new Set(next[item.id] ?? []);
          for (const id of ids) {
            const doc=available.get(id);
            if (!doc || doc.inOriginal || doc.unsafeDraft) results.push("文件未自动关联，请在全部项目中核对");
            else selected.add(id);
          }
          const replacements=[...ids].filter(id=>selected.has(id));
          if(!supplement && Object.hasOwn(formLabels,item.id) && replacements.length){
            next[item.id]=replacements;
            setItemNotes(current=>({...current,[item.id]:"已上传定稿"}));
          }else next[item.id]=[...selected];
        }
        setAvailableDocuments(data.availableDocuments);
        setAssignments(next);
        setPolicy(data.policy);
        setClosureIssue(data.closureIssue);
        setTemplateIssue(data.templateIssue);
        setUploadFolderId(data.uploadFolderId);
        resetVerification();
        setView(item ? "all" : "pending");
      }
    } catch (error) {
      results.push("材料列表刷新失败，请重新打开归档窗口核对已上传文件。"+actionErrorMessage(error));
    } finally {
      setIssues(results);
      setProgress(`共处理 ${files.length} 份，新增 ${count} 份`);
      setUploadingItemId(null);
    }
  }

  const missingRequired = checklist
    ? checklist.items.filter((i) => !i.autoGenerated && i.required && !(assignments[i.id]?.length > 0))
    : [];

  const gaps = checklist ? archiveGaps(checklist, {
    checks, summary, completedAt, assignments, itemStatuses, itemNotes, manualChecks, forceWithMissing
  }) : [];
  if (supplement && (!change.reason.trim() || (change.kind!=="ADD" && !change.target)))
    gaps.unshift({target:"supplement",label:"请填写补充说明并核对对象"});
  if (supplement && !Object.values(assignments).some(ids=>ids.length))
    gaps.push({target:"supplement",label:"选择本次补充材料"});
  if (!closedReason) gaps.unshift({ target: "archive-reason", label: "请选择结案方式" });
  if (templateIssue) gaps.unshift({ target: "archive-template", label: "查看卷宗模板异常" });
  if (!policy?.configured) gaps.unshift({ target: "archive-policy", label: "请管理员配置归档制度" });
  if (closureIssue) gaps.unshift({ target: "archive-blocker", label: "查看归档前置事项" });

  const blocking = preview ? gaps : gaps.filter(g=>!g.target.startsWith("archive-manual-"));
  function locateGap() {
    if (blocking[0]?.target.startsWith("archive-item-")) setView("all");
    requestAnimationFrame(()=>{
    const target = document.getElementById(blocking[0].target);
    const explanation=target?.querySelector("details");
    if (explanation) explanation.open=true;
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
    });
  }

  function showCatalog(nextOrder?:string[]) {
    if (!checklist || busy) return;
    const selected=orderedSelection(checklist, assignments).ids;
    const retained=order?.filter(id=>selected.includes(id)) ?? [];
    const ids=nextOrder ?? [...retained,...selected.filter(id=>!retained.includes(id))];
    startTransition(async()=>{
      try {
        const data=await previewArchiveCatalog({matterId,assignments,order:ids,supplement:supplement?change:undefined,
          fields:supplement?undefined:{summary,closedReason,judgmentSummary,reasonDetail,originals}});
        setOrder(ids);
        setIssues([]);
        setManualChecks(resumeChecks?.fingerprint===data.fingerprint ? resumeChecks.manualChecks : {});
        setResumeChecks(undefined);
        setPreview(data);
        if (!preview) requestAnimationFrame(()=>{
          scroller.current?.scrollTo({top:0});
          scroller.current?.focus({preventScroll:true});
        });
      } catch (error) {
        resetVerification();
        setIssues([actionErrorMessage(error)]);
        requestAnimationFrame(()=>scroller.current?.querySelector("ul[role=alert]")?.scrollIntoView({block:"center"}));
        toast.error("无法预览目录",{description:actionErrorMessage(error)});
      }
    });
  }

  function handleSubmit() {
    if (busy || loading || gaps.length || !closedReason || !preview || !order) return;
    startTransition(async () => {
      try {
        const checklistItems = Object.fromEntries((checklist?.items ?? []).filter((item) => !item.autoGenerated).map((item) => {
          const documentIds = assignments[item.id] ?? [];
          return [item.id, {
            status: documentIds.length ? "ATTACHED" as const : itemStatuses[item.id] ?? "MISSING" as const,
            documentIds,
            note: documentIds.length && !Object.hasOwn(formLabels,item.id) ? "" : itemNotes[item.id] ?? ""
          }];
        }));
        const draftRevision=await flush();
        const result = await archiveMatter({
          draftRevision,reasonDetail,originals,
          matterId, order, supplement:supplement?change:undefined, catalogFingerprint: preview.fingerprint,
          summary,
          closedReason,
          completedAt: new Date(`${completedAt}T00:00:00+08:00`),
          judgmentSummary,
          checklistItems,
          manualChecks: Object.fromEntries(checks.map((item) => [item.id, { confirmed: !!manualChecks[item.id], note: manualNotes[item.id] ?? "" }])),
          forceWithMissing
        });
        toast.success(
          result.status === "APPROVED"
            ? `案件已归档（${result.archiveNo}）`
            : `归档申请已提交（${result.archiveNo}），等待审批`,
          {
            description: "卷宗封皮 + 目录已自动生成至归档卷宗"
          }
        );
        onOpenChange(false);
        router.refresh();
      } catch (err) {
        setPreview(null); setManualChecks({}); setView("all");
        toast.error("归档失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) leave(); }}>
      <DialogContent className="max-w-5xl grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileCheck2 className="h-5 w-5 text-primary" />
            {supplement ? "补充归档" : prepareOnly?"整理归档材料":"归档案件"}
          </DialogTitle>
          <DialogDescription>
            {prepareOnly?"先整理本案材料。结案后由主办或协办核对送审。":preview ? "卷宗预览与核验 · 确认材料顺序及页数，再提交审批。" : "材料整理 · 先处理缺项和建议，再预览卷宗目录。"}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div ref={scroller} tabIndex={-1} className="min-h-0 min-w-0 overflow-y-auto pr-2">
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              {!preview && <>
              {closureIssue && (
                <div id="archive-blocker" tabIndex={-1} className="rounded-md bg-muted p-3 text-sm">
                  <p className="font-medium">归档前需处理</p>
                  <p className="mt-1">{closureIssue}</p>
                  {onReviewClosure && <Button variant="link" className="h-7 p-0" disabled={busy}
                    onClick={() => leave(onReviewClosure)}>保存并返回收尾核对</Button>}
                </div>
              )}
              {templateIssue && <p id="archive-template" tabIndex={-1} className="text-sm text-destructive">{templateIssue}</p>}
              {supplement && !uploadFolderId && <p className="text-sm text-destructive">本案缺少结案或归档卷宗，暂不能补传新文件，请联系管理员。</p>}
              {revision && (
                <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
                  <p className="font-medium">上次退回意见</p>
                  <p className="whitespace-pre-wrap break-words">{revision.reviewNote || "未填写意见"}</p>
                  <p className="text-xs text-muted-foreground">
                    {!revision.restored ? "原清单无法匹配，请重新选择材料。" :
                      revision.restored.skipped ? `有 ${revision.restored.skipped} 份原材料已变更或不可用，请重新核对。` : "已带入上次提交的材料选择与说明。"}
                    请重新完成人工核验。
                  </p>
                </div>
              )}
              {!prepareOnly && (history ? <section id="supplement" tabIndex={-1} className="space-y-2 text-sm">
                <h3 className="font-semibold">已批准卷宗 · 只读</h3>
                {history.batches.map(b=><p key={b.number} className="break-words">{[b.number,b.label,b.count+" 份",b.target,b.reason].filter(Boolean).join(" · ")}</p>)}
                <p>原卷待补缺项　{history.gaps.map(([,label])=>label).join("、")||"无"}</p>
                <p>结案日期　{completedAt} · {history.reasonDetail || (closedReason && CLOSED_REASON_CN[closedReason])}</p>
                <details><summary className="cursor-pointer">查看原卷结案信息</summary>
                  <p className="whitespace-pre-wrap break-words">{history.summary}</p><p className="whitespace-pre-wrap break-words">{history.judgmentSummary}</p>
                </details>
                <div className="flex flex-wrap gap-2">{(Object.keys(supplementLabels) as SupplementInput["kind"][]).map(kind=>
                  <Button key={kind} size="sm" variant={change.kind===kind?"default":"outline"}
                    disabled={kind==="FILL"&&!history.gaps.length||kind==="CORRECT"&&!history.targets.length}
                    onClick={()=>{resetVerification();setChange({...change,kind,target:""});}}>{supplementLabels[kind]}</Button>)}</div>
                {change.kind!=="ADD" && <select className="w-full rounded-md border bg-background p-2" aria-label="补充对象" value={change.target}
                  onChange={e=>{resetVerification();setChange({...change,target:e.target.value});}}><option value="">选择补充对象</option>
                  {(change.kind==="FILL"?history.gaps:history.targets).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>}
                <Textarea aria-label="补充原因" maxLength={1000} value={change.reason} placeholder="说明本次补充原因和涉及的材料" onChange={e=>{resetVerification();setChange({...change,reason:e.target.value});}}/>
              </section> : (
              <section className="space-y-3">
                <h3 className="text-sm font-medium">结案信息</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="archive-reason" className="text-xs">结案方式 *</Label>
                    <Select
                      value={closedReason}
                      onValueChange={(v) => {resetVerification();setClosedReason(v as ArchiveClosedReason);setReasonDetail("");}}
                    >
                      <SelectTrigger id="archive-reason" className="h-9">
                        <SelectValue placeholder="请选择结案方式" />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(CLOSED_REASON_CN) as ArchiveClosedReason[]).map((k) => (
                          <SelectItem key={k} value={k}>
                            {CLOSED_REASON_CN[k]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="archive-date" className="text-xs">结案日期（取自结案记录）</Label>
                    <Input
                      id="archive-date" type="date"
                      value={completedAt}
                      readOnly
                      className="h-9"
                    />
                  </div>
                </div>
                {closedReason==="OTHER" && <label className="block text-xs">具体结案方式
                  <Input list="closing-options" maxLength={80} value={reasonDetail} placeholder="按实际办结阶段填写" onChange={e=>{resetVerification();setReasonDetail(e.target.value);}}/>
                  <datalist id="closing-options">{(checklist?.kind==="LEGAL_COUNSEL"?["期满","续约","提前终止"]:checklist?.kind==="NON_LITIGATION"?["服务完成","提前终止","解除委托"]:["仲裁裁决","执行完毕","解除委托"]).map(v=><option key={v} value={v}/>)}</datalist>
                </label>}
                <div className="space-y-1.5">
                  <Label className="text-xs">{checklist?.kind==="LITIGATION"?"裁判或办理结果摘要":"服务结果摘要"}</Label>
                  <Textarea
                    maxLength={2000} value={judgmentSummary}
                    onChange={(e) => {resetVerification();setJudgmentSummary(e.target.value);}}
                    placeholder="按实际办理结果填写"
                    rows={2}
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between">
                    <Label className="text-xs">结案小结 *</Label>
                    {summaryFromClose && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-primary">
                        <Sparkles className="h-3 w-3" />
                        已引用结案时填写的小结，可直接编辑
                      </span>
                    )}
                  </div>
                  <Textarea
                    id="archive-summary" maxLength={4000} value={summary}
                    onChange={(e) => {
                      resetVerification();setSummary(e.target.value);
                      setSummaryFromClose(false);
                    }}
                    placeholder="案件办理过程概述、关键节点、得失复盘等"
                    rows={3}
                  />
                </div>
                <label className="block text-xs">原件去向
                  <Input value={originals} placeholder="未填写时在登记表中留待核实" maxLength={500} onChange={e=>{resetVerification();setOriginals(e.target.value);}}/>
                </label>
              </section>))}

              <section id="archive-policy" tabIndex={-1} className="space-y-2">
                <h3 className="text-sm font-medium">制度依据</h3>
                {policy?.configured ? (
                  <div className="rounded-lg border bg-muted/30 p-3">
                    <p className="flex items-center gap-2 text-sm font-medium"><BookOpenCheck className="h-4 w-4 text-primary" />{policy.name} · {policy.version}</p>
                    <p className="mt-1 text-xs text-muted-foreground">生效日期：{policy.effectiveAt}。本次申请会固定制度原文及内容校验值。</p>
                    <a href={`/api/firm-files/${policy.sourceFileId}/download?inline=1`} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-primary underline">查看制度原文：{policy.sourceFileName}<ExternalLink className="h-3 w-3" /></a>
                  </div>
                ) : (
                  <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>尚未配置律所归档制度</AlertTitle><AlertDescription>系统内置清单不能代替本所制度。请管理员先到“管理后台—归档制度”关联现行制度原文。</AlertDescription></Alert>
                )}
              </section>

              <input ref={fileInputRef} aria-label="选择归档文件" type="file" multiple className="hidden" onChange={handleFileSelected}/>
              {progress && <p role="status" className="break-all text-sm">{progress}</p>}
              {issues.length>0 && <ul role="alert" className="max-h-36 overflow-auto rounded-lg bg-muted p-3 text-xs leading-6">
                {issues.map((msg,index)=><li className="break-all" key={index}>{msg}</li>)}
              </ul>}
              {!prepareOnly && !supplement && access?.read && access.upload && <section className="space-y-2 rounded-lg border p-3 text-sm">
                <h3 className="font-semibold">行政材料</h3>
                <p className="text-xs text-muted-foreground">先预览，再确认生成。上传定稿或签署件后只替换本项选择，原文件仍保留。</p>
                {checklist?.items.filter(item=>Object.hasOwn(formLabels,item.id)).map(item=>{
                  const kind=item.id as FormKind;
                  const file=availableDocuments.find(d=>d.id===assignments[kind]?.[0]);
                  return <div key={kind} className="flex flex-wrap items-center gap-2">
                    <span className="mr-auto">{formLabels[kind]}</span>
                    {file && !access.download && <span className="text-xs">{file.name}</span>}
                    {file && access.download && <a className="break-all text-xs text-primary underline" href={`/api/documents/${file.id}/download`}>{file.generatedForm?"已生成 · 下载":file.name}</a>}
                    {file&&!file.generatedForm&&<label className="flex items-center gap-1 text-xs"><Checkbox checked={itemNotes[kind]==="已上传签署件"} onCheckedChange={v=>{resetVerification();setItemNotes({...itemNotes,[kind]:v?"已上传签署件":"已上传定稿"});}}/>已签署</label>}
                    <Button size="sm" variant="outline" onClick={()=>requestForm(kind)}>预览{formLabels[kind]}</Button>
                    <Button size="sm" variant="ghost" onClick={()=>triggerUpload(item)}>上传定稿</Button>
                  </div>;
                })}
                {form && <div className="space-y-2 rounded-md bg-muted p-3">
                  <h4 className="font-medium">{form.title} · 待核对</h4>
                  {form.finance && <p className="text-xs text-muted-foreground">{form.finance}</p>}
                  <div className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-sm leading-6">{form.lines.join("\n")}</div>
                  <Button size="sm" onClick={()=>requestForm(form.kind,form.hash)}>确认生成并关联</Button>
                  <Button variant="ghost" size="sm" onClick={()=>setForm(null)}>收起预览</Button>
                </div>}
              </section>}
              {checklist && <ArchiveMaterials files={availableDocuments} checklist={checklist} assignments={assignments}
                disabled={busy} allowExceptions={!supplement&&access?.submit!==false} canUpload={access?.upload!==false&&(!supplement||!!uploadFolderId)} view={view} changeView={setView}
                upload={triggerUpload} select={selectFile} notes={itemNotes} statuses={itemStatuses}
                explain={(key,status,note)=>{
                  resetVerification();
                  setItemStatuses(current=>({...current,[key]:status}));
                  setItemNotes(current=>({...current,[key]:note}));
                }}/>}
              {!prepareOnly && missingRequired.length > 0 && (
                <Alert id="archive-exception" tabIndex={-1} variant="destructive" className="border-destructive/50 bg-destructive/10 text-destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle className="text-sm font-medium text-destructive">
                    仍有 {missingRequired.length} 项必交材料没有关联文件
                  </AlertTitle>
                  <AlertDescription className="mt-1 text-xs text-destructive/85">
                    <div className="mb-1">缺项：{missingRequired.map((x) => x.label).join("、")}</div>
                    <div>
                      请优先选择或补传实际文件。确实无法补齐或不适用时，逐项说明理由并申请例外审批。
                    </div>
                  </AlertDescription>
                  <label className="mt-3 flex cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={forceWithMissing}
                      onCheckedChange={(v) => setForceWithMissing(!!v)}
                    />
                    <span className="text-xs text-destructive">
                      申请缺项或不适用例外审批
                    </span>
                  </label>
                </Alert>
              )}

              </>}
              {preview && <>
                {supplement && <p className="break-words text-sm">{supplementLabels[change.kind]} · {change.reason}</p>}
                <CatalogPreview rows={preview.rows} files={availableDocuments} disabled={busy} move={(index,offset)=>{
                  const next=[...(order ?? [])];
                  [next[index],next[index+offset]]=[next[index+offset],next[index]];
                  showCatalog(next);
                }}/>
                {missingRequired.length>0 && <p className="text-sm text-amber-700">本次申请例外审批：{missingRequired.map(i=>i.label).join("、")}</p>}
              <section className="space-y-3">
                <div><h3 className="text-sm font-medium">人工核验事项</h3><p className="mt-1 text-xs text-muted-foreground">更换材料或调整缺项状态后需重新核验。审批人仍须独立复核。</p></div>
                <div className="space-y-2">{checks.map((item) => <div key={item.id} id={`archive-manual-${item.id}`} tabIndex={-1} className="rounded-lg border p-3"><label className="flex items-start gap-3"><Checkbox checked={!!manualChecks[item.id]} onCheckedChange={(value) => setManualChecks((current) => ({ ...current, [item.id]: value === true }))} /><span className="text-sm">{item.label}</span></label><Input className="mt-2" value={manualNotes[item.id] ?? ""} onChange={(event) => setManualNotes((current) => ({ ...current, [item.id]: event.target.value }))} aria-label={`${item.label}说明`} placeholder="必要时填写核验说明、原件去向或页码状态" maxLength={1000} /></div>)}</div>
              </section>

              </>}
              {/* 审批流程 */}
              {!prepareOnly && <Alert className="border-primary/30 bg-primary/5">
                <AlertTitle className="text-xs font-medium text-primary">
                  归档审批流程
                </AlertTitle>
                <AlertDescription className="mt-0.5 text-[11.5px] text-muted-foreground">
                  {supplement?"只审批本次补充材料，已批准的原卷和补卷保持不变。":"提交后固定本次材料名称、大小、内容校验值和制度版本。审批人逐项核验通过后，案件才转为已归档。"}
                </AlertDescription>
              </Alert>}
            </fieldset>
          </div>
        )}

        <DialogFooter className="flex-wrap items-center gap-2">
          {!loading && <span role="status" className="mr-auto text-xs text-muted-foreground">{message}</span>}
          {failure && <div role="alert" className="text-xs text-destructive">{failure} <button className="underline" onClick={()=>onOpenChange(false)}>放弃本地改动并退出</button></div>}
          {!loading && !prepareOnly && blocking.length > 0 && <button type="button" onClick={locateGap}
            className="mr-auto min-w-0 text-left text-xs font-medium text-primary underline underline-offset-4">
            待处理 {blocking.length} 项 · {blocking[0].label} →
          </button>}
          <Button variant="outline" onClick={() => {
            if (preview) { setPreview(null); setManualChecks({}); }
            else leave();
          }} disabled={busy}>{preview ? "返回整理" : "保存并退出"}</Button>
          {!prepareOnly && <Button onClick={preview ? handleSubmit : ()=>showCatalog()} disabled={busy || loading || blocking.length > 0}>
            {isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {preview ? "提交归档审批" : "预览卷宗目录"}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
