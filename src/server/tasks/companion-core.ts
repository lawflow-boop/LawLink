/**
 * 第4步（阶段三）：节点行政配套待办生成与分岗位核验关闭（内部模块，非 Server Action）。
 *
 * 铁律（设计稿「回执台账与期限」）：
 * - 勾选才建待办，系统绝不自动发起审批、绝不自动记账；
 * - 续封配套待办直接沿用保全到期日（PreservationProperty.expiryDate），不建镜像 Deadline；
 * - 用章人回填（SEAL_BACKFILL）、财务核付款（FINANCE_PAYMENT）、经办核回执（HANDLER_RECEIPT）后各自关闭。
 */
import { recordProof } from "./companion-links";
import { wrongPurpose, unsuitableReceipt } from "@/lib/service-events/companion-evidence";
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { canApproveItem } from "@/lib/approvals/service";
import { isUnifiedApprovalEnabled } from "@/lib/approvals/engine";
import { canUserStampSealUnified } from "@/server/approvals/runtime";
import { financeRoleAssociatesAnyMatter, matterAssociationFilter } from "@/lib/permissions";
import { hasCustomPermission, type RoleGrant } from "@/lib/roles/catalog";
import { PROPERTY_TYPE_CN } from "@/lib/preservation-defaults";
import { serviceEventMetaSchema } from "@/lib/service-events/vocab";
import {
  companionItemByCode,
  companionItemsForDeadline,
  companionItemsForPreservation,
  formatCompanionDescription,
  parseCompanionMarker,
  type CompanionItemCode,
  type CompanionSourceType,
} from "@/lib/service-events/companion-checklist";
import { lockCompanionSource } from "./companion-dates";
import { auditTx } from "@/server/audit";
import { recordTimelineEvent } from "@/server/timeline/record";
import { changeWorkTx, readWorkRows, responsibilityReady } from "@/server/reminders/responsibility";

type Db = Prisma.TransactionClient;

export type CompanionActor = {
  id: string;
  role: string;
  rolePermissions?: RoleGrant[];
};

export type CreateCompanionTasksInput = {
  sourceType: CompanionSourceType;
  sourceId: string;
  itemCodes: CompanionItemCode[];
  assigneeId?: string | null;
};

