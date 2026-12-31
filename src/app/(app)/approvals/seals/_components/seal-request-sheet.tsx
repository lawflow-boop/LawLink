"use client";

import { FormDialogContent as DialogContent, FormDialogBody, FormSection } from "@/components/patterns/form-dialog";

import { useState, useTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import { FileText, Loader2, Paperclip, Link2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogDescription,
  DialogTitle
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SealType } from "@prisma/client";
import { RadioChips } from "@/components/ui/radio-chips";
import { createSealRequest, getSealRequestFormConfig } from "@/server/seals/actions";
import { ApprovalChainPreviewCard } from "@/components/approvals/approval-chain-preview";
import { SEAL_TYPE_LABELS } from "@/lib/approvals/unified-types";
import {
  type SealTypeConfigRow,
  type MatterOption,
  SEAL_TYPE_CN
} from "./seal-types";
import { MatterCombobox } from "./matter-combobox";
import { actionErrorMessage } from "@/lib/action-error";


function isPdfFile(file: File) {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

type SealFormConfig = Awaited<ReturnType<typeof getSealRequestFormConfig>>;

type SealFormProps = {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  configs: SealTypeConfigRow[];
  matters: MatterOption[];
  onSubmitted?: (id: string) => void;
  preset: {
    companion?:{id:string;label:string;files:{id:string;name:string}[]};
    draftDocId?: string;
    matterId?: string;
    documentTitle?: string;
  } | null;
};

export function SealRequestSheet(props: SealFormProps) {
  // 关闭后不保留待盖章稿，切换卷宗也不继承上一份申请。
  if (!props.open) return null;
  return <SealForm key={JSON.stringify(props.preset)} {...props} />;
}

function SealForm({
  open,
  onOpenChange,
  configs,
  matters,
  preset,
  onSubmitted
}: SealFormProps) {
  const [unified, setUnified] = useState(true);
  const [sealDocTypeId, setSealDocTypeId] = useState("");
  const [purposeConfigId, setPurposeConfigId] = useState("");
  const [alsoLegalRep, setAlsoLegalRep] = useState(false);
  const [docTypes, setDocTypes] = useState<SealFormConfig["docTypes"]>([]);
  const [purposes, setPurposes] = useState<SealFormConfig["purposes"]>([]);
  const [selectedSealTypes, setSelectedSealTypes] = useState<SealType[]>([]);
  const [chainValid, setChainValid] = useState(true);
  useEffect(() => {
    if (open) {
      getSealRequestFormConfig()
        .then((cfg) => {
          setUnified(cfg.unified);
          setDocTypes(cfg.docTypes);
          setPurposes(cfg.purposes);
          if (!cfg.unified) {
            setChainValid(true);
            setSelectedSealTypes((prev) => (prev.length > 1 ? [prev[0]] : prev));
          }
        })
        .catch(() => toast.error("无法读取用章配置，请重新打开申请"));
    }
  }, [open]);
  const [selectedMatterId, setMatterId] = useState<string>("");
  /** 本次用印说明：一句话，说明这次为什么盖章；分类由上方「文书类型 / 用章事项」承担 */
  const [purpose, setPurpose] = useState(preset?.companion?.label.slice(0,60)??"");
  const [selectedPdf,setSelectedPdf]=useState("");
  const [manualTitle, setDocumentTitle] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [crossPage, setCrossPage] = useState(false);
  const [copies, setCopies] = useState(1);
  const [urgency, setUrgency] = useState<"NORMAL" | "URGENT">("NORMAL");
  const [requestNote, setRequestNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const documentTitle = manualTitle ?? preset?.documentTitle ?? preset?.companion?.files.find(f=>f.id===selectedPdf)?.name ?? file?.name.replace(/\.pdf$/i, "").trim().slice(0, 200) ?? "";
  const matterId = preset?.matterId || selectedMatterId;

  const enabledConfigs = configs.filter((c) => c.enabled);
  const hasExisting = !!(preset?.draftDocId||selectedPdf);
  const primaryLegacySealType = selectedSealTypes[0] ?? null;
  const canLegacyAlsoLegalRep =
    !unified &&
    Boolean(primaryLegacySealType) &&
    primaryLegacySealType !== "LEGAL_REP_SEAL" &&
    enabledConfigs.some((c) => c.type === "LEGAL_REP_SEAL");
  const legacyFilteredPurposes = purposes.filter((p) => {
    if (!primaryLegacySealType) return true;
    if (!p.allowedSealTypes.includes(primaryLegacySealType)) return false;
    if (alsoLegalRep && !p.allowedSealTypes.includes("LEGAL_REP_SEAL")) return false;
    return true;
  });

  const toggleSealType = (t: SealType) => {
    if (!unified) {
      setSelectedSealTypes([t]);
      if (t === "LEGAL_REP_SEAL") setAlsoLegalRep(false);
      setPurposeConfigId((prev) => {
        if (!prev) return prev;
        const found = purposes.find((p) => p.id === prev);
        return found && found.allowedSealTypes.includes(t) ? prev : "";
      });
      return;
    }
    setSelectedSealTypes((prev) =>
      prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]
    );
  };

  const submit = () => {
    if (!selectedSealTypes.length) {
      toast.error("请至少选择一种印章");
      return;
    }
    if (unified) {
      if (!sealDocTypeId) {
        toast.error(docTypes.length ? "请选择文书类型" : "管理员尚未配置用章文书类型，请联系管理员在管理后台配置");
        return;
      }
      if (!chainValid) {
        toast.error("当前审批链配置存在冲突或缺少审批人，暂无法提交");
        return;
      }
    } else if (!purposeConfigId) {
      toast.error(legacyFilteredPurposes.length ? "请选择用章事项" : "当前印章暂无可用的用章事项，请联系管理员配置");
      return;
    }
    if (!purpose.trim()) {
      toast.error("请填写本次用印说明");
      return;
    }
    if (purpose.length > 60) {
      toast.error("本次用印说明限 60 字");
      return;
    }
    if (!documentTitle.trim()) {
      toast.error("请填写文件标题");
      return;
    }
    if (!hasExisting && !file) {
      toast.error("请上传待盖章稿");
      return;
    }
    if (!hasExisting && file && !isPdfFile(file)) {
      toast.error("需上传 pdf 格式文件");
      return;
    }

    const fd = new FormData();
    fd.set("sealType", selectedSealTypes[0]);
    if (unified) {
      for (const st of selectedSealTypes) fd.append("sealTypes", st);
      fd.set("sealDocTypeId", sealDocTypeId);
    } else {
      fd.set("purposeConfigId", purposeConfigId);
      fd.set("alsoLegalRep", String(canLegacyAlsoLegalRep && alsoLegalRep));
    }
    if (matterId) fd.set("matterId", matterId);
    fd.set("purpose", purpose.trim());
    fd.set("documentTitle", documentTitle.trim());
    fd.set("pageCount", String(pageCount));
    fd.set("requireCrossPageSeal", String(crossPage));
    fd.set("copies", String(copies));
    fd.set("urgency", urgency);
    fd.set("requestNote", requestNote.trim());
    if(preset?.companion)fd.set("companionId",preset.companion.id);
    if(selectedPdf)fd.set("existingDraftDocId",selectedPdf);
    else if (hasExisting && preset?.draftDocId) {
      fd.set("existingDraftDocId", preset.draftDocId);
    } else if (file) {
      fd.set("draftDoc", file);
    }

    startTransition(async () => {
      try {
        const res = await createSealRequest(fd);
        toast.success(`已提交 ${res.code}`);
        onOpenChange(false);
        if (onSubmitted) onSubmitted(res.id); else router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? actionErrorMessage(e) : "提交失败");
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={value=>{ if (!pending) onOpenChange(value); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>新建用章申请</DialogTitle>
          <DialogDescription>填写用印事项并核对待盖章文件，提交后可在审批工作台跟进。</DialogDescription>
        </DialogHeader>
        <FormDialogBody>

        <div className="space-y-6">
        <FormSection title="用章信息" description="选择印章、关联案件与事项，并说明本次用印">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* 联动提示 */}
          {preset?.companion&&<label className="block text-sm">关联手续 · {preset.companion.label}
            <select className="mt-2 w-full rounded-md border bg-background p-2" value={selectedPdf} onChange={e=>{setSelectedPdf(e.target.value);setDocumentTitle(null);setFile(null)}}>
              <option value="">另行上传 PDF</option>{preset.companion.files.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
            </select></label>}
          {preset?.draftDocId && (
            <div
              className="ll-surface flex items-start gap-2 rounded p-2.5 text-[12px] md:col-span-2"

            >
              <Link2 className="mt-0.5 h-3.5 w-3.5 text-primary" />
              <div>
                <p className="text-foreground">已关联卷宗文档作为待盖章稿</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {preset?.documentTitle}
                </p>
              </div>
            </div>
          )}

          <div className="md:col-span-2">
            <Label className="text-xs">
              {unified
                ? "章种类 *（支持多选，例如同时选公章与主任章，同审同盖一次回填）"
                : "章种类 *（当前用章审批处于旧权限组回退模式，单次限选一种印章）"}
            </Label>
            <div className="mt-2 flex flex-wrap gap-2">
              {enabledConfigs.map((c) => {
                const t = c.type as SealType;
                const active = selectedSealTypes.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleSealType(t)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-background text-muted-foreground hover:bg-muted/40"
                    }`}
                  >
                    {SEAL_TYPE_LABELS[t] ?? SEAL_TYPE_CN[c.type] ?? c.type}
                  </button>
                );
              })}
            </div>
            {canLegacyAlsoLegalRep && (
              <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={alsoLegalRep}
                  onCheckedChange={(v) => {
                    const checked = v === true;
                    setAlsoLegalRep(checked);
                    if (checked && purposeConfigId) {
                      const found = purposes.find((p) => p.id === purposeConfigId);
                      if (found && !found.allowedSealTypes.includes("LEGAL_REP_SEAL")) {
                        setPurposeConfigId("");
                      }
                    }
                  }}
                />
                同时加盖主任章（旧模式将自动拆分为两张关联申请）
              </label>
            )}
          </div>

          <div>
            <Label className="text-xs">关联案件 (可选)</Label>
            <div className="mt-1">
              {preset?.matterId ? (
                // 从案件详情页发起时，case 已锁定，不展示可切换的下拉
                <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 text-[12px]">
                  <span className="text-[11px] text-muted-foreground">已关联</span>
                  <span className="truncate">
                    {matters.find((m) => m.id === preset.matterId)?.title ?? "当前案件"}
                  </span>
                </div>
              ) : (
                <MatterCombobox
                  matters={matters}
                  value={matterId}
                  onChange={setMatterId}
                  placeholder="不关联案件"
                />
              )}
            </div>
          </div>

          <div>
            {unified ? (
              <>
                <Label className="text-xs">文书类型 *</Label>
                <div className="mt-1">
                  <Select value={sealDocTypeId || undefined} onValueChange={setSealDocTypeId}>
                    <SelectTrigger aria-label="文书类型 *">
                      <SelectValue placeholder="请选择文书类型" />
                    </SelectTrigger>
                    <SelectContent>
                      {docTypes.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {!docTypes.length && <p className="mt-1 text-xs text-muted-foreground">管理员尚未配置用章文书类型，请联系管理员在管理后台配置。</p>}
              </>
            ) : (
              <>
                <Label className="text-xs">用章事项 *</Label>
                <div className="mt-1">
                  <Select value={purposeConfigId || undefined} onValueChange={setPurposeConfigId}>
                    <SelectTrigger aria-label="用章事项 *">
                      <SelectValue placeholder="请选择用章事项" />
                    </SelectTrigger>
                    <SelectContent>
                      {legacyFilteredPurposes.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {!legacyFilteredPurposes.length && <p className="mt-1 text-xs text-muted-foreground">当前所选印章暂无可用的用章事项，请联系管理员在管理后台配置。</p>}
              </>
            )}
          </div>

          <div className="md:col-span-2">
            <Label className="text-xs" htmlFor="seal-purpose">本次用印说明 *</Label>
            <Input
              id="seal-purpose"
              className="mt-1"
              maxLength={60}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="一句话说明这次为什么盖章，如：向华东置业发送催告履行律师函"
            />
          </div>

        </div></FormSection>
        <FormSection title="文件信息" description="核对文件名称、数量与盖章要求">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <Label className="text-xs" htmlFor="seal-file-title">文件标题 *</Label>
            <Input
              id="seal-file-title"
              maxLength={200}
              placeholder="选择 PDF 后自动带入文件名，也可手填"
              value={documentTitle}
              onChange={(e) => setDocumentTitle(e.target.value)}
              className="mt-1"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">页数</Label>
              <Input
                type="number"
                min={1}
                value={pageCount}
                onChange={(e) => setPageCount(Math.max(1, parseInt(e.target.value) || 1))}
                className="mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">份数</Label>
              <Input
                type="number"
                min={1}
                value={copies}
                onChange={(e) => setCopies(Math.max(1, parseInt(e.target.value) || 1))}
                className="mt-1"
              />
            </div>
          </div>

          <div className="flex items-center justify-between md:col-span-2">
            <label className="flex items-center gap-2 text-[12px]">
              <Checkbox
                checked={crossPage}
                onCheckedChange={(v) => setCrossPage(v === true)}
              />
              需要骑缝章
            </label>
            <RadioChips
              size="sm"
              items={[
                { value: "NORMAL", label: "普通" },
                { value: "URGENT", label: "紧急", accent: "#B42318" }
              ]}
              value={urgency}
              onChange={(v) => setUrgency(v as "NORMAL" | "URGENT")}
            />
          </div>

        </div></FormSection>
        <FormSection title="材料与说明">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <Label className="text-xs">备注</Label>
            <Textarea
              value={requestNote}
              onChange={(e) => setRequestNote(e.target.value)}
              rows={2}
              className="mt-1 text-[12px]"
            />
          </div>

          {!hasExisting && (
            <div className="md:col-span-2">
              <Label className="text-xs">待盖章稿 *</Label>
              <div className="mt-1">
                <label className="flex cursor-pointer items-center gap-2 rounded border border-dashed border-border px-3 py-3 text-[12px] text-muted-foreground hover:bg-muted/30">
                  <Paperclip className="h-3.5 w-3.5" />
                  {file ? (
                    <span className="flex items-center gap-1 text-foreground">
                      <FileText className="h-3 w-3" />
                      {file.name}
                    </span>
                  ) : (
                    "选择 PDF 文件"
                  )}
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      const picked = e.target.files?.[0] ?? null;
                      if (picked && !isPdfFile(picked)) {
                        toast.error("需上传 pdf 格式文件");
                        e.target.value = "";
                        setFile(null);
                        return;
                      }
                      if (!manualTitle?.trim()) setDocumentTitle(null);
                      setFile(picked);
                    }}
                  />
                </label>
              </div>
            </div>
          )}
        </div></FormSection>

        {unified && (
          <ApprovalChainPreviewCard
            action="SEAL_APPROVE"
            sealTypes={selectedSealTypes}
            sealDocTypeId={sealDocTypeId || null}
            matterId={matterId || null}
            enabled={open && selectedSealTypes.length > 0}
            onValidityChange={setChainValid}
          />
        )}
        </div>
        </FormDialogBody>
        <DialogFooter className="mt-6">
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={submit} disabled={pending || (unified && !chainValid)}>
            {pending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
            提交申请
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
