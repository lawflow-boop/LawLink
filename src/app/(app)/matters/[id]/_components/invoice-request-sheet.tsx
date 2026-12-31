"use client";

import { FormDialogContent as DialogContent } from "@/components/patterns/form-dialog";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Paperclip, FileText, X, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { RadioChips } from "@/components/ui/radio-chips";
import {
  createInvoiceRequest,
} from "@/server/finance/actions";
import { useInvoiceContext } from "@/components/approvals/invoice-context";
import { cn } from "@/lib/utils";
import { actionErrorMessage } from "@/lib/action-error";

type InvoiceType = "PLAIN" | "SPECIAL";
type InvoiceItem = "LAWYER_FEE" | "CONSULTING_FEE" | "AGENCY_FEE" | "OTHER";

const INVOICE_ITEM_OPTIONS: { value: InvoiceItem; label: string }[] = [
  { value: "LAWYER_FEE", label: "律师服务费" },
  { value: "CONSULTING_FEE", label: "法律咨询费" },
  { value: "AGENCY_FEE", label: "代理费" },
  { value: "OTHER", label: "其他法律服务" }
];

export function InvoiceRequestSheet({
  open,
  onOpenChange,
  matterId
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  matterId: string;
}) {
  const [isPending, startTransition] = useTransition();
  // 表单状态
  const [amount, setAmount] = useState<string>("");
  // v0.42 项5：开票类型无默认值，必须主动选择一次
  const [invoiceType, setInvoiceType] = useState<InvoiceType | null>(null);
  const [invoiceItem, setInvoiceItem] = useState<InvoiceItem>("LAWYER_FEE");
  const [requestNote, setRequestNote] = useState("");
  const router = useRouter();
  const {
    ctx, ctxLoading, buyerClientId, clientOptions, pickClient, buyerName, setBuyerName,
    buyerTaxNo, setBuyerTaxNo, buyerAddress, setBuyerAddress, buyerPhone, setBuyerPhone,
    buyerBank, setBuyerBank, buyerBankAccount, setBuyerBankAccount,
    evidenceFiles, setEvidenceFiles, collectEvidence, evidencePicker, hasEvidence
  } = useInvoiceContext(open, matterId);
  const fileRef = useRef<HTMLInputElement>(null);

  // 拉取案件上下文 + 重置表单
  useEffect(() => {
    if (!open) return;
    setAmount("");
    setInvoiceType(null);
    setInvoiceItem("LAWYER_FEE");
    setRequestNote("");
  }, [open, matterId]);

  function handleFiles(list: FileList | null) {
    if (!list) return;
    const arr = Array.from(list).filter((f) => f.size <= 20 * 1024 * 1024);
    if (arr.length < list.length) toast.warning("跳过了超过 20MB 的文件");
    setEvidenceFiles((prev) => [...prev, ...arr]);
    if (fileRef.current) fileRef.current.value = "";
  }

  function submit() {
    const amt = Number(amount);
    if (!amt || amt <= 0) {
      toast.warning("请填写金额");
      return;
    }
    if (!invoiceType) {
      toast.warning("请选择开票类型");
      return;
    }
    if (!buyerName.trim()) {
      toast.warning("请选择开票抬头");
      return;
    }
    if (invoiceType === "SPECIAL") {
      if (!buyerTaxNo.trim()) {
        toast.warning("增值税专用发票必须填写纳税人识别号");
        return;
      }
      if (!buyerAddress.trim()) {
        toast.warning("增值税专用发票必须填写购方地址");
        return;
      }
      if (!buyerPhone.trim()) {
        toast.warning("增值税专用发票必须填写购方电话");
        return;
      }
      if (!buyerBank.trim()) {
        toast.warning("增值税专用发票必须填写开户银行");
        return;
      }
      if (!buyerBankAccount.trim()) {
        toast.warning("增值税专用发票必须填写银行账号");
        return;
      }
    }
    if (!hasEvidence) {
      toast.warning("请选择或上传开票依据（委托合同等）");
      return;
    }

    startTransition(async () => {
      try {
        const docIds = await collectEvidence();
        const isSpecial = invoiceType === "SPECIAL";
        await createInvoiceRequest({
          matterId,
          amount: amt,
          invoiceType,
          invoiceItem,
          buyerName,
          buyerTaxNo: isSpecial ? buyerTaxNo : null,
          buyerAddress: isSpecial ? buyerAddress : null,
          buyerPhone: isSpecial ? buyerPhone : null,
          buyerBank: isSpecial ? buyerBank : null,
          buyerBankAccount: isSpecial ? buyerBankAccount : null,
          evidenceDocIds: docIds,
          requestNote
        });

        toast.success("开票申请已提交");
        onOpenChange(false);
        router.refresh();
      } catch (err) {
        toast.error("提交失败", {
          description: actionErrorMessage(err)
        });
      }
    });
  }



  return (
    <Dialog open={open} onOpenChange={(v) => { if (!isPending) onOpenChange(v); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader className="border-b border-border px-5 py-3">
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-primary" />
            申请开具发票
          </DialogTitle>
          <DialogDescription className="text-xs">
            {ctxLoading
              ? "加载案件信息..."
              : ctx
                ? `案件：${ctx.matterTitle}${ctx.intake ? "（已关联收案审批）" : ""}`
                : "无法加载案件信息"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* v0.42 项5：金额 + 开票类型 同一行 */}
          <div className="grid grid-cols-2 gap-3">
            <Field label="开票金额（元）" required>
              <Input
                type="number"
                step="0.01"
                inputMode="decimal"
                className="font-mono"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="开票类型" required>
              <Select
                value={invoiceType ?? undefined}
                onValueChange={(v) => setInvoiceType(v as InvoiceType)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="请选择" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PLAIN">普通发票</SelectItem>
                  <SelectItem value="SPECIAL">增值税专用发票</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          {/* 开票名目 */}
          <Field label="开票名目" required>
            <RadioChips
              items={INVOICE_ITEM_OPTIONS}
              value={invoiceItem}
              onChange={(v) => setInvoiceItem(v as InvoiceItem)}
            />
          </Field>

          {/* v0.42 项3：客户抬头下拉（本案客户） */}
          <Field
            label="开票抬头（客户）"
            required
            hint={
              clientOptions.length === 0
                ? "本案暂无关联客户，请先在案件当事人中登记客户"
                : "选项为本案关联的客户"
            }
          >
            {clientOptions.length > 0 ? (
              <Select value={buyerClientId} onValueChange={pickClient}>
                <SelectTrigger>
                  <SelectValue placeholder="请选择开票抬头" />
                </SelectTrigger>
                <SelectContent>
                  {clientOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                      {c.isPrimary ? "（主要客户）" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                placeholder="如：上海某某科技有限公司 / 张三"
                disabled={ctxLoading} value={buyerName}
                onChange={(e) => setBuyerName(e.target.value)}
              />
            )}
          </Field>

          {/* 专票购方六要素（v0.42 项4，税法合规） */}
          {invoiceType === "SPECIAL" && (
            <div className="space-y-3 rounded-md border border-primary/30 bg-primary/5 p-3">
              <Field label="纳税人识别号（统一社会信用代码）" required>
                <Input
                  className="font-mono"
                  placeholder="91310000XXXXXXXXXX"
                  value={buyerTaxNo}
                  onChange={(e) => setBuyerTaxNo(e.target.value)}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="开户银行" required>
                  <Input
                    placeholder="如：中国银行上海分行"
                    value={buyerBank}
                    onChange={(e) => setBuyerBank(e.target.value)}
                  />
                </Field>
                <Field label="银行账号" required>
                  <Input
                    className="font-mono"
                    placeholder="62XXXXXXXXXXXXXXXX"
                    value={buyerBankAccount}
                    onChange={(e) => setBuyerBankAccount(e.target.value)}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="购方地址" required>
                  <Input
                    placeholder="营业执照登记地址"
                    value={buyerAddress}
                    onChange={(e) => setBuyerAddress(e.target.value)}
                  />
                </Field>
                <Field label="购方电话" required>
                  <Input
                    className="font-mono"
                    placeholder="021-XXXXXXXX"
                    value={buyerPhone}
                    onChange={(e) => setBuyerPhone(e.target.value)}
                  />
                </Field>
              </div>
            </div>
          )}

          {/* 开票依据 */}
          <Field
            label="开票依据"
            required
            hint="可选用本案材料或补传文件，单文件 ≤ 20MB"
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileRef.current?.click()}
                className="h-7 gap-1.5 px-2 text-[11px]"
              >
                <Paperclip className="h-3.5 w-3.5" />
                添加文件
              </Button>
            }
          >
            <div className="space-y-2">
              <input
                ref={fileRef}
                type="file"
                multiple
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />
              {evidencePicker}
              {evidenceFiles.length === 0 ? hasEvidence ? null : (
                <p className="rounded-md border border-dashed border-border bg-background py-3 text-center text-xs text-muted-foreground">
                  尚未选择或上传开票依据
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {evidenceFiles.map((f, i) => (
                    <li
                      key={i}
                      className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
                    >
                      <FileText className="h-3.5 w-3.5 text-primary" />
                      <span className="flex-1 truncate">{f.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground tabular">
                        {(f.size / 1024).toFixed(0)} KB
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setEvidenceFiles((c) => c.filter((_, j) => j !== i))
                        }
                        className="text-muted-foreground hover:text-destructive"
                        aria-label="移除"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Field>

          {/* 申请备注 */}
          <Field label="申请备注（可选）">
            <Textarea
              rows={2}
              placeholder="如：请尽快开具，客户催要"
              value={requestNote}
              onChange={(e) => setRequestNote(e.target.value)}
            />
          </Field>
        </div>

        <DialogFooter className="border-t border-border px-5 py-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            取消
          </Button>
          <Button onClick={submit} disabled={isPending || ctxLoading} className="gap-1.5">
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            提交申请
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  required,
  hint,
  action,
  children
}: {
  label: string;
  required?: boolean;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className={cn("flex items-center gap-1 text-xs")}>
          {label}
          {required && <span className="text-destructive">*</span>}
        </Label>
        {action}
      </div>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
