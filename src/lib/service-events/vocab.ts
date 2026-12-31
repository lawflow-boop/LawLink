import { validCalendarDay } from "@/lib/sms/event-time";
/**
 * 第4步：文书送达事件词表与 meta 结构（纯函数，无数据库依赖）。
 *
 * 界面与文档统一称「文书送达」，以区别 ReminderDelivery「提醒送达台账」。
 * 词表只描述「发生了什么事实」，不含任何法条内容——期间、起算、依据全部
 * 来自 DeadlineRule（v49/v50 种子，设计稿已核验）。
 */
import { z } from "zod";
import { shDayKey } from "@/lib/ui/sh-time";

// ============ 事件类型（来源方向）============

export const SERVICE_EVENT_KINDS = [
  "INSTITUTION_SERVICE", // 法院 / 仲裁机构向我方送达
  "PARTY_DELIVERY", // 对方当事人向我方递交
  "OUR_SUBMISSION", // 我方提交（交邮 / 递交）
  "BACKFILL" // 补录起算事实（生效、履行期末日、采取保全日、知悉日等）
] as const;
export const serviceEventKindSchema = z.enum(SERVICE_EVENT_KINDS);
export type ServiceEventKind = (typeof SERVICE_EVENT_KINDS)[number];
export const serviceEventKindLabel: Record<ServiceEventKind, string> = {
  INSTITUTION_SERVICE: "法院/仲裁机构送达",
  PARTY_DELIVERY: "对方当事人递交",
  OUR_SUBMISSION: "我方提交",
  BACKFILL: "补录起算事实"
};

// ============ 文种 ============

export const SERVICE_EVENT_DOC_TYPES = [
  "JUDGMENT", // 判决书
  "RULING", // 裁定书
  "COMPLAINT_COPY", // 起诉状副本
  "APPEAL_COPY", // 上诉状副本
  "AWARD", // 仲裁裁决书
  "SET_ASIDE_RULING", // 撤销仲裁裁决裁定书
  "PAYMENT_ORDER", // 支付令
  "ENFORCEMENT_OBJECTION_RULING", // 执行异议裁定书
  "EVIDENCE_NOTICE", // 举证通知书
  "OTHER"
] as const;
export const serviceEventDocTypeSchema = z.enum(SERVICE_EVENT_DOC_TYPES);
export type ServiceEventDocType = (typeof SERVICE_EVENT_DOC_TYPES)[number];
export const serviceEventDocTypeLabel: Record<ServiceEventDocType, string> = {
  JUDGMENT: "判决书",
  RULING: "裁定书",
  COMPLAINT_COPY: "起诉状副本",
  APPEAL_COPY: "上诉状副本",
  AWARD: "仲裁裁决书",
  SET_ASIDE_RULING: "撤销仲裁裁决裁定书",
  PAYMENT_ORDER: "支付令",
  ENFORCEMENT_OBJECTION_RULING: "执行异议裁定书",
  EVIDENCE_NOTICE: "举证通知书",
  OTHER: "其他"
};

// ============ 送达方式 ============

export const SERVICE_EVENT_METHODS = ["DIRECT", "POSTAL", "ELECTRONIC", "PUBLIC_NOTICE", "OTHER"] as const;
export const serviceEventMethodSchema = z.enum(SERVICE_EVENT_METHODS);
export type ServiceEventMethod = (typeof SERVICE_EVENT_METHODS)[number];
export const serviceEventMethodLabel: Record<ServiceEventMethod, string> = {
  DIRECT: "直接送达",
  POSTAL: "邮寄送达",
  ELECTRONIC: "电子送达",
  PUBLIC_NOTICE: "公告送达",
  OTHER: "其他"
};

// ============ 主体 ============

export const SERVICE_EVENT_SIDES = ["OUR", "OPPOSING", "THIRD", "OTHER"] as const;
export const serviceEventSideSchema = z.enum(SERVICE_EVENT_SIDES);
export type ServiceEventSide = (typeof SERVICE_EVENT_SIDES)[number];
export const serviceEventSideLabel: Record<ServiceEventSide, string> = {
  OUR: "我方当事人",
  OPPOSING: "对方当事人",
  THIRD: "第三人",
  OTHER: "其他"
};

/** 主体在事件中的具体角色（仅在规则按主体分流时需要） */
export const SERVICE_EVENT_ROLES = ["WORKER", "EMPLOYER", "OUTSIDER", "INTERESTED_PARTY", "VICTIM", "OTHER"] as const;
export const serviceEventRoleSchema = z.enum(SERVICE_EVENT_ROLES);
export type ServiceEventRole = (typeof SERVICE_EVENT_ROLES)[number];
export const serviceEventRoleLabel: Record<ServiceEventRole, string> = {
  WORKER: "劳动者",
  EMPLOYER: "用人单位",
  OUTSIDER: "案外人",
  INTERESTED_PARTY: "利害关系人",
  VICTIM: "被害人",
  OTHER: "其他"
};

