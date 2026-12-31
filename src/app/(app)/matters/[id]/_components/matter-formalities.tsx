"use client";

/** 「手续与用印」：委托手续、快递与卷宗文件。卷宗文件只收定稿、盖章件和法院文书，供审批与归档使用 */
import { useState, useTransition } from "react";
import Link from "next/link";
import { approvalHref } from "@/lib/approvals/workspace";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FilePlus2, FileSignature, FolderOpen, Plus, Stamp, Truck, Upload } from "lucide-react";
import type { DocumentCategory, DocumentSourceOrigin } from "@prisma/client";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState, SourceChip } from "@/components/patterns/moan";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { uploadDocument } from "@/server/documents/actions";
import { deleteExpress } from "@/server/express/actions";
import { canPreview, officePreviewKind } from "@/lib/storage/mime-ext";
import { documentSourceChip } from "@/lib/ui/moan-tones";
import { actionErrorMessage } from "@/lib/action-error";
import { cn, formatDate } from "@/lib/utils";
import type { ExpressItem, SealContractItem } from "./info-extras";

export type CaseFile = {
  sealAttachment?:boolean;status?:string;
  procedureId?:string|null;
  billingAttachments?: { billingId: string }[];
  isLatest?: boolean;
  id: string;
  name: string;
  category: DocumentCategory;
  mimeType: string | null;
  createdAt: Date;
  sourceParty: string | null;
  sourceOrigin: DocumentSourceOrigin | null;
  version: number;
  ocrStatus: "PENDING" | "READY" | "FAILED" | "SKIP" | null;
};

const CATEGORY_LABEL: Record<DocumentCategory, string> = {
  JUDGMENT: "裁判文书",
  PLEADING: "提交文书",
  EVIDENCE: "证据",
  PROCEDURE: "程序文件",
  CONTRACT: "合同",
  OTHER: "其他"
};
const CATEGORIES = Object.keys(CATEGORY_LABEL) as DocumentCategory[];
const NONE = "__none__";

/** 委托手续：合同类文件，以及程序文件与其他类中的授权、所函、风险告知、收案登记 */
export function isMandateFile(file: Pick<CaseFile, "name" | "category">) {
  return file.category === "CONTRACT" || ((file.category === "PROCEDURE" || file.category === "OTHER") && /委托|授权|所函|风险告知|收案登记/.test(file.name));
}

export function previewUrl(file: CaseFile) {
  if (officePreviewKind(file.mimeType, file.name)) return `/api/documents/${file.id}/preview`;
  if (canPreview(file.mimeType, file.name)) return `/api/documents/${file.id}/download?inline=1`;
  return null;
}

function FileLine({ file, label, seals }: { file: CaseFile; label: string; seals: SealContractItem[] }) {
  const preview = previewUrl(file);
  const chip = file.sourceOrigin ? documentSourceChip[file.sourceOrigin] : null;
  const sealState = seals.some((seal) => seal.stampedDoc?.id === file.id) ? "已盖章" : seals.some((seal) => seal.draftDoc?.id === file.id) ? "用章送审稿" : null;
  return (
    <div className="nd-line">
      <span className="k">{label}</span>
      <span className="v">
        {preview ? (
          <a href={preview} target="_blank" rel="noreferrer" title={file.name}>{file.name}</a>
        ) : (
          <span title={file.name}>{file.name}</span>
        )}
      </span>
      <span className="r">
        {sealState ? <span className={cn("badge", sealState === "已盖章" ? "b-green" : "b-slate")}>{sealState}</span> : null}
        {file.ocrStatus === "FAILED" ? <span className="badge b-red">识别失败</span> : null}
        {file.version > 1 ? <span className="t-mute">第 {file.version} 版</span> : null}
        {chip ? <SourceChip kind={chip.kind}>{chip.label}</SourceChip> : file.sourceParty ? <SourceChip kind="plain">{file.sourceParty}</SourceChip> : null}
        <span className="mono t-mute">{formatDate(file.createdAt)}</span>
        <a href={`/api/documents/${file.id}/download`} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm" aria-label={`下载 ${file.name}`}>下载</a>
      </span>
    </div>
  );
}

