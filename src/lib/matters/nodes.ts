/**
 * 案件节点清单（纯函数）：期限、开庭、保全到期与任务合成一张按时间排序的清单，
 * 每个节点挂上用章、缴费、回执三类配套手续。口径见 docs/UI-MATTER-DOSSIER-PLAN.md 第六版。
 */
import type { DeadlineCategory, PreservationStatus } from "@prisma/client";
import { PROPERTY_TYPE_CN } from "@/lib/preservation-defaults";
import {
  companionItemsForDeadline,
  companionItemsForPreservation,
  parseCompanionMarker,
  type CompanionCloseGate,
  type CompanionItemCode,
  type CompanionItemDef,
  type CompanionSourceType
} from "@/lib/service-events/companion-checklist";
import { shDaysFromToday } from "@/lib/ui/sh-time";

export type NodeTask = {
  id: string;
  title: string;
  description: string | null;
  dueAt: Date | null;
  completed: boolean;
  completedAt: Date | null;
  priority: number;
  assigneeId: string | null;
  responsibility?: { state: string } | null;
};

export type NodeProcedure = {
  id: string;
  label: string;
  deadlines: {
    id: string;
    title: string;
    category: DeadlineCategory;
    dueAt: Date;
    basis: string | null;
    completed: boolean;
    completedAt: Date | null;
    calc?: unknown;
    confirmStatus: "PENDING" | "CONFIRMED" | "ADJUSTED";
  }[];
  hearings: { id: string; title: string; room: string | null; address: string | null; startsAt: Date; responsibility?: { id: string; state: string } | null }[];
};

export type NodePreservationCase = {
  targets: {
    name: string;
    properties: {
      id: string;
      propertyType: keyof typeof PROPERTY_TYPE_CN;
      propertyDetail: string | null;
      expiryDate: Date;
      status: PreservationStatus;
    }[];
  }[];
};

export type NodeCompanion = {
  code: CompanionItemCode;
  gate: CompanionCloseGate;
  label: string;
  gateLabel: string;
  state: "NONE" | "OPEN" | "CANCELLED" | "DONE";
  taskId: string | null;
};

type NodeBase = {
  key: string;
  id: string;
  title: string;
  at: Date | null;
  days: number | null;
  procedureId: string | null;
  procedureLabel: string | null;
  meta: string;
  companions: NodeCompanion[];
};

export type MatterNode = NodeBase &
  (
    | { kind: "deadline";paymentNotice?:boolean; pendingConfirm: boolean }
    | { kind: "hearing"; reviewWorkId?: string }
    | { kind: "preservation" }
    | { kind: "task"; urgent: boolean; companion: { code: CompanionItemCode; gate: CompanionCloseGate; label: string } | null }
  );

/** 配套手续的短名：节点行内展示用 */
export const COMPANION_GATE_SHORT: Record<CompanionCloseGate, string> = {
  SEAL_BACKFILL: "用章",
  FINANCE_PAYMENT: "缴费",
  HANDLER_RECEIPT: "回执"
};

export const COMPANION_STATE_LABEL: Record<NodeCompanion["state"], string> = {
  NONE: "未安排",
  OPEN: "办理中",
  CANCELLED: "已取消",
  DONE: "已完成"
};

export function isActiveProperty(status: PreservationStatus) {
  return status === "ACTIVE" || status === "RENEWED";
}