/** 境内有无住所（涉外规则分流；未知时并列核对、按较早日预警） */
export const SERVICE_EVENT_DOMICILES = ["DOMESTIC", "FOREIGN", "UNKNOWN"] as const;
export const serviceEventDomicileSchema = z.enum(SERVICE_EVENT_DOMICILES);
export type ServiceEventDomicile = (typeof SERVICE_EVENT_DOMICILES)[number];
export const serviceEventDomicileLabel: Record<ServiceEventDomicile, string> = {
  DOMESTIC: "境内有住所",
  FOREIGN: "境内无住所",
  UNKNOWN: "住所未知"
};

/** 在押状态（刑事期间不顺延例外；律师据羁押、释放凭证登记） */
export const SERVICE_EVENT_CUSTODY = ["YES", "NO", "UNKNOWN"] as const;
export const serviceEventCustodySchema = z.enum(SERVICE_EVENT_CUSTODY);
export type ServiceEventCustody = (typeof SERVICE_EVENT_CUSTODY)[number];
export const serviceEventCustodyLabel: Record<ServiceEventCustody, string> = {
  YES: "在押",
  NO: "不在押",
  UNKNOWN: "在押状态未知"
};

/** 劳动仲裁裁决类型：第 47 条一裁终局 / 其他 / 未核 */
export const SERVICE_EVENT_AWARD_TYPES = ["FINAL_47", "OTHER", "UNKNOWN"] as const;
export const serviceEventAwardTypeSchema = z.enum(SERVICE_EVENT_AWARD_TYPES);
export type ServiceEventAwardType = (typeof SERVICE_EVENT_AWARD_TYPES)[number];
export const serviceEventAwardTypeLabel: Record<ServiceEventAwardType, string> = {
  FINAL_47: "第 47 条一裁终局裁决",
  OTHER: "第 47 条以外的其他裁决",
  UNKNOWN: "裁决类型未核"
};

/** 执行异议之诉：与原判决、裁定是否无关 */
export const SERVICE_EVENT_UNRELATED = ["YES", "NO", "UNKNOWN"] as const;
export const serviceEventUnrelatedSchema = z.enum(SERVICE_EVENT_UNRELATED);
export type ServiceEventUnrelated = (typeof SERVICE_EVENT_UNRELATED)[number];
export const serviceEventUnrelatedLabel: Record<ServiceEventUnrelated, string> = {
  YES: "与原判决、裁定无关",
  NO: "与原判决、裁定有关",
  UNKNOWN: "是否无关未核"
};

export const serviceEventSubjectSchema = z.object({
  name: z.string().trim().min(1, "受送达主体必填").max(80),
  /** ProcedureParty/Party id（仅作线索；据证明在 meta 记录） */
  partyId: z.string().max(60).optional().nullable(),
  /** 诉讼地位（LitigationStanding 文本值；可空） */
  standing: z.string().max(40).optional().nullable(),
  side: serviceEventSideSchema.default("OUR"),
  role: serviceEventRoleSchema.optional().nullable(),
  domicile: serviceEventDomicileSchema.default("UNKNOWN"),
  custody: serviceEventCustodySchema.default("UNKNOWN"),
  /** 在押人及起止、凭证（律师据羁押、释放凭证记载） */
  custodyNote: z.string().max(300).optional().nullable(),
  awardType: serviceEventAwardTypeSchema.default("UNKNOWN"),
  unrelatedToOriginalJudgment: serviceEventUnrelatedSchema.default("UNKNOWN")
});
export type ServiceEventSubject = z.infer<typeof serviceEventSubjectSchema>;

// ============ meta ============

export const SERVICE_EVENT_SOURCE_TYPES = ["MANUAL", "EXPRESS", "SMS"] as const;
export const serviceEventSourceTypeSchema = z.enum(SERVICE_EVENT_SOURCE_TYPES);
export type ServiceEventSourceType = (typeof SERVICE_EVENT_SOURCE_TYPES)[number];
export const serviceEventSourceTypeLabel: Record<ServiceEventSourceType, string> = {
  MANUAL: "手工登记",
  EXPRESS: "快递",
  SMS: "法院短信"
};

export const traceSnapshotItemSchema = z.object({
  time: z.string().max(60),
  desc: z.string().max(300)
});
export type TraceSnapshotItem = z.infer<typeof traceSnapshotItemSchema>;

