"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  FormDialogBody,
  FormDialogContent
} from "@/components/patterns/form-dialog";
import { ChoiceField } from "@/components/patterns/choice-field";
import { ensureProcedureStage } from "@/server/procedures/actions";
import { setProcedureStageProgress } from "@/server/procedures/stage-progress";
import { shDayKey } from "@/lib/ui/sh-time";

type StageStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED";

type StageValue = {
  id: string | null;
  name: string;
  status: "done" | "active" | "risk" | "todo" | "not_applicable";
  startedAt: Date | null;
  completedAt: Date | null;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  procedureId: string;
  stage: StageValue;
};

const STATUS_OPTIONS: { value: StageStatus; label: string }[] = [
  { value: "PENDING", label: "未开始" },
  { value: "IN_PROGRESS", label: "进行中" },
  { value: "COMPLETED", label: "已完成" },
];

function initialStatus(stage: StageValue): StageStatus {
  if (stage.completedAt || stage.status === "done") return "COMPLETED";
  if (
    stage.startedAt ||
    stage.status === "active" ||
    stage.status === "risk"
  ) {
    return "IN_PROGRESS";
  }
  return "PENDING";
}

function dateValue(value: Date | null): string {
  return value ? shDayKey(value) : "";
}

function today(): string {
  return shDayKey(new Date());
}

export function ProcedureStageProgressDialog({
  open,
  onOpenChange,
  procedureId,
  stage,
}: Props) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<StageStatus>(() => initialStatus(stage));
  const [startedAt, setStartedAt] = useState(() => dateValue(stage.startedAt));
  const [completedAt, setCompletedAt] = useState(() =>
    dateValue(stage.completedAt),
  );
  const [note, setNote] = useState("");

  function changeStatus(next: StageStatus) {
    setStatus(next);
    if (next === "IN_PROGRESS" && !startedAt) setStartedAt(today());
    if (next === "COMPLETED") {
      if (!startedAt) setStartedAt(today());
      if (!completedAt) setCompletedAt(today());
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      let stageId = stage.id;
      if (!stageId) {
        const ensured = await ensureProcedureStage({
          procedureId,
          name: stage.name,
          insertPosition: "END",
        });
        stageId = ensured.id;
      }

      await setProcedureStageProgress({
        procedureId,
        stageId,
        stageName: stage.name,
        status,
        startedAt: status === "PENDING" ? "" : startedAt,
        completedAt: status === "COMPLETED" ? completedAt : "",
        note,
      });
      toast.success("环节状态已更新");
      onOpenChange(false);
      startRefresh(() => router.refresh());
    } catch (error) {
      toast.error("环节状态更新失败", {
        description: error instanceof Error ? error.message : "请稍后重试",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <FormDialogContent aria-describedby="stage-progress-description">
        <DialogHeader>
          <DialogTitle>设置环节进度 · {stage.name}</DialogTitle>
          <DialogDescription id="stage-progress-description">
            直接标注本环节状态，不会自动改派待办，也不会把已有待办办结或删除。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <FormDialogBody className="space-y-5">
            <div className="space-y-2">
              <Label>环节状态</Label>
              <ChoiceField
                ariaLabel="环节状态"
                options={STATUS_OPTIONS}
                value={status}
                onChange={changeStatus}
              />
            </div>

            {status !== "PENDING" ? (
              <div className="space-y-2">
                <Label htmlFor="stage-progress-started-at">开始日期</Label>
                <Input
                  id="stage-progress-started-at"
                  aria-label="开始日期"
                  type="date"
                  value={startedAt}
                  onChange={(event) => setStartedAt(event.target.value)}
                  required
                />
              </div>
            ) : null}

            {status === "COMPLETED" ? (
              <div className="space-y-2">
                <Label htmlFor="stage-progress-completed-at">完成日期</Label>
                <Input
                  id="stage-progress-completed-at"
                  aria-label="完成日期"
                  type="date"
                  value={completedAt}
                  onChange={(event) => setCompletedAt(event.target.value)}
                  required
                />
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="stage-progress-note">状态备注</Label>
              <Textarea
                id="stage-progress-note"
                aria-label="状态备注"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={500}
                rows={3}
                placeholder="例如：已向法院提交起诉材料，等待受理"
              />
              <p className="text-right text-xs text-muted-foreground">
                {note.length} / 500
              </p>
            </div>

            <div className="rounded-lg border bg-muted/35 px-3 py-2 text-xs leading-5 text-muted-foreground">
              修改状态不会办结、删除或改派本环节已有待办。
              {stage.status === "done" ? " 当前环节此前已完成。" : ""}
            </div>
          </FormDialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "保存中…" : "保存环节状态"}
            </Button>
          </DialogFooter>
        </form>
      </FormDialogContent>
    </Dialog>
  );
}
