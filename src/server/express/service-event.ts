/**
 * 第4步（阶段二）：快递来源 → 文书送达事件登记核心（内部模块，非 Server Action）。
 *
 * 口径（设计稿「回执台账与期限」「迁移草案」）：
 * - 复用既有 ExpressTracking（案件级），不新建快递表；ServiceEvent（程序级）经 meta.source.expressId 关联。
 * - 取轨迹快照中的签收 / 揽收时间（tracesJson），绝不取刷新时间（lastUpdateAt）。
 * - 签收仅作线索（verification=UNVERIFIED），草稿一律 PENDING。
 * - 歧义选程序（复用 resolveEventProcedure 按用途中的案号匹配或单程序回退，多程序歧义须指定）。
 * - 退签 / 退回拒绝生成期限；刷新变更为退签 / 退回时标记既有事件与未办结期限待复核。
 */
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { parseSms } from "@/lib/sms-parser";
import { resolveEventProcedure } from "@/server/sms/confirm-core";
import {
  buildExpressSourceKey,
  serviceEventMetaSchema,
  type ServiceEventDocType,
  type ServiceEventMeta,
  type ServiceEventSubject
} from "@/lib/service-events/vocab";
import { extractExpressClue } from "@/lib/service-events/express-traces";
import {
  flagExpressReturnedEventsTx,
  parseServiceEventMeta,
  previewCandidatesData,
  registerServiceEventTx,
  type RegisterEventResult
} from "@/server/events/core";

type Db = Prisma.TransactionClient;

export function parseEventMetaOrNull(value: unknown): ServiceEventMeta | null {
  const r = serviceEventMetaSchema.safeParse(value);
  return r.success ? r.data : null;
}

export type RegisterExpressServiceEventInput = {
  expressId: string;
  procedureId?: string;
  /** INBOUND 时可选 INSTITUTION_SERVICE（默认）或 PARTY_DELIVERY；OUTBOUND 固定为 OUR_SUBMISSION */
  kind?: "INSTITUTION_SERVICE" | "PARTY_DELIVERY" | "OUR_SUBMISSION";
  docType: ServiceEventDocType;
  subject: ServiceEventSubject;
  servedDate?: string | null;
  signedAt?: Date | null;
  submittedAt?: Date | null;
  signedBy?: string | null;
  receiptRef?: string | null;
  documentId?: string | null;
  notes?: string | null;
  procedureNote?: string | null;
  resolution?: string;
  ruleIds?: string[];
};

export async function registerExpressServiceEventTx(
  tx: Db,
  actor: { id: string },
  input: RegisterExpressServiceEventInput
): Promise<RegisterEventResult & { clueUsed: boolean }> {
  // 刻意不 select lastUpdateAt：从数据源层面杜绝误把刷新时间当作签收或交邮时间
  const express = await tx.expressTracking.findUnique({
    where: { id: input.expressId },
    select: {
      id: true,
      matterId: true,
      trackingNo: true,
      direction: true,
      purpose: true,
      recipient: true,
      lastState: true,
      tracesJson: true
    }
  });
  if (!express) throw new ActionError("快递记录不存在");
  if (!express.matterId) throw new ActionError("请先将快递记录关联案件后再登记文书送达");

  const clue = extractExpressClue({
    direction: express.direction,
    lastState: express.lastState,
    tracesJson: express.tracesJson,
    recipient: express.recipient
  });
  if (clue.returned) {
    throw new ActionError(
      `该快递处于退签/退回状态（${clue.returnReason ?? express.lastState ?? "退签"}），不能按签收或交邮登记期限；如构成依法留置或退回视为送达，请核实法律文书后手工补录`
    );
  }

  const parsedPurpose = parseSms(express.purpose ?? "");
  const procedureId = await resolveEventProcedure(tx, express.matterId, parsedPurpose.caseNumbers, input.procedureId);

  const isOutbound = express.direction === "OUTBOUND";
  if (isOutbound && (input.ruleIds?.length ?? 0) > 0) {
    throw new ActionError("寄出快递属于我方提交事件，不生成对己方起算的期限草稿；请仅登记提交事实后用于关联办结期限");
  }

  const kind = isOutbound
    ? ("OUR_SUBMISSION" as const)
    : input.kind === "PARTY_DELIVERY"
      ? ("PARTY_DELIVERY" as const)
      : ("INSTITUTION_SERVICE" as const);

  const signedAt = isOutbound ? null : (input.signedAt ?? clue.signedAt);
  const submittedAt = isOutbound ? (input.submittedAt ?? clue.submittedAt) : null;
  const servedDate = isOutbound ? null : (input.servedDate ?? null);
  const clueUsed = !isOutbound && !servedDate && Boolean(signedAt);

  if (isOutbound && !submittedAt) {
    throw new ActionError("该寄出快递尚无揽收轨迹时间，请先刷新物流或手工填写交邮时间");
  }
  if (!isOutbound && !servedDate && !signedAt) {
    throw new ActionError("该收到快递尚无签收轨迹时间，请先刷新物流或填写送达日 / 签收时间");
  }

  const meta: ServiceEventMeta = {
    subject: input.subject,
    method: "POSTAL",
    docType: input.docType,
    source: {
      type: "EXPRESS",
      expressId: express.id,
      trackingNo: express.trackingNo,
      receiptRef: (input.receiptRef?.trim() || express.trackingNo).slice(0, 200),
      documentId: input.documentId ?? null,
      signedBy: (input.signedBy?.trim() || clue.signedBy) ?? null,
      traceTime: clue.traceTime,
      tracesSnapshot: clue.tracesSnapshot.length ? clue.tracesSnapshot : null
    },
    notes: (input.notes?.trim() || express.purpose || null),
    verification: {
      status: "UNVERIFIED",
      note: isOutbound
        ? "快递揽收轨迹快照已记录，请核对交邮回执"
        : "快递签收时间仅作线索，请对照送达回证核实实际送达日与签收人身份"
    },
    procedureNote: input.procedureNote ?? null,
    version: 1,
    versions: [],
    voided: null
  };

  const sourceKey = buildExpressSourceKey(express.id, {
    procedureId,
    kind,
    docType: input.docType,
    subject: input.subject
  });

  const res = await registerServiceEventTx(
    tx,
    actor,
    {
      procedureId,
      kind,
      servedDate,
      signedAt,
      submittedAt,
      meta,
      ruleIds: isOutbound ? [] : (input.ruleIds ?? []),
      resolution:input.resolution, sourceKey
    },
    parseEventMetaOrNull
  );

  const warnings = [...res.warnings];
  if (!res.duplicated && clueUsed) {
    warnings.unshift("快递签收时间仅作线索，请对照送达回证核实实际送达日与签收人身份后再确认期限");
  }
  return { ...res, warnings, clueUsed };
}