export const serviceEventSourceSchema = z.object({
  type: serviceEventSourceTypeSchema.default("MANUAL"),
  /** ExpressTracking.id（快递来源；不新建快递表） */
  expressId: z.string().max(60).optional().nullable(),
  /** SmsMessage.id / SmsInboundFile.id（短信来源） */
  smsId: z.string().max(60).optional().nullable(),
  smsFileId: z.string().max(60).optional().nullable(),
  /** SmsSuggestion.id（短信整理建议） */
  suggestionId: z.string().max(60).optional().nullable(),
  /** 原文页码位置（短信文书页段） */
  sourcePage: z.number().int().min(1).max(10000).optional().nullable(),
  /** 原文摘录位置 */
  sourceExcerpt: z.string().max(500).optional().nullable(),
  /** 案件材料 Document.id */
  documentId: z.string().max(60).optional().nullable(),
  /** 回执引用（回执 ID / 文书标识；外部事件键的一部分） */
  receiptRef: z.string().max(200).optional().nullable(),
  trackingNo: z.string().max(60).optional().nullable(),
  /** 签收人 */
  signedBy: z.string().max(80).optional().nullable(),
  /** 轨迹时间（快递：取轨迹快照中的签收/揽收时间，不取刷新时间） */
  traceTime: z.string().max(60).optional().nullable(),
  /** 快递轨迹快照（避免后续刷新覆盖丢失当时轨迹） */
  tracesSnapshot: z.array(traceSnapshotItemSchema).max(50).optional().nullable()
});

export const SERVICE_EVENT_VERIFICATION = ["UNVERIFIED", "VERIFIED", "NEEDS_CHECK"] as const;
export const serviceEventVerificationSchema = z.object({
  status: z.enum(SERVICE_EVENT_VERIFICATION).default("UNVERIFIED"),
  by: z.string().max(60).optional().nullable(),
  at: z.string().max(40).optional().nullable(),
  note: z.string().max(300).optional().nullable()
});

export const serviceEventVerificationLabel: Record<(typeof SERVICE_EVENT_VERIFICATION)[number], string> = {
  UNVERIFIED: "未核验",
  VERIFIED: "已核验",
  NEEDS_CHECK: "待核"
};

export const serviceEventVersionSchema = z.object({
  at: z.string(),
  by: z.string(),
  reason: z.string(),
  changes: z.record(z.string(), z.unknown()).default({})
});

export const serviceEventVoidSchema = z.object({
  at: z.string(),
  by: z.string(),
  reason: z.string().min(1).max(500)
});

export const serviceEventMetaSchema = z.object({
  linkedEventId: z.string().min(1).max(60).optional(),
  subject: serviceEventSubjectSchema,
  method: serviceEventMethodSchema.default("OTHER"),
  docType: serviceEventDocTypeSchema.default("OTHER"),
  source: serviceEventSourceSchema.default({ type: "MANUAL" }),
  notes: z.string().max(1000).optional().nullable(),
  verification: serviceEventVerificationSchema.default({ status: "UNVERIFIED" }),
  /** 程序备注（如「督促程序」） */
  procedureNote: z.string().max(100).optional().nullable(),
  version: z.number().int().min(1).default(1),
  /** 更正留版本：每次更正追加一条 */
  versions: z.array(serviceEventVersionSchema).max(50).default([]),
  voided: serviceEventVoidSchema.optional().nullable()
});
export type ServiceEventMeta = z.infer<typeof serviceEventMetaSchema>;

// ============ 起算键 ============

export const TRIGGER_KEYS = [
  "JUDGMENT_SERVED", // 判决书送达
  "RULING_SERVED", // 裁定书送达
  "DECISION_SERVED", // 判决书、裁定书送达（涉外上诉）
  "COMPLAINT_COPY_RECEIVED", // 收到起诉状副本
  "APPEAL_COPY_RECEIVED", // 收到上诉状副本
  "AWARD_RECEIVED", // 收到仲裁裁决书
  "SET_ASIDE_RULING_RECEIVED", // 收到撤销裁定书
  "PAYMENT_ORDER_RECEIVED", // 收到支付令
  "ENFORCEMENT_OBJECTION_RULING_SERVED", // 执行异议裁定送达
  "EVIDENCE_NOTICE_RECEIVED" // 收到举证通知书
] as const;
export type TriggerKey = (typeof TRIGGER_KEYS)[number];
export const triggerKeyLabel: Record<TriggerKey, string> = {
  JUDGMENT_SERVED: "判决书送达",
  RULING_SERVED: "裁定书送达",
  DECISION_SERVED: "判决书、裁定书送达",
  COMPLAINT_COPY_RECEIVED: "收到起诉状副本",
  APPEAL_COPY_RECEIVED: "收到上诉状副本",
  AWARD_RECEIVED: "收到仲裁裁决书",
  SET_ASIDE_RULING_RECEIVED: "收到撤销裁定书",
  PAYMENT_ORDER_RECEIVED: "收到支付令",
  ENFORCEMENT_OBJECTION_RULING_SERVED: "执行异议裁定送达",
  EVIDENCE_NOTICE_RECEIVED: "收到举证通知书"
};

