"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CheckCircle2,
  Archive,
  Pause,
  Play,
  Loader2,
  MoreHorizontal,
  Lock,
  Download
} from "lucide-react";
import type { MatterStatus } from "@prisma/client";
import type { CaseFile } from "./matter-formalities";
import type { getClosureBoard } from "@/server/archive/closure-actions";
import { MatterClosurePanel } from "@/components/matters/closure-panel";
import { uploadDocument } from "@/server/documents/actions";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  closeMatter,
  reopenMatter,
  holdMatter
} from "@/server/matters/lifecycle";
import { ArchiveWizardDialog } from "./archive-wizard";
import { confirmDialog } from "@/components/patterns/confirm-dialog";
import { actionErrorMessage } from "@/lib/action-error";

export function LifecycleActions({
  matterId,
  status,
  canPrepare,
  canArchive,
  canUpload = false,
  documents = [],
  closureBoard,
  rejected = false,
  canChangeStatus = true,
  canExportBundle = false,
  canExportArchive = false,
  extraItems = []
}: {
  matterId: string;
  status: MatterStatus;
  canPrepare?: boolean;
  canArchive: boolean;
  canUpload?: boolean;
  documents?: CaseFile[];
  closureBoard?: Awaited<ReturnType<typeof getClosureBoard>>;
  rejected?: boolean;
  /** M-3c（D 批）：在办卷宗打包导出资格（与案件工作簿导出同口径，页面服务端判定） */
  canExportBundle?: boolean;
  canExportArchive?: boolean;
  /** 无主办/协办权限时只显示 extraItems（查看类入口） */
  canChangeStatus?: boolean;
  /** 设计稿 04 页头「···」菜单：页面级入口（编辑信息）。服务轴 UI 已移除（2026-09-20 用户确认） */
  extraItems?: { key: string; label: string; icon: React.ComponentType<{ className?: string }>; onSelect: () => void }[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<"close" | "hold" | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [continueArchive, setContinueArchive] = useState(false);
  const [fileKey, setFileKey] = useState(0);
  const [proof, setProof] = useState<File | null>(null);
  const [uploadedProof, setUploadedProof] = useState<{ id: string; name: string } | null>(null);
  const [proofId, setProofId] = useState("");
  const [category, setCategory] = useState("JUDGMENT");
  const [text, setText] = useState("");

  const isArchived = status === "ARCHIVED";

  const readyFiles: { id: string; name: string }[] = documents.filter(doc => doc.isLatest !== false);
  // 上传和结案是两个请求。结案失败时保留刚上传的文件，便于直接重试或改选。
  if (uploadedProof && !readyFiles.some(doc => doc.id === uploadedProof.id)) readyFiles.unshift(uploadedProof);
  const closeIssues = closureBoard?.closeIssues ?? [];
  const review = closureBoard && (
    <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
      <DialogContent className="mo-dossier max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{isArchived ? "归档记录" : "归档前核对"}</DialogTitle>
          <DialogDescription>{isArchived ? "查看归档批次及补充归档材料。" : "请核对服务完成日期和未结款项，再进入材料清单。"}</DialogDescription>
        </DialogHeader>
        <div className="dos-close-body">
          <MatterClosurePanel matterId={matterId} data={closureBoard} canExportArchive={canExportArchive}
            onSaved={!isArchived && canArchive ? () => { setReviewOpen(false); setArchiveOpen(true); } : undefined} />
        </div>
      </DialogContent>
    </Dialog>
  );

  function startArchive() {
    if (closureBoard && (!closureBoard.plan?.current || closureBoard.blockers.length ||
        (closureBoard.financeOpen && !closureBoard.plan.financeOwnerId))) setReviewOpen(true);
    else setArchiveOpen(true);
  }

  function open(d: "close" | "hold", archiveAfter = false) {
    setContinueArchive(archiveAfter);
    setProof(null);
    setProofId("");
    setUploadedProof(null);
    setCategory("JUDGMENT");
    setText("");
    setDialog(d);
  }

  function handleSubmit() {
    if (dialog === "close" && !text.trim()) {
      toast.warning("请填写结案小结");
      return;
    }
    startTransition(async () => {
      let uploaded = false;
      try {
        if (dialog === "close") {
          if (closeIssues.length) return;
          let proofDocumentId = proofId;
          if (proof) {
            const form = new FormData();
            form.set("file", proof);
            form.set("name", proof.name);
            form.set("category", category);
            form.set("matterId", matterId);
            const result = await uploadDocument(form);
            proofDocumentId = result.id;
            uploaded = true;
            setUploadedProof({ id: result.id, name: proof.name });
            setProofId(result.id);
            setProof(null);
          }
          if (!proofDocumentId) {
            toast.warning("请上传结案证明或选择本案已有文件");
            return;
          }
          await closeMatter({ id: matterId, summary: text, proofDocumentId });
          if (continueArchive) startArchive();
          toast.success("案件已结案");
        } else if (dialog === "hold") {
          await holdMatter({ id: matterId, reason: text });
          toast.success("案件已暂停");
        }
        setDialog(null);
        router.refresh();
      } catch (err) {
        if (uploaded) router.refresh();
        toast.error(uploaded ? "证明已上传，结案未确认，请核对后重试" : "操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  async function handleReopen() {
    if (!(await confirmDialog({ title: "重新开放案件？", description: "案件状态将改为「办理中」。", confirmText: "重新开放" }))) return;
    startTransition(async () => {
      try {
        await reopenMatter(matterId);
        toast.success("案件已重新开放");
        router.refresh();
      } catch (err) {
        toast.error("操作失败", { description: actionErrorMessage(err) });
      }
    });
  }

  const extras = extraItems.map((it) => (
    <DropdownMenuItem key={it.key} onSelect={it.onSelect}>
      <it.icon className="mr-2 h-4 w-4 text-[var(--t-muted)]" />
      {it.label}
    </DropdownMenuItem>
  ));

  // M-3c（D 批）：在办卷宗打包导出收纳进「···」菜单，归档案件走下方归档包
  const bundleMenuItem = !isArchived && canExportBundle ? (
    <DropdownMenuItem asChild>
      <a href={`/api/matters/${matterId}/export-bundle`} title="导出在办卷宗 ZIP（manifest + 材料 + 记录与财务摘要）">
        <Download className="mr-2 h-4 w-4 text-[var(--t-muted)]" />
        导出卷宗
      </a>
    </DropdownMenuItem>
  ) : null;
  if (isArchived) {
    return (
      <>
        <span className="badge b-bronze" style={{ height: 29, padding: "0 10px" }}>
          <Lock className="h-3.5 w-3.5" />
          已归档（只读）
        </span>
        {canExportArchive && <a href={`/api/archive/${matterId}/export`} className="btn btn-secondary btn-sm" title="导出归档 ZIP（含材料 + 结构化数据 + 卷宗封皮目录）">
          <Download />
          导出 ZIP（原卷）
        </a>}
        {closureBoard && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReviewOpen(true)}>
          <Archive />归档记录
        </button>}
        {review}
        {extras.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="btn btn-secondary btn-sm btn-icon" aria-label="更多操作">
                <MoreHorizontal />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">{extras}</DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </>
    );
  }

  return (
    <>
      {canArchive && canChangeStatus && (
        <button type="button" className="btn btn-secondary btn-sm" disabled={isPending}
          onClick={() => status === "CLOSED" ? startArchive() : open("close", true)}>
          <Archive />{rejected ? "重新申请归档" : "归档"}
        </button>
      )}
      {extras.length > 0 || Boolean(bundleMenuItem) || canChangeStatus || canPrepare ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={isPending} className="btn btn-secondary btn-sm btn-icon" aria-label="更多操作">
              {isPending ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {extras}
            {bundleMenuItem}
            {canPrepare && <DropdownMenuItem onSelect={()=>setArchiveOpen(true)}><Archive className="mr-2 size-4"/>整理归档材料</DropdownMenuItem>}
            {(extras.length > 0 || Boolean(bundleMenuItem) || canPrepare) && canChangeStatus ? <DropdownMenuSeparator /> : null}
            {canChangeStatus ? (<>
            {(status === "ON_HOLD" || status === "CLOSED") && (
              <DropdownMenuItem onSelect={handleReopen}>
                <Play className="mr-2 h-4 w-4" />
                重新开放
              </DropdownMenuItem>
            )}
            {status === "IN_PROGRESS" && (
              <DropdownMenuItem onSelect={() => open("hold")}>
                <Pause className="mr-2 h-4 w-4" />
                暂停办理
              </DropdownMenuItem>
            )}
            {status !== "CLOSED" && (
              <DropdownMenuItem onSelect={() => open("close")}>
                <CheckCircle2 className="mr-2 h-4 w-4 text-[var(--green)]" />
                结案
              </DropdownMenuItem>
            )}
            </>) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && !isPending && setDialog(null)}>
        <DialogContent className="max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{dialog === "close" ? (continueArchive ? "归档前请先结案" : "结案") : "暂停案件"}</DialogTitle>
            <DialogDescription>
              {dialog === "close" &&
                (continueArchive ? "确认结案后继续核对归档材料，不会自动提交审批。" : "结案小结与证明文件将关联到本次结案记录。")}
              {dialog === "hold" && "暂停后案件不再显示在'办理中'筛选。"}
            </DialogDescription>
          </DialogHeader>

          {dialog === "close" && (
            <div className="space-y-2 text-sm">
              {closeIssues.length > 0 && (
                <div className="rounded-md bg-[var(--amber-bg)] p-3 text-xs leading-5 text-[var(--amber)]">
                  <strong>结案前还需处理</strong>
                  <ul>{closeIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>
                </div>
              )}
              <Label htmlFor="close-proof">结案证明 <span className="text-destructive">*</span></Label>
              <p className="text-xs text-muted-foreground">上传判决书、调解书、解除委托协议等，或选用本案已上传的证明。</p>
              {readyFiles.length > 0 && <select id="close-proof" aria-label="选择已有结案证明" disabled={isPending || !!proof}
                className="h-9 w-full min-w-0 rounded-md border bg-card px-2" value={proofId}
                onChange={e => setProofId(e.target.value)}>
                <option value="">选择本案已有文件</option>
                {readyFiles.map(doc => <option key={doc.id} value={doc.id}>{doc.name}</option>)}
              </select>}
              {canUpload && !proofId && <div className="flex flex-wrap gap-2">
                <select aria-label="证明文件类型" value={category} disabled={isPending}
                  className="h-9 rounded-md border bg-card px-2" onChange={e => setCategory(e.target.value)}>
                  <option value="JUDGMENT">裁判文书</option>
                  <option value="CONTRACT">解除委托协议</option>
                  <option value="OTHER">其他证明</option>
                </select>
                <div className="min-w-0 flex-1 basis-48">
                  <Input key={fileKey} type="file" aria-label="上传结案证明" disabled={isPending}
                    onChange={e => setProof(e.target.files?.[0] ?? null)} />
                </div>
                {proof && <Button type="button" variant="ghost" disabled={isPending} onClick={() => { setProof(null); setFileKey(k => k + 1); }}>取消选择</Button>}
              </div>}
              {!canUpload && !readyFiles.length && <p className="text-xs text-destructive">暂无可选文件，请联系有权限的经办人上传结案证明。</p>}
            </div>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs">
              {dialog === "close" ? "结案小结" : "暂停原因"}
              {dialog === "close" && <span className="ml-1 text-destructive">*</span>}
            </Label>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                dialog === "close"
                  ? "如：经一审判决支持原告诉请，对方未上诉，判决已生效"
                  : "如：等待客户补充证据材料"
              }
              rows={5}
            />
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)} disabled={isPending}>
              取消
            </Button>
            <Button onClick={handleSubmit} disabled={isPending || (dialog === "close" && (closeIssues.length > 0 || (!proof && !proofId) || !text.trim()))}>
              {isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {dialog === "close" ? (continueArchive ? "确认结案并继续" : "确认结案") : "确认暂停"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {review}
      <ArchiveWizardDialog
        onReviewClosure={closureBoard ? () => setReviewOpen(true) : undefined}
        matterId={matterId}
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
      />
    </>
  );
}
