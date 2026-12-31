/**
 * 案件跟进记录（纯函数）：沟通、法院联系、已处置事项、快递与系统事件合成一条时间线。
 */
import type { NodeProcedure, NodeTask } from "./nodes";

export type FollowupKind = "talk" | "court" | "settled" | "express" | "service" | "system";

export type FollowupItem = {
  key: string;
  kind: FollowupKind;
  at: Date;
  title: string;
  body: string | null;
  meta: string;
};

export type FollowupNote = {
  id: string;
  channel: string;
  withWhom: string | null;
  occurredAt: Date;
  content: string;
  author: { name: string };
};

export type FollowupEvent = { id: string; eventType?: string; title: string; content: string | null; occurredAt: Date };

export type FollowupExpress = {
  id: string;
  trackingNo: string;
  direction: "OUTBOUND" | "INBOUND";
  purpose: string;
  lastState: string | null;
  createdAt: Date;
};

export const FOLLOWUP_KIND_LABEL: Record<FollowupKind, string> = {
  talk: "日常沟通",
  court: "法院沟通",
  settled: "已处置事项",
  express: "快递收发",
  service: "送达与提交",
  system: "系统动态"
};

const NOTE_CHANNEL_LABEL: Record<string, string> = {
  PHONE: "电话沟通",
  WECHAT: "微信沟通",
  EMAIL: "邮件往来",
  MEETING: "面谈",
  COURT: "法院联系",
  OTHER: "其他记录"
};

export function buildFollowups({
  procedures,
  tasks,
  notes,
  events,
  expresses,
  userName,
  now = new Date()
}: {
  procedures: NodeProcedure[];
  tasks: NodeTask[];
  notes: FollowupNote[];
  events: FollowupEvent[];
  expresses: FollowupExpress[];
  userName: (id: string) => string | null;
  now?: Date;
}): FollowupItem[] {
  const items: FollowupItem[] = [];
  const multiProcedure = procedures.length > 1;

  for (const note of notes) {
    items.push({
      key: `note-${note.id}`,
      kind: note.channel === "COURT" ? "court" : "talk",
      at: new Date(note.occurredAt),
      title: [NOTE_CHANNEL_LABEL[note.channel] ?? NOTE_CHANNEL_LABEL.OTHER, note.withWhom].filter(Boolean).join(" · "),
      body: note.content,
      meta: note.author.name
    });
  }
  for (const task of tasks) {
    if (!task.completed || !task.completedAt) continue;
    items.push({
      key: `task-${task.id}`,
      kind: "settled",
      at: new Date(task.completedAt),
      title: `任务已处置：${task.title}`,
      body: null,
      meta: (task.assigneeId && userName(task.assigneeId)) || ""
    });
  }
  for (const procedure of procedures) {
    const scope = multiProcedure ? procedure.label : "";
    for (const deadline of procedure.deadlines) {
      if (!deadline.completed) continue;
      items.push({
        key: `deadline-${deadline.id}`,
        kind: "settled",
        at: new Date(deadline.completedAt ?? deadline.dueAt),
        title: `期限已处置：${deadline.title}`,
        body: null,
        meta: scope
      });
    }
    for (const hearing of procedure.hearings) {
      if (hearing.responsibility || new Date(hearing.startsAt).getTime() > now.getTime()) continue;
      items.push({
        key: `hearing-${hearing.id}`,
        kind: "settled",
        at: new Date(hearing.startsAt),
        title: `开庭时间已过：${hearing.title}`,
        body: null,
        meta: [scope, hearing.room].filter(Boolean).join(" · ")
      });
    }
  }
  for (const express of expresses) {
    items.push({
      key: `express-${express.id}`,
      kind: "express",
      at: new Date(express.createdAt),
      title: `${express.direction === "OUTBOUND" ? "寄出" : "收件"}：${express.purpose}`,
      body: null,
      meta: [express.trackingNo, express.lastState ?? "待跟踪"].join(" · ")
    });
  }
  for (const event of events) {
    items.push({
      key: `event-${event.id}`,
      kind: event.eventType?.startsWith("SERVICE_EVENT_") ? "service" : "system",
      at: new Date(event.occurredAt),
      title: event.title === "案件已创建（来自 Intake）" ? "案件已创建（来自收案）" : event.title,
      body: event.content,
      meta: ""
    });
  }
  return items.sort((a, b) => b.at.getTime() - a.at.getTime());
}
