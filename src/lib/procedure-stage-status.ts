import { ActionError } from "@/lib/action-error";
import { civilFromKey } from "@/lib/ui/sh-time";

export type WorkflowStageDisplayStatus =
  | "done"
  | "active"
  | "risk"
  | "todo"
  | "not_applicable";

export function manualProcedureStageStatus(
  stage:
    | {
        completedAt?: Date | null;
        startedAt?: Date | null;
      }
    | null
    | undefined,
): "done" | "active" | null {
  if (stage?.completedAt) return "done";
  if (stage?.startedAt) return "active";
  return null;
}

export function resolveCurrentStageIndex(
  statuses: WorkflowStageDisplayStatus[],
): number {
  if (statuses.length === 0) return -1;

  const lastDone = statuses.reduce(
    (found, status, index) => (status === "done" ? index : found),
    -1,
  );
  const start = lastDone >= 0 ? lastDone + 1 : 0;
  const active = statuses.findIndex(
    (status, index) =>
      index >= start && (status === "active" || status === "risk"),
  );
  if (active >= 0) return active;

  const todo = statuses.findIndex(
    (status, index) => index >= start && status === "todo",
  );
  if (todo >= 0) return todo;

  return Math.max(0, statuses.length - 1);
}

type MatterListStage = {
  completedAt?: Date | null;
  startedAt?: Date | null;
  tasks?: { completed: boolean }[];
};

export function matterListStageStatus(
  stage: MatterListStage,
): "done" | "active" | "todo" {
  const manual = manualProcedureStageStatus(stage);
  if (manual) return manual;

  const tasks = stage.tasks ?? [];
  if (tasks.some((task) => !task.completed)) return "active";
  if (tasks.length > 0 && tasks.every((task) => task.completed)) return "done";
  return "todo";
}

export function resolveMatterListCurrentStageIndex(
  stages: MatterListStage[],
): number {
  return resolveCurrentStageIndex(stages.map(matterListStageStatus));
}

export function stageProgressDates(input: {
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  startedAt?: string;
  completedAt?: string;
}) {
  if (input.status === "PENDING") {
    return { startedAt: null, completedAt: null };
  }

  const startedAt = input.startedAt ? civilFromKey(input.startedAt) : null;
  const completedAt =
    input.status === "COMPLETED" && input.completedAt
      ? civilFromKey(input.completedAt)
      : null;

  if (!startedAt) throw new ActionError("请填写开始日期");
  if (input.status === "COMPLETED" && !completedAt) {
    throw new ActionError("请填写完成日期");
  }
  if (completedAt && completedAt < startedAt) {
    throw new ActionError("完成日期不能早于开始日期");
  }

  return { startedAt, completedAt };
}