export async function previewExpressCandidatesTx(
  db: Db,
  input: {
    expressId: string;
    procedureId?: string;
    kind?: "INSTITUTION_SERVICE" | "PARTY_DELIVERY" | "OUR_SUBMISSION";
    docType: ServiceEventDocType;
    subject: ServiceEventSubject;
    servedDate?: string | null;
    signedAt?: Date | null;
  }
) {
  const express = await db.expressTracking.findUnique({
    where: { id: input.expressId },
    select: { id: true, matterId: true, direction: true, purpose: true, recipient: true, lastState: true, tracesJson: true }
  });
  if (!express) throw new ActionError("快递记录不存在");
  if (!express.matterId) throw new ActionError("请先将快递记录关联案件");
  const clue = extractExpressClue({
    direction: express.direction,
    lastState: express.lastState,
    tracesJson: express.tracesJson,
    recipient: express.recipient
  });
  const parsedPurpose = parseSms(express.purpose ?? "");
  const procedureId = await resolveEventProcedure(db, express.matterId, parsedPurpose.caseNumbers, input.procedureId);
  const kind =
    express.direction === "OUTBOUND"
      ? "OUR_SUBMISSION"
      : input.kind === "PARTY_DELIVERY"
        ? "PARTY_DELIVERY"
        : "INSTITUTION_SERVICE";
  const preview = await previewCandidatesData(db, {
    procedureId,
    kind,
    docType: input.docType,
    subject: input.subject,
    servedDate: input.servedDate ?? null,
    signedAt: express.direction === "OUTBOUND" ? null : (input.signedAt ?? clue.signedAt)
  });
  return {
    ...preview,
    procedureId,
    clue: {
      returned: clue.returned,
      returnReason: clue.returnReason,
      traceTime: clue.traceTime,
      signedBy: clue.signedBy,
      signedAt: clue.signedAt?.toISOString() ?? null,
      submittedAt: clue.submittedAt?.toISOString() ?? null
    }
  };
}

export async function assertExpressNotLinkedToServiceEvent(db: Db, expressId: string, matterId: string | null): Promise<void> {
  if (!matterId) return;
  const rows = await db.serviceEvent.findMany({
    where: { procedure: { matterId } },
    select: { id: true, meta: true }
  });
  for (const row of rows) {
    const meta = parseServiceEventMeta(row.meta, parseEventMetaOrNull);
    if (meta.source.type === "EXPRESS" && meta.source.expressId === expressId) {
      throw new ActionError("该快递记录已关联文书送达台账，不能删除，请保留物流凭证");
    }
  }
}

export { flagExpressReturnedEventsTx };
