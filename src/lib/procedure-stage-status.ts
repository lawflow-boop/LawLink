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
