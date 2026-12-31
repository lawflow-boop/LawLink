"use client";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Upload, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { submitReimbursement } from "@/server/reimbursements/actions";
import { actionErrorMessage } from "@/lib/action-error";
import { ApprovalChainPreviewCard } from "@/components/approvals/approval-chain-preview";

export type ExpenseRouteHint = {
  route: "TEAM_LEADER" | "DESIGNATED";
  reason: "PUBLIC_EXPENSE" | "NO_TEAM" | "TEAM_LEADER_SELF" | "TEAM_MEMBER";
  approverNames: string[];
  blockMessage: string | null;
};

type MatterOption = { id: string; internalCode: string; title: string };

function formatRouteHint(hint: ExpenseRouteHint): string {
  const names = hint.approverNames.join("、");
  if (hint.reason === "TEAM_MEMBER") return `本次报销将送审至所属团队负责人：${names}`;
  if (hint.reason === "NO_TEAM") return `你当前未归属团队，本次报销将送审至所级指定审批人：${names}`;
  if (hint.reason === "TEAM_LEADER_SELF") return `你为团队负责人，本人报销将送审至所级指定审批人：${names}`;
  return `所级公共费用将送审至所级指定审批人：${names}`;
}

export function ExpenseDetailFields({
  categories,
  priorId,
  defaultCategory,
  defaultAmount,
  defaultSpent,
  defaultVoucher,
  defaultNote,
  maxDate
}: {
  categories: readonly string[];
  priorId: string;
  defaultCategory: string;
  defaultAmount?: string;
  defaultSpent?: string;
  defaultVoucher?: string;
  defaultNote?: string;
  maxDate: string;
}) {
  const [category, setCategory] = useState(defaultCategory);
  const [primaryName, setPrimaryName] = useState("");
  const [extraNames, setExtraNames] = useState<string[]>([]);

  return (
    <>
      <input type="hidden" name="priorId" value={priorId} />
      <div className="space-y-2">
        <Label htmlFor="expense-category">费用类别</Label>
        <input type="hidden" name="category" value={category} />
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger id="expense-category" aria-label="费用类别" className="bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {categories.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="expense-amount">金额（元）</Label>
        <Input id="expense-amount" required name="amount" inputMode="decimal" placeholder="0.00" defaultValue={defaultAmount} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="expense-spent">发生日期</Label>
        <Input id="expense-spent" required type="date" name="spent" max={maxDate} defaultValue={defaultSpent} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="expense-voucher">票号</Label>
        <Input id="expense-voucher" name="voucher" maxLength={100} placeholder="无票号时按主票文件查重" defaultValue={defaultVoucher} />
      </div>
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="expense-note">费用用途</Label>
        <Input id="expense-note" required name="note" maxLength={500} defaultValue={defaultNote} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="expense-primary">主票（必传）</Label>
        <label
          htmlFor="expense-primary"
          className="flex min-h-[38px] cursor-pointer items-center gap-2 rounded-[8px] border border-dashed border-[var(--bd-strong)] bg-card px-3 py-2 text-[13px] transition-colors hover:border-primary/50 hover:bg-muted/30"
        >
          {primaryName ? (
            <>
              <FileText className="h-4 w-4 shrink-0 text-primary" />
              <span className="truncate text-foreground">{primaryName}</span>
            </>
          ) : (
            <>
              <Upload className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">选择主票文件（PDF / JPG / PNG）</span>
            </>
          )}
          <input
            id="expense-primary"
            type="file"
            name="primary"
            accept=".pdf,.jpg,.jpeg,.png"
            className="sr-only"
            onChange={(e) => setPrimaryName(e.target.files?.[0]?.name ?? "")}
          />
        </label>
      </div>
      <div className="space-y-2">
        <Label htmlFor="expense-extras">行程单等附件</Label>
        <label
          htmlFor="expense-extras"
          className="flex min-h-[38px] cursor-pointer items-center gap-2 rounded-[8px] border border-dashed border-border bg-card px-3 py-2 text-[13px] transition-colors hover:border-primary/50 hover:bg-muted/30"
        >
          {extraNames.length > 0 ? (
            <>
              <FileText className="h-4 w-4 shrink-0 text-primary" />
              <span className="truncate text-foreground">
                已选 {extraNames.length} 份：{extraNames.join("、")}
              </span>
            </>
          ) : (
            <>
              <Upload className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">选择补充附件（可多选，选填）</span>
            </>
          )}
          <input
            id="expense-extras"
            type="file"
            name="extras"
            multiple
            accept=".pdf,.jpg,.jpeg,.png"
            className="sr-only"
            onChange={(e) => setExtraNames(Array.from(e.target.files ?? []).map((f) => f.name))}
          />
        </label>
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-2">
        支持 PDF、JPG 和 PNG。每份不超过 10 MB，合计最多 6 份、20 MB。提交后修改请先撤回。
      </p>
    </>
  );
}

