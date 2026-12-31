"use client";

/**
 * 「＋记录」：登记已发生的沟通与法院联系。任务、期限、开庭走各自的专用表单，本弹窗只提供入口。
 */
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarClock, Landmark, ListChecks, Loader2 } from "lucide-react";
import { createNote } from "@/server/notes/actions";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioChips } from "@/components/ui/radio-chips";
import { shDayKey, shTime } from "@/lib/ui/sh-time";
import { actionErrorMessage } from "@/lib/action-error";

const CHANNELS = [
  { value: "COURT", label: "法院联系" },
  { value: "PHONE", label: "电话" },
  { value: "WECHAT", label: "微信" },
  { value: "EMAIL", label: "邮件" },
  { value: "MEETING", label: "面谈/会见" },
  { value: "OTHER", label: "其他" }
] as const;

/** 记录时间默认「现在的上海墙钟」；datetime-local 值统一按 +08:00 解释，非上海浏览器不偏移 */
function nowSh() {
  const now = new Date();
  return `${shDayKey(now)}T${shTime(now)}`;
}
function parseSh(value: string): Date {
  return new Date(`${value}:00+08:00`);
}

export function ProgressDialog({
  open,
  onOpenChange,
  matterId,
  onAddTask,
  onAddDeadline,
  onAddHearing
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  matterId: string;
  onAddTask?: () => void;
  onAddDeadline?: () => void;
  onAddHearing?: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [channel, setChannel] = useState<string>("COURT");
  const [withWhom, setWithWhom] = useState("");
  const [occurredAt, setOccurredAt] = useState(nowSh());
  const [content, setContent] = useState("");

  useEffect(() => {
    if (!open) return;
    setChannel("COURT");
    setWithWhom("");
    setOccurredAt(nowSh());
    setContent("");
  }, [open]);

  function submit() {
    if (!content.trim()) {
      toast.warning("请填写记录内容");
      return;
    }
    startTransition(async () => {
      try {
        await createNote({
          matterId,
          channel: channel as "OTHER",
          withWhom,
          occurredAt: parseSh(occurredAt),
          content: content.trim(),
          tags: []
        });
        toast.success("记录已保存");
        onOpenChange(false);
        router.refresh();
      } catch (err) {
        toast.error("保存失败", { description: actionErrorMessage(err) });
      }
    });
  }

  const jump = (fn?: () => void) =>
    fn
      ? () => {
          onOpenChange(false);
          fn();
        }
      : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>添加跟进记录</DialogTitle>
          <DialogDescription>
            登记已发生的沟通、会见和法院联系。收到文书请用「登记送达」。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <Label>类型</Label>
            <RadioChips items={CHANNELS.map((c) => ({ value: c.value, label: c.label }))} value={channel} onChange={setChannel} size="sm" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>对象</Label>
              <Input value={withWhom} onChange={(e) => setWithWhom(e.target.value)} placeholder="如：长宁法院 · 书记员" maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label>发生时间</Label>
              <Input type="datetime-local" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>记录内容</Label>
            <Textarea
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={5000}
              placeholder="如：书记员来电，确认开庭改到第五法庭"
            />
          </div>

          {onAddTask || onAddDeadline || onAddHearing ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-[8px] bg-[var(--bg-sunken)] px-2.5 py-2">
              <span className="t-xs t-mute mr-1">改记事项：</span>
              {onAddTask ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={jump(onAddTask)}>
                  <ListChecks />
                  任务
                </button>
              ) : null}
              {onAddDeadline ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={jump(onAddDeadline)}>
                  <CalendarClock />
                  期限
                </button>
              ) : null}
              {onAddHearing ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={jump(onAddHearing)}>
                  <Landmark />
                  开庭
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <button type="button" className="btn btn-secondary" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            保存
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