export async function createCompanionTasksTx(
  tx: Db,
  actor: CompanionActor,
  input: CreateCompanionTasksInput,
): Promise<{ matterId: string; createdIds: string[]; skippedCodes: CompanionItemCode[]; dueAt: Date }> {
  const uniqueCodes = [...new Set(input.itemCodes)];
  if (!uniqueCodes.length) throw new ActionError("请先勾选需要生成的配套待办事项");

  // 在查重前串行化同一来源的创建、改期和重开，锁随本事务释放。
  await lockCompanionSource(tx, input.sourceType, input.sourceId);
  let matterId: string;
  let dueAt: Date;
  let sourceTitle: string;
  let allowedCodes: Set<CompanionItemCode>;

  if (input.sourceType === "DEADLINE") {
    const deadline = await tx.deadline.findUnique({
      where: { id: input.sourceId },
      select: {
        id: true,
        title: true,
        category: true,
        dueAt: true,
        completed: true,
        procedure: { select: { matterId: true } },
      },
    });
    if (!deadline) throw new ActionError("期限不存在");
    if (deadline.completed) throw new ActionError("该期限已处置，无需再生成配套待办");
    matterId = deadline.procedure.matterId;
    dueAt = deadline.dueAt;
    sourceTitle = deadline.title;
    allowedCodes = new Set(companionItemsForDeadline(deadline.category).map((x) => x.code));
  } else {
    const prop = await tx.preservationProperty.findUnique({
      where: { id: input.sourceId },
      select: {
        id: true,
        propertyType: true,
        propertyDetail: true,
        expiryDate: true,
        status: true,
        target: { select: { name: true, case: { select: { matterId: true } } } },
      },
    });
    if (!prop) throw new ActionError("保全财产记录不存在");
    if (!prop.target.case.matterId) throw new ActionError("该保全尚未关联案件，请先关联案件后再生成配套待办");
    if (prop.status === "LIFTED") throw new ActionError("该保全已解除，无需生成续封待办");
    matterId = prop.target.case.matterId;
    // 续封沿用保全到期日，不另建镜像期限
    dueAt = prop.expiryDate;
    sourceTitle = `续封（${prop.target.name}·${prop.propertyDetail?.trim() || PROPERTY_TYPE_CN[prop.propertyType]}）`;
    allowedCodes = new Set(companionItemsForPreservation().map((x) => x.code));
  }

  for (const code of uniqueCodes) {
    if (!allowedCodes.has(code)) {
      throw new ActionError(`所选配套事项（${code}）不适用于当前节点类型`);
    }
  }

  // 同节点同项未办结待办不重复生成
  const existingOpen = await tx.task.findMany({
    where: { matterId, completed: false },
    select: { id: true, description: true },
  });
  const openCodeSet = new Set<CompanionItemCode>();
  for (const row of existingOpen) {
    const marker = parseCompanionMarker(row.description);
    if (
      marker &&
      !marker.previousRound &&
      marker.sourceType === input.sourceType &&
      marker.sourceId === input.sourceId
    ) {
      openCodeSet.add(marker.code);
    }
  }

  if (input.assigneeId && input.assigneeId !== actor.id) {
    const member = await tx.matter.count({
      where: { id: matterId, ...matterAssociationFilter(input.assigneeId) },
    });
    if (!member) throw new ActionError("手续负责人须为本案成员");
  }
  const createdIds: string[] = [];
  const skippedCodes: CompanionItemCode[] = [];
  for (const code of uniqueCodes) {
    if (openCodeSet.has(code)) {
      skippedCodes.push(code);
      continue;
    }
    const def = companionItemByCode(code)!;
    const title = `${def.label}（${sourceTitle}）`.slice(0, 200);
    const description = formatCompanionDescription({
      code: def.code,
      gate: def.gate,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      guide: def.guide,
    });
    const created = await tx.task.create({
      data: {
        matterId,
        title,
        description,
        assigneeId: input.assigneeId || actor.id,
        dueAt,
        priority: 1,
      },
      select: { id: true },
    });
    createdIds.push(created.id);
    await recordTimelineEvent(tx, {
      matterId,
      eventType: "TASK_ADDED",
      title: `勾选生成配套待办：${def.label}`,
      occurredAt: new Date(),
      refType: "Task",
      refId: created.id,
    });
    await auditTx(tx, {
      userId: actor.id,
      action: "TASK_COMPANION_CREATE",
      targetType: "Task",
      targetId: created.id,
      detail: {
        matterId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        code: def.code,
        gate: def.gate,
        dueAt: dueAt.toISOString(),
      },
    });
  }

  return { matterId, createdIds, skippedCodes, dueAt };
}

export type CloseCompanionTaskInput = {
  taskId: string;
  /** 用章回填：已盖章回填的 SealRequest.id */
  sealRequestId?: string | null;
  /** 财务核付款：案件支出 FeeEntry.id / 已实付 Reimbursement.id / 法院缴费凭证号 */
  feeEntryId?: string | null;
  reimbursementId?: string | null;
  paymentRef?: string | null;
  /** 经办核回执：我方提交 ServiceEvent.id / 案件材料 Document.id / 回执编号 */
  serviceEventId?: string | null;
  documentId?: string | null;
  receiptRef?: string | null;
  payer?: string;
  paidDay?: string;
  amount?: string;
  expectedMatterId?: string;
  expectedDeadlineId?: string;
  eventVersion?: number;
  reuseConfirmed?: boolean;
  note?: string | null;
};

/**
 * 分岗位核验关闭配套待办：
 * - SEAL_BACKFILL：用章人（该用章单盖章回填人或具 SEAL_STAMP 权限者）核对已回填盖章件后关闭；
 * - FINANCE_PAYMENT：财务岗位（FINANCE 或具全所 finance.write/finance.confirm）核对实际付款或缴费凭证后关闭；
 * - HANDLER_RECEIPT：案件经办核对提交事件、在卷回执材料或回执编号后关闭。
 * 全程不自动创建审批单、不自动写入财务流水。
 */
