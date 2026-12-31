import { APPROVAL_STATUS_LABELS } from "./workspace";

export const activeStepSelect = {
  steps: {
    where: { status: "ACTIVE" },
    orderBy: { stepOrder: "asc" },
    select: { stage: true, assignees: {
      where: { status: "PENDING" }, select: { user: { select: { name: true, active: true } } }
    } }
  }
} as const;

export const terminationSelect = {
  where: { status: { in: ["PENDING", "CONFIRMED"] as ("PENDING" | "CONFIRMED")[] } },
  select: { status: true }
};

export function requestProgress(
  kind: "seal" | "invoice" | "expense",
  status: string,
  request?: { steps: { stage: string; assignees: { user: { name: string; active: boolean } }[] }[] } | null,
  terminations: { status: string }[] = []
) {
  const waiting = { seal: "WAITING_STAMP", invoice: "WAITING_INVOICE", expense: "WAITING_PAYMENT" };
  const state = terminations.some(t => t.status === "CONFIRMED") ? "EXECUTION_TERMINATED"
    : terminations.some(t => t.status === "PENDING") ? "TERMINATION_PENDING"
    : status === "APPROVED" ? waiting[kind] : status;
  const step = state === "PENDING" ? request?.steps[0] : null;
  const names = step?.assignees.filter(a => a.user.active).map(a => a.user.name).join("、");
  const handler = step ? (step.stage === "TEAM_LEADER" ? "团队负责人" : "所级审批") + " · " + (names || "请管理员核对审批人") : null;
  const tone = ["PENDING", "TERMINATION_PENDING"].includes(state) ? "b-amber"
    : state.startsWith("WAITING_") ? "b-blue"
    : ["ISSUED", "STAMPED", "POSTED"].includes(state) ? "b-green"
    : ["REJECTED", "RETURNED"].includes(state) ? "b-outline-red" : "b-slate";
  return { label: APPROVAL_STATUS_LABELS[state] ?? "查看记录", handler, tone };
}