/**
 * 事件 → 结构化起算键。起算键描述「起算事实」，不描述法律后果；
 * 哪些规则挂哪个键由 DeadlineRule.triggerKey 决定（v50 种子）。
 * 我方提交、对方递交（除副本类文种外）与补录不派生起算键——缺值不自动生成。
 */
export function deriveTriggerKeys(kind: string, docType: string): TriggerKey[] {
  if (kind === "INSTITUTION_SERVICE") {
    switch (docType) {
      case "JUDGMENT": return ["JUDGMENT_SERVED", "DECISION_SERVED"];
      case "RULING": return ["RULING_SERVED", "DECISION_SERVED"];
      case "COMPLAINT_COPY": return ["COMPLAINT_COPY_RECEIVED"];
      case "APPEAL_COPY": return ["APPEAL_COPY_RECEIVED"];
      case "AWARD": return ["AWARD_RECEIVED"];
      case "SET_ASIDE_RULING": return ["SET_ASIDE_RULING_RECEIVED"];
      case "PAYMENT_ORDER": return ["PAYMENT_ORDER_RECEIVED"];
      case "ENFORCEMENT_OBJECTION_RULING": return ["ENFORCEMENT_OBJECTION_RULING_SERVED"];
      case "EVIDENCE_NOTICE": return ["EVIDENCE_NOTICE_RECEIVED"];
      default: return [];
    }
  }
  if (kind === "PARTY_DELIVERY") {
    if (docType === "COMPLAINT_COPY") return ["COMPLAINT_COPY_RECEIVED"];
    if (docType === "APPEAL_COPY") return ["APPEAL_COPY_RECEIVED"];
  }
  return [];
}

// ============ 日期与来源明细键 ============

export const calendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD")
  .refine(validCalendarDay, "日期无效");

/** 日历日键 → 写入 DATE 列的 Date（UTC 零点；读回时按 UTC 取年月日，不受时区影响） */
export function dateColumnFromKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

/** DATE 列读回的 Date → 日历日键 */
export function dateColumnKey(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

/** 某一时刻在上海日历上的日键 */
export function instantDayKey(value: Date | null | undefined): string | null {
  return value ? shDayKey(value) : null;
}

/** 主体键：优先 partyId，否则名称去空白 */
export function subjectKeyOf(subject: { name: string; partyId?: string | null }): string {
  const party = subject.partyId?.trim();
  if (party) return `party:${party}`;
  return `name:${subject.name.trim().replace(/\s+/g, "")}`;
}

/**
 * 来源明细键（ServiceEvent.src；外部事件键）。同一程序、同一事件类型、同一文种、
 * 同一主体、同一文书标识、同一日的重复登记视为同一事件（防重）。
 * 快递 / 短信来源用来源记录 id 作键（express:{id} / sms:{smsId}:{fileId}）。
 */
export function buildManualSourceKey(input: {
  procedureId: string;
  kind: string;
  docType: string;
  subject: { name: string; partyId?: string | null };
  receiptRef?: string | null;
  dateKey: string | null;
}): string {
  return [
    "manual",
    input.procedureId,
    input.kind,
    input.docType,
    subjectKeyOf(input.subject),
    (input.receiptRef ?? "").trim().replace(/\s+/g, ""),
    input.dateKey ?? "nodate"
  ].join("|");
}

export function buildExpressSourceKey(
  expressId: string,
  detail?: {
    procedureId: string;
    kind: string;
    docType: string;
    subject: { name: string; partyId?: string | null };
  }
): string {
  if (!detail) return `express:${expressId}`;
  return [
    `express:${expressId}`,
    detail.procedureId,
    detail.kind,
    detail.docType,
    subjectKeyOf(detail.subject)
  ].join("|");
}

export function buildSmsSourceKey(
  smsId: string,
  fileId?: string | null,
  detail?: {
    procedureId: string;
    docType: string;
    subject: { name: string; partyId?: string | null };
  }
): string {
  const head = `sms:${smsId}:${fileId ?? ""}`;
  if (!detail) return head;
  return [head, detail.procedureId, detail.docType, subjectKeyOf(detail.subject)].join("|");
}

/** 事件行的起算事实日：补录取 fact，送达取 served，其次签收时刻的上海日 */
export function triggerDateKeyOf(event: {
  servedAt?: Date | null;
  factDate?: Date | null;
  signedAt?: Date | null;
}): string | null {
  return dateColumnKey(event.factDate) ?? dateColumnKey(event.servedAt) ?? instantDayKey(event.signedAt);
}