export async function closeCompanionTaskTx(
  tx: Db,
  actor: CompanionActor,
  input: CloseCompanionTaskInput,
): Promise<{ matterId: string; gate: string }> {
  const task = await tx.task.findUnique({
    where: { id: input.taskId },
    select: {
      id: true,
      matterId: true,
      title: true,
      description: true,
      completed: true,
      matter: { select: { deletedAt: true, status: true } },
    },
  });
  if (!task || task.matter?.deletedAt) throw new ActionError("待办事项不存在");

  const marker = parseCompanionMarker(task.description);
  if (!marker) throw new ActionError("该事项不是节点行政配套待办，请使用常规办结入口");

  if (task.completed) throw new ActionError("该配套待办已关闭");
  const origin =
    marker.sourceType === "DEADLINE"
      ? await tx.deadline.findUnique({
          where: { id: marker.sourceId },
          select: { procedureId: true, procedure: { select: { matterId: true } } },
        })
      : null;
  if (marker.sourceType === "DEADLINE" && origin?.procedure.matterId !== task.matterId)
    throw new ActionError("来源期限与案件不一致");
  if (
    marker.sourceType === "PRESERVATION_PROPERTY" &&
    !(await tx.preservationProperty.count({
      where: { id: marker.sourceId, target: { case: { matterId: task.matterId } } },
    }))
  )
    throw new ActionError("原保全记录不可用，请先复核手续");
  const different = (id?: string | null) => !!origin && !!id && origin.procedureId !== id;
  if (input.expectedMatterId && input.expectedMatterId !== task.matterId)
    throw new ActionError("手续与当前案件不一致");
  if (
    input.expectedDeadlineId &&
    (marker.gate !== "HANDLER_RECEIPT" ||
      marker.sourceType !== "DEADLINE" ||
      marker.sourceId !== input.expectedDeadlineId)
  )
    throw new ActionError("请核对提交期限和回执手续");
  let relatedEntry: string | null = null;
  let verifiedEvidence: Record<string, unknown>;

  if (marker.gate === "SEAL_BACKFILL") {
    const sealId = input.sealRequestId?.trim();
    if (!sealId) throw new ActionError("用章配套待办须关联已完成盖章回填的用章申请单");
    const seal = await tx.sealRequest.findUnique({
      where: { id: sealId },
      select: {
        id: true,
        code: true,
        documentTitle: true,
        purpose: true,
        sealDocTypeLabel: true,
        draftDoc: { select: { procedureId: true } },
        stampedDoc: {
          select: { procedureId: true, deletedAt: true, isLatest: true, version: true, sha256: true },
        },
        matterId: true,
        status: true,
        stampedDocId: true,
        stampedById: true,
        requestedById: true,
        sealType: true,
        sealTypes: true,
        sealDocTypeId: true,
        approvalRequestId: true,
        matter: { select: { category: true } },
      },
    });
    if (!seal || seal.matterId !== task.matterId) throw new ActionError("用章申请单不存在或不属于本案");
    if (seal.status !== "STAMPED" || !seal.stampedDocId) {
      throw new ActionError("该用章申请尚未完成盖章扫描件回填，请先由用章人回填后再关闭");
    }
    const isStamper =
      seal.stampedById === actor.id ||
      (Boolean(seal.approvalRequestId || seal.sealDocTypeId) &&
      (await isUnifiedApprovalEnabled("SEAL_STAMP", tx))
        ? await canUserStampSealUnified(actor.id, seal, tx)
        : await canApproveItem(actor.id, "SEAL_STAMP", seal.id, tx));
    if (!isStamper) {
      throw new ActionError("用章配套待办须由用章回填人或具盖章回填权限的人员关闭");
    }
    const sealTypes = seal.sealTypes?.length ? seal.sealTypes : [seal.sealType];
    if (
      !seal.stampedDoc ||
      seal.stampedDoc.deletedAt ||
      !seal.stampedDoc.isLatest ||
      different(seal.draftDoc.procedureId) ||
      different(seal.stampedDoc.procedureId) ||
      sealTypes.some((t) => t === "CONTRACT_SEAL" || t === "FINANCE_SEAL") ||
      wrongPurpose(marker.code, [seal.documentTitle, seal.sealDocTypeLabel, seal.purpose].join(" "))
    )
      throw new ActionError("用章用途、程序或回填版本不符，请选择本次手续对应的盖章件");
    verifiedEvidence = {
      version: seal.stampedDoc.version,
      sha256: seal.stampedDoc.sha256,
      sealRequestId: seal.id,
      sealCode: seal.code,
      stampedDocId: seal.stampedDocId,
    };
  } else if (marker.gate === "FINANCE_PAYMENT") {
    if (!financeRoleAssociatesAnyMatter(actor)) {
      throw new ActionError("费用配套待办须由财务人员核实实际付款后关闭");
    }
    const feeEntryId = input.feeEntryId?.trim();
    const reimbursementId = input.reimbursementId?.trim();
    const paymentRef = input.paymentRef?.trim();
    if (!feeEntryId && !reimbursementId && !paymentRef) {
      throw new ActionError("请提供本案支出流水、已实付报销单或法院缴费回执编号后再关闭");
    }
    if (feeEntryId && reimbursementId) throw new ActionError("请只选择一份付款依据");
    let paymentFacts: Record<string, unknown> = {
      payer: input.payer,
      paidDay: input.paidDay,
      amount: input.amount,
    };
    if (feeEntryId) {
      const fee = await tx.feeEntry.findUnique({
        where: { id: feeEntryId },
        select: {
          id: true,
          matterId: true,
          type: true,
          note: true,
          revision: true,
          occurredAt: true,
          amount: true,
          expenseEffects: { take: 1, select: { id: true } },
          reimbursement: { select: { status: true, reversedAt: true, paidAt: true } },
        },
      });
      if (fee?.matterId !== task.matterId) throw new ActionError("支出记录不存在或不属于本案");
      if (fee) paymentFacts = { revision: fee.revision, occurredAt: fee.occurredAt, amount: fee.amount };
      if (
        fee?.expenseEffects.length ||
        (fee?.reimbursement &&
          (fee.reimbursement.status !== "POSTED" || fee.reimbursement.reversedAt || !fee.reimbursement.paidAt))
      )
        throw new ActionError("支出已冲销或未有效实付，请更换凭证");
      if (fee && wrongPurpose(marker.code, fee.note ?? "")) throw new ActionError("支出用途与缴费手续不匹配");
      if (!fee || fee.matterId !== task.matterId || fee.type !== "COST") {
        throw new ActionError("关联的费用支出记录不存在、不属于本案或非案件成本支出");
      }
    }
    if (reimbursementId) {
      const reimb = await tx.reimbursement.findUnique({
        where: { id: reimbursementId },
        select: {
          id: true,
          matterId: true,
          status: true,
          reversedAt: true,
          paidAt: true,
          note: true,
          amount: true,
          category: true,
          feeEntryId: true,
          feeEntry: { select: { expenseEffects: { take: 1, select: { id: true } } } },
        },
      });
      if (reimb?.matterId !== task.matterId)
        throw new ActionError("关联的报销单不存在、不属于本案或尚未实际付款");
      if (
        reimb &&
        (reimb.feeEntry?.expenseEffects.length || wrongPurpose(marker.code, reimb.category + " " + reimb.note))
      )
        throw new ActionError("报销已冲销或用途与本次缴费不符");
      if (reimb) paymentFacts = { paidAt: reimb.paidAt, amount: reimb.amount };
      relatedEntry = reimb?.feeEntryId ?? null;
      if (
        !reimb ||
        reimb.matterId !== task.matterId ||
        reimb.status !== "POSTED" ||
        !reimb.paidAt ||
        reimb.reversedAt
      ) {
        throw new ActionError("关联的报销单不存在、不属于本案或尚未实际付款");
      }
    }
    verifiedEvidence = {
      ...paymentFacts,
      feeEntryId: feeEntryId ?? null,
      reimbursementId: reimbursementId ?? null,
      paymentRef: paymentRef ?? null,
    };
  } else {
    // HANDLER_RECEIPT：须本案经办 + schedule.write
    if (!hasCustomPermission(actor, "schedule.write")) {
      throw new ActionError("无日程维护权限");
    }
    const isHandler = await tx.matter.count({
      where: { id: task.matterId, deletedAt: null, ...matterAssociationFilter(actor.id) },
    });
    if (!isHandler) throw new ActionError("回执配套待办须由本案经办核对回执后关闭");

    const eventId = input.serviceEventId?.trim();
    const docId = input.documentId?.trim();
    const receiptRef = input.receiptRef?.trim();
    if (!eventId && !docId && !receiptRef) {
      throw new ActionError("请提供我方提交事件、在卷回执材料或回执/交邮编号后再关闭");
    }
    let receiptFacts: Record<string, unknown> = {};
    if(eventId&&docId)throw new ActionError("请只选一个提交来源");
    if (eventId) {
      const ev = await tx.serviceEvent.findUnique({
        where: { id: eventId },
        select: {
          id: true,
          kind: true,
          procedureId: true,
          submittedAt: true,
          meta: true,
          procedure: { select: { matterId: true } },
        },
      });
      if (!ev || ev.procedure.matterId !== task.matterId || ev.kind !== "OUR_SUBMISSION") {
        throw new ActionError("关联的我方提交事件不存在或不属于本案");
      }
      if (different(ev.procedureId)) throw new ActionError("提交事件不属于本程序");
      const parsed = serviceEventMetaSchema.safeParse(ev.meta);
      if (!parsed.success || parsed.data.voided) throw new ActionError("关联的提交事件已作废");
      if (input.eventVersion && input.eventVersion !== parsed.data.version)
        throw new ActionError("提交记录已变化，请重新核对");
      if (parsed.data.verification.status === "NEEDS_CHECK") throw new ActionError("提交或退件情况待复核");
      if (parsed.data.source.documentId) {
        const attachment = await tx.document.findFirst({
          where: {
            id: parsed.data.source.documentId,
            matterId: task.matterId,
            isLatest: true,
            deletedAt: null,
          },
        });
        if (!attachment || different(attachment.procedureId) || unsuitableReceipt(attachment))
          throw new ActionError("回执附件已变化或不属于本程序");
      }
      receiptFacts = {
        version: parsed.data.version,
        procedureId: ev.procedureId,
        submittedAt: ev.submittedAt,
        eventFileId: parsed.data.source.documentId,
        method: parsed.data.method,
        submittedRef:parsed.data.source.receiptRef||parsed.data.source.trackingNo||null,
      };
      if (
        !ev.submittedAt ||
        (!parsed.data.source.receiptRef?.trim() &&
          !parsed.data.source.trackingNo?.trim() &&
          !parsed.data.source.documentId)
      ) {
        throw new ActionError("关联的提交事件尚缺提交时间或交邮/回执凭证");
      }
    }
    if (docId) {
      if (!hasCustomPermission(actor, "documents.read")) throw new ActionError("无案件材料查看权限");
      const doc = await tx.document.findFirst({
        where: { id: docId, matterId: task.matterId, deletedAt: null },
        select: {
          id: true,
          version: true,
          sha256: true,
          name: true,
          category: true,
          procedureId: true,
          status: true,
          isLatest: true,
          sealAsDraft: { select: { id: true } },sealAsStamped:{select:{id:true}},
        },
      });
      if (doc) receiptFacts = { ...receiptFacts, docVersion: doc.version, sha256: doc.sha256 };
      if (doc && (different(doc.procedureId) || doc.sealAsDraft || doc.sealAsStamped || unsuitableReceipt(doc)))
        throw new ActionError("请核对回执所属程序、文件类型和版本");
      if (!doc) throw new ActionError("关联的回执材料不存在或不属于本案");
    }
    verifiedEvidence = {
      ...receiptFacts,
      serviceEventId: eventId ?? null,
      documentId: docId ?? null,
      receiptRef: receiptRef || receiptFacts.submittedRef || null,
    };
  }

  if (task.matter?.status === "ARCHIVED") throw new ActionError("案件已归档，禁止修改");
  const fields = Object.entries({
    ...verifiedEvidence,
    ...(relatedEntry ? { feeEntryId: relatedEntry } : {}),
  }).filter(
    ([k, v]) =>
      v &&
      [
        "feeEntryId",
        "reimbursementId",
        "paymentRef",
        "receiptRef",
        "sealRequestId",
        "stampedDocId",
        "serviceEventId",
        "documentId",
        "eventFileId",
      ].includes(k),
  );
  const used = await tx.auditLog.findFirst({
    where: {
      action: "TASK_COMPANION_CLOSE",
      targetId: { not: task.id },
      AND: [
        { detail: { path: ["matterId"], equals: task.matterId } },
        { OR: fields.map(([k, v]) => ({ detail: { path: [k], equals: String(v) } })) },
      ],
    },
    select: { id: true },
  });
  if (used && (!input.reuseConfirmed || !input.note?.trim()))
    throw new ActionError("该凭证已用于其他手续，请确认共用并说明原因");
  const reason = `核验关闭配套待办（${marker.code}）${input.note?.trim() ? `：${input.note.trim()}` : ""}`;
  if (await responsibilityReady(tx)) {
    const w = (await readWorkRows(tx)).find((r) => r.kind === "Task" && r.targetId === task.id);
    if (w && w.state === "OPEN") {
      // SEAL_BACKFILL / FINANCE_PAYMENT 的操作人可能不是案件成员（如专职财务或印章管理员），
      // 直接更新责任行与任务行完成状态并记审计；经办人本人走 changeWorkTx 同口径。
      const isAssociated = await tx.matter.count({
        where: { id: task.matterId, deletedAt: null, ...matterAssociationFilter(actor.id) },
      });
      if (isAssociated && hasCustomPermission(actor, "schedule.write")) {
        await changeWorkTx(
          tx,
          actor.id,
          { id: w.id, revision: w.revision, action: "COMPLETE", reason },
          { allowCompanionComplete: true },
        );
      } else {
        const now = new Date();
        await tx.$executeRaw`UPDATE "WorkResponsibility" SET state='DONE'::"WorkItemState","proposedAssigneeId"=NULL,reason=${reason},"closedAt"=${now},revision=revision+1 WHERE id=${w.id}`;
        await tx.notification.updateMany({
          where: {
            refType: "WorkResponsibility",
            refId: w.id,
            read: false,
            OR: [{ title: { in: ["事项待承接", "新事项待承接"] } }, { id: { startsWith: "workreminder_" } }],
          },
          data: { read: true, readAt: now, title: "配套手续已核验", content: "原办理提醒已失效" },
        });
        await tx.task.update({ where: { id: task.id }, data: { completed: true, completedAt: now } });
      }
    } else {
      await tx.task.update({ where: { id: task.id }, data: { completed: true, completedAt: new Date() } });
    }
  } else {
    await tx.task.update({ where: { id: task.id }, data: { completed: true, completedAt: new Date() } });
  }

  await recordProof(tx, actor.id, task, {
    ...verifiedEvidence,
    ...(relatedEntry ? { feeEntryId: relatedEntry } : {}),
    reason: input.note,
    shared: !!used,
  });
  await tx.notification.updateMany({
    where: {
      refType: "Task",
      refId: task.id,
      read: false,
      title: {
        in: [
          "关联凭证变化，请复核",
          "请复核关联手续",
          "配套手续已随节点改期",
          "节点改期，请复核另定的手续日期",
        ],
      },
    },
    data: { read: true, readAt: new Date() },
  });
  await auditTx(tx, {
    userId: actor.id,
    action: "TASK_COMPANION_CLOSE",
    targetType: "Task",
    targetId: task.id,
    detail: {
      matterId: task.matterId,
      code: marker.code,
      gate: marker.gate,
      sourceType: marker.sourceType,
      sourceId: marker.sourceId,
      note: input.note?.trim() || null,
      reuseConfirmed: !!used,
      ...verifiedEvidence,
      ...(relatedEntry ? { feeEntryId: relatedEntry } : {}),
    },
  });

  return { matterId: task.matterId, gate: marker.gate };
}