export function ExpenseForm({
  matters,
  initialSelection,
  routeHints,
  unified = false,
  children
}: {
  matters: MatterOption[];
  initialSelection: string;
  routeHints: Record<string, ExpenseRouteHint>;
  unified?: boolean;
  children: ReactNode;
}) {
  const [selected, setSelected] = useState(initialSelection);
  const [chainValid, setChainValid] = useState(true);
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();

  const activeHint = !unified ? (selected ? routeHints[selected] : routeHints.public) : undefined;
  const blocked = unified ? (selected !== "" && !chainValid) : Boolean(activeHint?.blockMessage);
  const previewEnabled = unified && selected !== "";
  const previewMatterId = selected === "public" || !selected ? null : selected;

  return <form className="oa-expense-grid text-sm" onSubmit={event=>{
    event.preventDefault();
    if (blocked) return;
    if (!selected) {
      setError("请选择费用归属");
      return;
    }
    const data = new FormData(event.currentTarget);
    if (event.currentTarget.elements.namedItem("primary")) {
      const primary = data.get("primary");
      if (!(primary instanceof File && primary.size > 0)) {
        setError("请上传主票文件");
        return;
      }
    }
    // 空文件控件经 React 序列化后会变成有名称的 Blob，须在发送前去掉占位项。
    const extra = data.get("extras");
    if (extra instanceof File && !extra.name && !extra.size) data.delete("extras");
    setError("");
    start(async()=>{
      try {
        const id = await submitReimbursement(data);
        router.replace("/approvals/reimbursements/"+id);
      } catch(err) { setError(actionErrorMessage(err)); }
    });
  }}>
    <section className="card grid min-w-0 gap-4 p-5 sm:grid-cols-2">
      <h2 className="text-base font-semibold sm:col-span-2">费用与票据</h2>
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="expense-matter">费用归属</Label>
        <input type="hidden" name="matterId" value={selected} />
        <Select
          value={selected || undefined}
          onValueChange={(v) => {
            setSelected(v);
            setError("");
          }}
        >
          <SelectTrigger id="expense-matter" aria-label="费用归属" className="bg-card">
            <SelectValue placeholder="请选择案件或所级公共费用" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="public">所级公共费用</SelectItem>
            {matters.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.internalCode} · {m.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {children}
    </section>
    <aside className="oa-stack">
      <section className="card grid min-w-0 gap-4 p-5">
        <h2 className="text-base font-semibold">提交核对</h2>
        <p className="t-xs t-mute">核对费用归属、实际发生日期与主票。退回后重新提交须重新选择附件。</p>
        {activeHint && (
          activeHint.blockMessage ? (
            <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {activeHint.blockMessage}
            </div>
          ) : (
            <div role="status" className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-foreground">
              {selected ? formatRouteHint(activeHint) : `选择费用归属后将按规则送审；所级公共费用审批人：${activeHint.approverNames.join("、")}`}
            </div>
          )
        )}
        {unified && (
          <div className="min-w-0">
            <ApprovalChainPreviewCard
              action="REIMBURSE_APPROVE"
              matterId={previewMatterId}
              enabled={previewEnabled}
              onValidityChange={setChainValid}
            />
          </div>
        )}
        {error && <p className="text-destructive" role="alert">{error}</p>}
        <div className="text-right"><Button disabled={busy || blocked}>{busy?"正在提交…":"提交报销"}</Button></div>
      </section>
    </aside>
  </form>;
}
