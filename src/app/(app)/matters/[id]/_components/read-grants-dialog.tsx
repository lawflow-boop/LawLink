"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Eye, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { changeReadGrant } from "@/server/matters/read-grants";
import { actionErrorMessage } from "@/lib/action-error";
import { formatDate } from "@/lib/utils";

export type ReadGrantItem = {
  id: string;
  userName: string;
  reason: string;
  expiresAt: string | null;
};

export function ReadGrantsDialogButton({
  matterId,
  grants,
  people
}: {
  matterId: string;
  grants: ReadGrantItem[];
  people: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [personId, setPersonId] = useState("");
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");

  function handleGrant(e: React.FormEvent) {
    e.preventDefault();
    if (!personId) {
      toast.warning("请选择获授权人");
      return;
    }
    if (!reason.trim()) {
      toast.warning("请填写授权理由");
      return;
    }
    startTransition(async () => {
      try {
        await changeReadGrant(matterId, {
          action: "grant",
          userId: personId,
          reason: reason.trim(),
          expiresAt: date ? new Date(`${date}T23:59:59.999+08:00`) : null
        });
        toast.success("已开通单案只读权限");
        setPersonId("");
        setDate("");
        setReason("");
        router.refresh();
      } catch (err) {
        toast.error("开通失败", { description: actionErrorMessage(err) });
      }
    });
  }

  function handleRevoke(grantId: string) {
    startTransition(async () => {
      try {
        await changeReadGrant(matterId, { action: "revoke", grantId });
        toast.success("已撤销单案只读权限");
        router.refresh();
      } catch (err) {
        toast.error("撤销失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => setOpen(true)}
        title="按人授予单案详情只读查看权限"
      >
        <Eye className="h-3.5 w-3.5" />
        只读授权{grants.length > 0 ? ` (${grants.length})` : ""}
      </button>

      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>单案详情只读授权</DialogTitle>
            <DialogDescription>
              获授权人仅可查看本案详情（不含编辑、下载、导出、财务及用印权限）。到期日按上海时间计算，留空长期有效；授权与撤销均记入审计。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            {grants.length > 0 ? (
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">当前有效授权（{grants.length}）</div>
                <ul className="divide-y rounded-lg border bg-card">
                  {grants.map((g) => (
                    <li key={g.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-foreground">{g.userName}</span>
                          <span className="badge b-slate">{g.expiresAt ? `${formatDate(new Date(g.expiresAt))} 到期` : "长期有效"}</span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground" title={g.reason}>
                          理由：{g.reason}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => handleRevoke(g.id)}
                        aria-label={`撤销 ${g.userName} 的只读权限`}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-[var(--red)]" />
                        撤销
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
                当前暂无单案只读授权记录。
              </div>
            )}

            <form onSubmit={handleGrant} className="space-y-3 rounded-lg border bg-card p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <UserPlus className="h-3.5 w-3.5 text-primary" />
                新增只读授权
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs">获授权人 *</Label>
                  <Select value={personId} onValueChange={setPersonId}>
                    <SelectTrigger aria-label="获授权人">
                      <SelectValue placeholder="选择所内人员" />
                    </SelectTrigger>
                    <SelectContent>
                      {people.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs" htmlFor="read-grant-expires">到期日（可选）</Label>
                  <Input
                    id="read-grant-expires"
                    type="date"
                    aria-label="到期日"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label className="text-xs" htmlFor="read-grant-reason">授权理由 *</Label>
                  <Input
                    id="read-grant-reason"
                    placeholder="如：跨团队关联案件协同核查"
                    maxLength={500}
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={pending || !people.length}>
                  开通只读
                </Button>
              </div>
            </form>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
