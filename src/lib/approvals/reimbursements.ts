import { z } from "zod";
import { shDayKey } from "@/lib/ui/sh-time";
import { moneyInput } from "@/lib/finance/ledger";

export const expenseCategories = ["交通","住宿","邮寄","打印装订","查档","公证鉴定","办公","其他"] as const;
export const liveStatuses = ["PENDING","APPROVED","POSTED"];
export const refileStatuses = ["CANCELLED","REJECTED","RETURNED","TERMINATED","REVERSED"];
export function earliestPaymentDay(row: { spentAt: Date; decidedAt: Date | null }) {
  if (!row.decidedAt) return null;
  const spent = shDayKey(row.spentAt);
  const approved = shDayKey(row.decidedAt);
  return spent > approved ? spent : approved;
}

export const expenseDay = z.string().date("请填写有效日期").refine(v => v <= shDayKey(new Date()), "日期不能在未来");
export const reimbursementInput = z.object({
  matterId: z.string().max(80).transform(v => v || null),
  priorId: z.string().max(80).transform(v => v || null),
  category: z.enum(expenseCategories),
  amount: moneyInput,
  spent: expenseDay,
  note: z.string().trim().min(1,"请说明费用用途").max(500,"用途最多500字"),
  voucher: z.string().trim().max(100,"票号最多100字").transform(v => v.normalize("NFKC").toUpperCase().replace(/[\s-]/g,"") || null)
});
export const reimbursementDecision = z.object({
  taskId:z.string().cuid().optional(),
  id: z.string().cuid(),
  action: z.enum(["APPROVE","REJECT","CANCELLED","RETURN","TERMINATE","POST","REVERSE"]),
  note: z.string().trim().max(500,"意见最多500字").default(""),
  receipt: z.string().trim().max(100,"凭证号最多100字").default(""),
  paid: expenseDay.optional()
}).superRefine((v,ctx) => {
  if (v.action === "POST" && (!v.paid || !v.receipt))
    ctx.addIssue({code:"custom",message:"请填写实际付款日和付款凭证号"});
  if (v.action === "REVERSE" && !v.receipt)
    ctx.addIssue({code:"custom",message:"请填写冲销凭证号"});
  if (!["POST","APPROVE"].includes(v.action) && !v.note)
    ctx.addIssue({code:"custom",message:"请填写处理原因"});
});
export type Decision = z.input<typeof reimbursementDecision>;