export function buildMatterNodes({
  procedures,
  tasks,
  preservationCases,
  userName,
  now = new Date()
}: {
  procedures: NodeProcedure[];
  tasks: NodeTask[];
  preservationCases: NodePreservationCase[];
  userName: (id: string) => string | null;
  now?: Date;
}): { open: MatterNode[]; settledCount: number } {
  const marked = tasks.map((task) => ({ task, marker: parseCompanionMarker(task.description) }));
  const attached = new Set<string>();

  const companionsOf = (sourceType: CompanionSourceType, sourceId: string, defs: CompanionItemDef[]): NodeCompanion[] =>
    defs.map((def) => {
      const rows = marked.filter(({ marker }) => !marker?.previousRound && marker?.sourceType === sourceType && marker.sourceId === sourceId && marker.code === def.code);
      // 同一手续可多次安排：有未关闭的以未关闭的为准
      const row = rows.find(({ task }) => !task.completed) ?? rows.sort((a, b) => Number(b.task.completedAt) - Number(a.task.completedAt))[0];
      rows.forEach(({ task }) => attached.add(task.id));
      return {
        code: def.code,
        gate: def.gate,
        label: def.label,
        gateLabel: def.gateLabel,
        state: !row ? "NONE" : !row.task.completed ? "OPEN" : row.task.responsibility?.state === "CANCELLED" ? "CANCELLED" : "DONE",
        taskId: row && !row.task.completed ? row.task.id : null
      };
    });

  const open: MatterNode[] = [];
  let settledCount = 0;

  for (const procedure of procedures) {
    for (const deadline of procedure.deadlines) {
      if (deadline.completed) {
        settledCount += 1;
        continue;
      }
      const notice=deadline.category==="CUSTOM"&&(/缴费|交费|诉讼费|预交|预缴/.test(deadline.title)||marked.some(t=>t.marker?.sourceId===deadline.id&&t.marker.code==="NOTICE_FEE"));
      open.push({
        paymentNotice:notice,
        key: `deadline-${deadline.id}`,
        id: deadline.id,
        kind: "deadline",
        title: deadline.title,
        at: deadline.dueAt,
        days: shDaysFromToday(deadline.dueAt),
        procedureId: procedure.id,
        procedureLabel: procedure.label,
        pendingConfirm: deadline.confirmStatus === "PENDING",
        meta: [
          deadline.calc && typeof deadline.calc === "object" && "recheck" in deadline.calc && deadline.calc.recheck ? "送达信息已变更，期限待复核" :
          deadline.confirmStatus === "PENDING" ? null : deadline.confirmStatus === "ADJUSTED" ? "已人工改期" : "已确认",
          deadline.basis?.trim() || null
        ].filter(Boolean).join(" · "),
        companions: deadline.category==="CUSTOM"&&!notice?[]:companionsOf("DEADLINE", deadline.id, companionItemsForDeadline(deadline.category))
      });
    }
    for (const hearing of procedure.hearings) {
      if (hearing.responsibility && hearing.responsibility.state !== "OPEN") continue;
      const started = new Date(hearing.startsAt).getTime() <= now.getTime();
      // 仅旧记录沿用按时间归入历史的规则。已有责任单的开庭须人工核销。
      if (started && !hearing.responsibility) {
        settledCount += 1;
        continue;
      }
      open.push({
        key: `hearing-${hearing.id}`,
        id: hearing.id,
        kind: "hearing",
        reviewWorkId: started ? hearing.responsibility?.id : undefined,
        title: hearing.title,
        at: hearing.startsAt,
        days: shDaysFromToday(hearing.startsAt),
        procedureId: procedure.id,
        procedureLabel: procedure.label,
        meta: [hearing.room, hearing.address].filter(Boolean).join(" · "),
        companions: []
      });
    }
  }

  for (const target of preservationCases.flatMap((item) => item.targets)) {
    for (const property of target.properties) {
      if (!isActiveProperty(property.status)) continue;
      open.push({
        key: `preservation-${property.id}`,
        id: property.id,
        kind: "preservation",
        title: `${PROPERTY_TYPE_CN[property.propertyType]}保全到期`,
        at: property.expiryDate,
        days: shDaysFromToday(property.expiryDate),
        procedureId: null,
        procedureLabel: null,
        meta: [target.name, property.propertyDetail?.trim() || null].filter(Boolean).join(" · "),
        companions: companionsOf("PRESERVATION_PROPERTY", property.id, companionItemsForPreservation())
      });
    }
  }

  for (const { task, marker } of marked) {
    if (task.completed) {
      settledCount += 1;
      continue;
    }
    // 已挂在节点下的配套待办不重复成行；来源节点已办结的单独成行，避免遗漏
    if (attached.has(task.id)) continue;
    const assignee = task.assigneeId ? userName(task.assigneeId) : null;
    open.push({
      key: `task-${task.id}`,
      id: task.id,
      kind: "task",
      title: task.title,
      at: task.dueAt,
      days: task.dueAt ? shDaysFromToday(task.dueAt) : null,
      procedureId:marker?.sourceType==="DEADLINE"?procedures.find(p=>p.deadlines.some(d=>d.id===marker.sourceId))?.id??null:null,
      procedureLabel:marker?.sourceType==="DEADLINE"?procedures.find(p=>p.deadlines.some(d=>d.id===marker.sourceId))?.label??null:null,
      urgent: task.priority === 2,
      companion: marker ? { code: marker.code, gate: marker.gate, label: task.title } : null,
      meta: [assignee ? `负责人 ${assignee}` : "未指派", marker ? null : task.description?.trim() || null].filter(Boolean).join(" · "),
      companions: []
    });
  }

  open.sort((a, b) => (a.at ? new Date(a.at).getTime() : Infinity) - (b.at ? new Date(b.at).getTime() : Infinity) || a.key.localeCompare(b.key));
  return { open, settledCount };
}

/** 逾期数：不含保全（保全到期另有案卷头提示与独立告警） */
export function overdueNodeCount(nodes: MatterNode[]) {
  return nodes.filter((node) => (node.kind === "deadline" || node.kind === "task") && node.days !== null && node.days < 0).length;
}