export function MandateCard({
  files,
  seals,
  onGenerate,
  onUpload
}: {
  files: CaseFile[];
  seals: SealContractItem[];
  onGenerate?: () => void;
  onUpload?: () => void;
}) {
  return (
    <section className="card" aria-label="委托手续">
      <div className="panel-head">
        <div className="panel-title">
          <FileSignature className="ic" strokeWidth={1.8} />
          委托手续
        </div>
        <div className="flex items-center gap-2">
          {onGenerate ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onGenerate}>
              <FilePlus2 />
              生成手续文件
            </button>
          ) : null}
          {onUpload ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onUpload}>
              <Upload />
              上传
            </button>
          ) : null}
        </div>
      </div>
      {files.length ? (
        files.map((file) => <FileLine key={file.id} file={file} label={file.category === "CONTRACT" ? "合同" : "手续文件"} seals={seals} />)
      ) : (
        <div className="nd-empty">暂无委托手续文件</div>
      )}
    </section>
  );
}

export function ExpressCard({ expresses, canManage, onAdd, rail = false }: { rail?: boolean; expresses: ExpressItem[]; canManage: boolean; onAdd?: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  async function remove(item: ExpressItem) {
    if (!(await confirmDialog({ title: `删除快递 ${item.trackingNo}？`, description: "删除后不再跟踪物流状态。", confirmText: "删除", danger: true }))) return;
    startTransition(async () => {
      try {
        await deleteExpress({ id: item.id });
        toast.success("快递已删除");
        router.refresh();
      } catch (err) {
        toast.error("删除失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <section className="card" aria-label={rail ? "快递收发" : "快递"}>
      <div className={rail ? "rail-sec-head" : "panel-head"}>
        {rail ? <><Truck /> 快递收发</> : (
          <div className="panel-title">
            <Truck className="ic" strokeWidth={1.8} />
            快递
          </div>
        )}
        {onAdd ? (
          <button type="button" className={rail ? "link ml-auto inline-flex items-center gap-1" : "btn btn-secondary btn-sm"} onClick={onAdd}>
            <Plus size={14} />
            登记快递
          </button>
        ) : null}
      </div>
      {expresses.length ? (
        expresses.map((item) => (
          <div key={item.id} className="nd-line">
            <span className="k">{item.direction === "OUTBOUND" ? "寄出" : "收件"}</span>
            <span className="v">{item.purpose}</span>
            <span className="r">
              <span className="mono t-mute">{item.trackingNo}</span>
              <span>{item.lastState ?? "待跟踪"}</span>
              <span className="mono t-mute">{formatDate(item.lastUpdateAt ?? item.createdAt)}</span>
              {canManage ? (
                <button type="button" className="btn btn-ghost btn-sm" disabled={pending} aria-label={`删除快递 ${item.trackingNo}`} onClick={() => void remove(item)}>
                  删除
                </button>
              ) : null}
            </span>
          </div>
        ))
      ) : (
        rail ? <div className="nd-empty">暂无收发记录</div> : <EmptyState compact icon={Truck} title="暂无快递" />
      )}
    </section>
  );
}

export function CaseFilesCard({ files, seals, onUpload }: { files: CaseFile[]; seals: SealContractItem[]; onUpload?: () => void }) {
  const [category, setCategory] = useState<DocumentCategory | "ALL">("ALL");
  const present = CATEGORIES.filter((key) => files.some((file) => file.category === key));
  const active = category !== "ALL" && present.includes(category) ? category : "ALL";
  const shown = active === "ALL" ? files : files.filter((file) => file.category === active);
  return (
    <section className="card" aria-label="卷宗文件">
      <div className="panel-head">
        <div className="panel-title">
          <FolderOpen className="ic" strokeWidth={1.8} />
          卷宗文件
          <span className="t-xs t-mute" style={{ fontWeight: 400 }}>定稿、盖章件和法院文书，供审批和归档使用</span>
        </div>
        {onUpload ? (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onUpload}>
            <Upload />
            上传文件
          </button>
        ) : null}
      </div>
      {present.length > 1 ? (
        <div className="dos-log-filters" role="group" aria-label="文件筛选">
          {(["ALL", ...present] as const).map((key) => (
            <button key={key} type="button" className={cn("dos-filter", active === key && "on")} aria-pressed={active === key} onClick={() => setCategory(key)}>
              {key === "ALL" ? "全部" : CATEGORY_LABEL[key]}
              <span>{key === "ALL" ? files.length : files.filter((file) => file.category === key).length}</span>
            </button>
          ))}
        </div>
      ) : null}
      {shown.length ? (
        shown.map((file) => <FileLine key={file.id} file={file} label={CATEGORY_LABEL[file.category]} seals={seals} />)
      ) : (
        <EmptyState compact icon={FolderOpen} title="暂无卷宗文件" description="草稿和工作底稿请留在本地，定稿后再上传" />
      )}
    </section>
  );
}

const SEAL_STATUS: Record<string, { label: string; tone: string }> = {
  PENDING: { label: "待审批", tone: "b-amber" },
  APPROVED: { label: "待盖章", tone: "b-blue" },
  STAMPED: { label: "已盖章", tone: "b-green" },
  REJECTED: { label: "已驳回", tone: "b-outline-red" },
  CANCELLED: { label: "已撤销", tone: "b-slate" }
};

export function PreviewApprovals({ seals, documents, requests }: {
  seals: SealContractItem[];
  documents: CaseFile[];
  requests: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [stampedOnly, setStampedOnly] = useState(false);
  const matched = seals.filter(s => (!stampedOnly || s.status === "STAMPED") &&
    [s.code, s.documentTitle, s.stampedDoc?.name].some(text => text?.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <section className="card preview-approvals" aria-label="审批">
      <div className="rail-sec-head"><Stamp /> 审批</div>
      {seals.length ? (
        <div className="preview-seals">
          <div className="flex flex-wrap items-center gap-2">
            <strong>用印 · {seals.length}</strong>
            <button type="button" className="link ml-auto" aria-pressed={stampedOnly} onClick={() => setStampedOnly(!stampedOnly)}>
              {stampedOnly ? "查看全部" : "只看已盖章"}
            </button>
          </div>
          {seals.length > 2 && <Input aria-label="搜索用印" placeholder="文件名或申请单号" type="search" value={query} onChange={e => setQuery(e.target.value)} />}
          {matched.map(seal => {
            const status = seal.progress ?? SEAL_STATUS[seal.status] ?? { label: "待核对", tone: "b-slate" };
            const file = documents.find(d => d.id === seal.stampedDoc?.id);
            const href = file && previewUrl(file);
            return (
              <div className="preview-seal" key={seal.id}>
                <Link href={approvalHref("SEAL_APPROVE", seal.id) + (seal.mine ? "&tab=mine" : "")}
                  aria-label={`查看用印申请 ${seal.code}`}>
                  <b>{seal.documentTitle}</b>
                  <span className="t-mute">{seal.code} · {formatDate(seal.createdAt)} {seal.progress?.handler}</span>
                </Link>
                <span className={cn("badge", status.tone)}>{status.label}</span>
                {href && <a className="link" href={href} target="_blank" rel="noreferrer">盖章件</a>}
              </div>
            );
          })}
          {!matched.length && <div className="t-mute">无匹配用印记录</div>}
        </div>
      ) : null}
      {requests}
      <div className="nd-empty preview-no-requests">暂无可见审批记录</div>
    </section>
  );
}

type FormalityTab = "ALL" | "MANDATE" | "FILES" | "SEALS" | "EXPRESS";

/**
 * 一页式合并台账：委托手续、卷宗文件、用印申请与快递收发合一展示，消除四张空卡片。
 */
export function UnifiedFormalitiesCard({
  selectedKey,
  onSelect,
  documents,
  seals,
  expresses,
  canManage,
  onGenerate,
  onUpload
}: {
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  documents: CaseFile[];
  seals: SealContractItem[];
  expresses: ExpressItem[];
  canManage: boolean;
  onGenerate?: () => void;
  onUpload?: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [tab, setTab] = useState<FormalityTab>("ALL");

  const [state, setState] = useState("");
  const labelOf = (s: SealContractItem) => s.progress?.label ?? SEAL_STATUS[s.status]?.label ?? "待核对";
  const states = Array.from(new Set([
    ...seals.map(labelOf), ...expresses.map(e => e.lastState || "待跟踪"),
    ...(documents.length ? ["已入卷"] : [])
  ]));
  const selectedState = states.includes(state) ? state : "";
  const matches = (label: string) => !selectedState || selectedState === label;
  const shownSeals = seals.filter(s => matches(labelOf(s)));
  const shownExpress = expresses.filter(e => matches(e.lastState || "待跟踪"));
  const file = documents.find(f => selectedKey === "doc-" + f.id);
  const stamp = seals.find(s => selectedKey === "seal-" + s.id);
  const parcel = expresses.find(e => selectedKey === "exp-" + e.id);
  const mandateFiles = documents.filter(isMandateFile);
  const caseFiles = documents.filter((file) => !isMandateFile(file));
  const total = documents.length + seals.length + expresses.length;

  const allGroups: { key: FormalityTab; label: string; count: number }[] = [
    { key: "ALL", label: "全部", count: total },
    { key: "MANDATE", label: "委托手续", count: mandateFiles.length },
    { key: "FILES", label: "卷宗文件", count: caseFiles.length },
    { key: "SEALS", label: "用印", count: seals.length },
    { key: "EXPRESS", label: "快递", count: expresses.length }
  ];
  const groups = allGroups.filter((g) => g.key === "ALL" || g.count > 0);

  const activeTab = groups.some((g) => g.key === tab) ? tab : "ALL";
  const showSeals = activeTab === "ALL" || activeTab === "SEALS";
  const showExpress = activeTab === "ALL" || activeTab === "EXPRESS";
  const showMandate = activeTab === "ALL" || activeTab === "MANDATE";
  const showFiles = activeTab === "ALL" || activeTab === "FILES";
  const visibleCount = (showSeals ? shownSeals.length : 0) + (showExpress ? shownExpress.length : 0)
    + (matches("已入卷") ? (showMandate ? mandateFiles.length : 0) + (showFiles ? caseFiles.length : 0) : 0);

  async function removeExpress(item: ExpressItem) {
    if (!(await confirmDialog({ title: `删除快递 ${item.trackingNo}？`, description: "删除后不再跟踪物流状态。", confirmText: "删除", danger: true }))) return;
    startTransition(async () => {
      try {
        await deleteExpress({ id: item.id });
        toast.success("快递已删除");
        router.refresh();
      } catch (err) {
        toast.error("删除失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <section className="card" aria-label="手续与卷宗">
      <div className="panel-head flex-wrap">
        <div className="panel-title">
          <FolderOpen className="ic" strokeWidth={1.8} />
          手续与卷宗
          {total > 0 ? <span className="mo-count">{visibleCount === total ? total : visibleCount + " / " + total}</span> : null}
          <span className="t-xs t-mute" style={{ fontWeight: 400 }}>用印、快递与定稿卷宗</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onGenerate && <button type="button" className="btn btn-ghost btn-sm" onClick={onGenerate}>
            <FilePlus2 />生成手续文件
          </button>}
          {onUpload ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onUpload}>
              <Upload />
              上传文件
            </button>
          ) : null}
        </div>
      </div>

      {total > 0 ? (
        <div className="dos-log-filters" role="group" aria-label="手续与卷宗筛选">
          {groups.map((g) => (
            <button
              key={g.key}
              type="button"
              className={cn("dos-filter", activeTab === g.key && "on")}
              aria-pressed={activeTab === g.key}
              onClick={() => setTab(g.key)}
            >
              {g.label}
              <span>{g.count}</span>
            </button>
          ))}
          <select className="ds-state" aria-label="手续状态" value={selectedState} onChange={e => setState(e.target.value)}>
            <option value="">全部状态</option>
            {states.map(label => <option key={label}>{label}</option>)}
          </select>
        </div>
      ) : null}
      {total > 0 && !visibleCount && <div className="nd-empty">暂无符合条件的记录
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setTab("ALL"); setState(""); }}>清除条件</button>
      </div>}
      {total === 0 ? (
        <div className="nd-empty">
          <span>暂无用印、快递或卷宗文件</span>
          <span className="t-faint">（草稿留在本地，定稿、盖章件与法院文书在此归集）</span>
        </div>
      ) : (
        <>
          {showSeals &&
            shownSeals.map((seal) => {
              const status = seal.progress ?? SEAL_STATUS[seal.status] ?? { label: "待核对", tone: "b-slate" };
              return (
                <div key={`seal-${seal.id}`} className="nd-line">
                  <span className="k">用印</span>
                  <span className="v" title={`${seal.documentTitle} · ${seal.code}`}>
                    <button className="ds-inspect" type="button" onClick={() => onSelect("seal-" + seal.id)}>{seal.documentTitle}</button>
                    <span className="ml-2 font-mono text-[11.5px] font-normal text-[var(--t-muted)]">{seal.code}</span>
                    {seal.progress?.handler && <span className="ml-2 t-xs t-mute">{seal.progress.handler}</span>}
                  </span>
                  <span className="r">
                    <span className={`badge ${status.tone}`}>{status.label}</span>
                    <span className="mono t-mute">{formatDate(seal.createdAt)}</span>
                    <Link href={approvalHref("SEAL_APPROVE", seal.id) + (seal.mine ? "&tab=mine" : "")} className="btn btn-ghost btn-sm" aria-label={`查看用印申请 ${seal.code}`}>
                      查看
                    </Link>
                  </span>
                </div>
              );
            })}
          {showExpress &&
            shownExpress.map((item) => (
              <div key={`exp-${item.id}`} className="nd-line">
                <span className="k">快递·{item.direction === "OUTBOUND" ? "寄出" : "收件"}</span>
                <button type="button" className="v ds-inspect" onClick={() => onSelect("exp-" + item.id)}>{item.purpose || item.trackingNo}</button>
                <span className="r">
                  <span className="mono t-mute">{item.trackingNo}</span>
                  <span>{item.lastState ?? "待跟踪"}</span>
                  <span className="mono t-mute">{formatDate(item.lastUpdateAt ?? item.createdAt)}</span>
                  {canManage ? (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={pending} aria-label={`删除快递 ${item.trackingNo}`} onClick={() => void removeExpress(item)}>
                      删除
                    </button>
                  ) : null}
                </span>
              </div>
            ))}
          {showMandate && matches("已入卷") &&
            mandateFiles.map((file) => (
              <FileLine key={`doc-${file.id}`} file={file} label={file.category === "CONTRACT" ? "委托合同" : "委托手续"} seals={seals} />
            ))}
          {showFiles && matches("已入卷") &&
            caseFiles.map((file) => (
              <FileLine key={`doc-${file.id}`} file={file} label={CATEGORY_LABEL[file.category]} seals={seals} />
            ))}
        </>
      )}
      <Sheet open={Boolean(file || stamp || parcel || selectedKey === "seals")} onOpenChange={open => { if (!open) onSelect(null); }}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetTitle className="break-words pr-7">{file?.name ?? stamp?.documentTitle ?? parcel?.purpose ?? "本案用印记录"}</SheetTitle>
          <SheetDescription>{file ? CATEGORY_LABEL[file.category] : stamp?.code ?? parcel?.trackingNo ?? "请按编号核对用印申请与节点的关系"}</SheetDescription>
          {selectedKey === "seals" && seals.map(s => <button key={s.id} type="button" className="block w-full border-b py-4 text-left"
            onClick={() => onSelect("seal-" + s.id)}>{s.documentTitle} · {s.code} · {labelOf(s)}</button>)}
          {stamp && <div className="mt-5 grid gap-4 text-sm">
            <p>申请时间　{formatDate(stamp.createdAt)}</p>
            <p>当前进度　{labelOf(stamp)}</p>
            {stamp.progress?.handler && <p>{stamp.progress.handler}</p>}
            {stamp.status === "APPROVED" && !stamp.stampedDoc && <p>审批已通过，尚未登记盖章回填。</p>}
            <Link className="btn btn-secondary" href={approvalHref("SEAL_APPROVE", stamp.id) + (stamp.mine ? "&tab=mine" : "")}>查看用印申请</Link>
          </div>}
          {parcel && <div className="mt-5 grid gap-4 text-sm">
            <p>{parcel.direction === "OUTBOUND" ? "寄出" : "收件"} · {parcel.lastState || "待跟踪"}</p>
            <p>登记日期　{formatDate(parcel.createdAt)}</p>
            {parcel.lastUpdateAt && <p>更新日期　{formatDate(parcel.lastUpdateAt)}</p>}
          </div>}
          {file && <div className="mt-5 grid gap-4 text-sm"><p>第 {file.version} 版 · {formatDate(file.createdAt)}</p>
            {previewUrl(file) && <a className="btn btn-secondary" href={previewUrl(file)!} target="_blank" rel="noreferrer">预览</a>}
            <a className="btn btn-secondary" href={`/api/documents/${file.id}/download`}>下载</a>
          </div>}
        </SheetContent>
      </Sheet>
    </section>
  );
}

export function UploadFileDialog({
  matterId,
  procedureId,
  sourceOptions,
  initialCategory,
  onClose
}: {
  matterId: string;
  procedureId: string | null;
  sourceOptions: string[];
  initialCategory: DocumentCategory;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<DocumentCategory>(initialCategory);
  const [sourceOrigin, setSourceOrigin] = useState(NONE);
  const [sourceParty, setSourceParty] = useState(NONE);
  const askParty = (category === "PLEADING" || category === "EVIDENCE") && sourceOptions.length > 0;

  function submit() {
    if (!file) return;
    startTransition(async () => {
      try {
        const data = new FormData();
        data.set("matterId", matterId);
        if (procedureId) data.set("procedureId", procedureId);
        data.set("file", file);
        data.set("name", name.trim() || file.name);
        data.set("category", category);
        if (sourceOrigin !== NONE) data.set("sourceOrigin", sourceOrigin);
        if (askParty && sourceParty !== NONE) data.set("sourceParty", sourceParty);
        await uploadDocument(data);
        toast.success("文件已上传");
        onClose();
        router.refresh();
      } catch (err) {
        toast.error("上传失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>上传卷宗文件</DialogTitle>
          <DialogDescription>请上传定稿、盖章件或法院文书。草稿和工作底稿留在本地。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="case-file">文件 *</Label>
            <Input id="case-file" type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </div>
          <div className="space-y-1.5">
            <Label>类别 *</Label>
            <Select value={category} onValueChange={(value) => setCategory(value as DocumentCategory)}>
              <SelectTrigger aria-label="类别"><SelectValue /></SelectTrigger>
              <SelectContent>{CATEGORIES.map((key) => <SelectItem key={key} value={key}>{CATEGORY_LABEL[key]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>来源</Label>
            <Select value={sourceOrigin} onValueChange={setSourceOrigin}>
              <SelectTrigger aria-label="来源"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>不标注</SelectItem>
                {(Object.keys(documentSourceChip) as DocumentSourceOrigin[])
                  .filter((key) => key !== "AI_EXTRACTED")
                  .map((key) => <SelectItem key={key} value={key}>{documentSourceChip[key].label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {askParty ? (
            <div className="space-y-1.5">
              <Label>所属当事人</Label>
              <Select value={sourceParty} onValueChange={setSourceParty}>
                <SelectTrigger aria-label="所属当事人"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>不标注</SelectItem>
                  {sourceOptions.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="case-file-name">显示名称</Label>
            <Input id="case-file-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="不填则使用文件名" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={pending}>取消</Button>
          <Button onClick={submit} disabled={pending || !file}>{pending ? "上传中…" : "上传"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
