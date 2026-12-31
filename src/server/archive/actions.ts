"use server";
import { verifyForms } from "./admin-forms";
import { shDayKey } from "@/lib/ui/sh-time";
import { draftAccess,restoreDraft,writeDraft } from "./drafts";
import { draftSaveSchema } from "./schemas";
import {assertClosureReady,closureReady} from "./closure";
import {buildArchiveManifest} from "./export";
import {hasCustomPermission, scopeFor} from "@/lib/roles/catalog";
import { roleMutation, checkRoleMutation, resolveRoleUser } from "@/lib/roles/service";

import { approvalTransaction, approvalAudit, assertApprovalItem, requireApprovalRoute } from "@/lib/approvals/service";
import { canUserActOnApprovalRequest, isUnifiedApprovalEnabled, resolveApprovalPlan } from "@/lib/approvals/engine";
import { createApprovalRequestTx, decideApprovalStepTx, notifyApprovalUsersTx } from "@/server/approvals/runtime";


import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { notifyRoleApprovers } from "@/server/notifications/approval";
import { createNotification } from "@/server/notifications/create";
import { procedureTypeLabel } from "@/lib/enums";
import { canReadDocument } from "@/lib/approvals/documents";
import { taggedAssignments, type ArchiveFile } from "@/lib/archive/matching";
import { restoreArchiveSelection } from "@/lib/archive/preparation";
import { submissionChecklist } from "@/lib/archive/checklists";
import {
  ARCHIVE_MANUAL_CHECKS,
  ARCHIVE_SNAPSHOT_VERSION,
  assertArchiveApprovalReady,
  parseArchiveSnapshot,
  type ArchiveReviewSnapshot
} from "@/lib/archive/snapshot";
import { archiveGapCounts,archiveHistory, validateSupplement, supplementChecks } from "@/lib/archive/supplement";
import { nextArchiveNo } from "@/lib/archive/archive-no";
import { assertMatterWritable, isArchiveFolderName } from "@/lib/archive/guard";
import { assertCanLeadMatter, matterExportFilter, matterReadVisibilityFilter } from "@/lib/permissions";
import { archiveTemplateIssue, renderArchiveCover, renderArchiveCatalog } from "./render";
import { buildArchiveCatalog } from "./catalog";
import { archiveApproveSchema, archivePreviewSchema, archiveSubmitSchema, type ArchiveApproveInput, type ArchiveSubmitInput, CLOSED_REASON_CN } from "./schemas";
import { getArchivePolicy } from "./policy";
import { createArchiveDocumentSnapshots, verifyArchivePolicySource, verifyArchiveSnapshotDocuments } from "./verification";
import { matterHref } from "@/lib/matters/route";
import { revalidateMatter } from "@/server/matters/route";
import { recordTimelineEvent } from "@/server/timeline/record";
import { ActionError } from "@/lib/action-error";

async function approvedHistory(matterId:string) {
  const records = await prisma.archiveRecord.findMany({
    where:{matterId,status:"APPROVED"}, orderBy:[{archivedAt:"asc"},{id:"asc"}],
    select:{id:true,archiveNo:true,supplementOfId:true,checklistJson:true,summary:true,closedReason:true,completedAt:true,judgmentSummary:true}
  });
  return { ...archiveHistory(records), root:records.find(r=>!r.supplementOfId)! };
}

/** 只读预览，不占用归档号或创建封皮、目录。送审必须重算同一份目录。 */
export async function previewArchiveCatalog(input: ReturnType<typeof archivePreviewSchema.parse>) {
  const session = await requireSession("archive.submit");
  const { matterId, assignments, order, supplement, fields } = archivePreviewSchema.parse(input);
  await assertCanLeadMatter(session.user.id, matterId, "仅案件主办/协办可以预览归档目录");
  const matter = await prisma.matter.findFirst({
    where: { id: matterId, deletedAt: null }, select: { category: true, status: true }
  });
  if (!matter || !["CLOSED", "ARCHIVED"].includes(matter.status)) throw new ActionError("请先完成结案");
  if (matter.status === "ARCHIVED" && scopeFor(session.user, "archive.supplement") !== "OWN") {
    throw new ActionError("补充归档须独立授权");
  }
  const policy = await getArchivePolicy();
  if (!policy.configured || !policy.sourceFileSha256) throw new ActionError("请先配置归档制度");
  const { rows, fingerprint, documents } = await buildArchiveCatalog({
    matterId, category: matter.category, userId: session.user.id, assignments, order, supplement, facts:fields,
    policyHash: policy.sourceFileSha256, policyVersion: policy.version
  });
  if (matter.status==="ARCHIVED") validateSupplement(await approvedHistory(matterId),supplement,documents);
  if (matter.status==="CLOSED") {
    if(!fields)throw new ActionError("请重新核对结案信息");
    await verifyForms(prisma,{matterId,...fields},order,assignments);
  }
  return { rows, fingerprint };
}

export async function archiveMatter(input: ArchiveSubmitInput) {
  const session = await requireSession("archive.submit");
  const data = archiveSubmitSchema.parse(input);

  const initial=await prisma.matter.findUniqueOrThrow({where:{id:data.matterId},select:{status:true}});
  const supplement=initial.status==='ARCHIVED';
  if(supplement){if(scopeFor(session.user,'archive.supplement')!=='OWN')throw new ActionError('补充归档须独立授权');}
  else await assertMatterWritable(data.matterId);
  await assertCanLeadMatter(session.user.id, data.matterId, "仅案件主办/协办可以提交归档申请");

  const matter = await prisma.matter.findUnique({
    where: { id: data.matterId },
    select: { id: true, closedAt:true, status: true, category: true, internalCode: true, title: true }
  });
  if (!matter) throw new ActionError("案件不存在");
  if (!supplement && matter.status !== "CLOSED") throw new ActionError("请先结案并提交结案证明，再申请归档");
  const unified = await isUnifiedApprovalEnabled("ARCHIVE_APPROVE");
  if (unified) {
    await resolveApprovalPlan(prisma, {
      requesterId: session.user.id,
      matterId: matter.id,
      items: [{ key: "archive", action: "ARCHIVE_APPROVE", label: "归档审批", matterCategory: matter.category }]
    });
  } else {
    await requireApprovalRoute({ action: "ARCHIVE_APPROVE", category: matter.category, requesterId: session.user.id });
  }
  const history = supplement ? await approvedHistory(matter.id) : null;
  const parent = history?.root;
  if (parent) {
    if (!parent.completedAt || !parent.closedReason) throw new ActionError("原卷缺少结案日期");
    const original=parseArchiveSnapshot(parent.checklistJson);
    Object.assign(data,{reasonDetail:original?.reasonDetail??"",originals:original?.originals??"",summary:parent.summary,completedAt:parent.completedAt,closedReason:parent.closedReason,judgmentSummary:parent.judgmentSummary});
  } else if (data.supplement) throw new ActionError("本案尚未归档");
  if (!supplement && (!matter.closedAt || shDayKey(matter.closedAt)!==shDayKey(data.completedAt))) throw new ActionError("请核对案件实际结案日期");
  if(!data.summary.trim())throw new ActionError("结案小结必填");
  if(data.closedReason!=="OTHER")data.reasonDetail="";
  await assertClosureReady(prisma,matter.id,undefined,{supplement});

  const pending = await prisma.archiveRecord.findFirst({
    where: { matterId: matter.id, status: "PENDING_REVIEW" },
    select: { archiveNo: true }
  });
  if (pending) throw new ActionError(`本案已有待审归档申请 ${pending.archiveNo}，请先完成该申请`);

  const policy = await getArchivePolicy();
  if (!policy.configured || !policy.sourceFileId || !policy.sourceFileName || !policy.sourceFileSha256) {
    throw new ActionError("律所尚未配置可核验的归档制度，请管理员先在“管理后台—归档制度”完成配置");
  }

  const checklist = submissionChecklist(matter.category,supplement);
  const submittedItems = checklist.items.filter((item) => !item.autoGenerated && (!supplement || data.checklistItems[item.id]?.documentIds.length)).map((item) => {
    const submitted = data.checklistItems[item.id] ?? {
      status: "MISSING" as const,
      documentIds: [],
      note: ""
    };
    const documentIds = [...new Set(submitted.documentIds)];
    if (submitted.status === "ATTACHED" && documentIds.length === 0) {
      throw new ActionError(`“${item.label}”标记为已有材料，但没有关联实际文件`);
    }
    if (submitted.status !== "ATTACHED" && documentIds.length > 0) {
      throw new ActionError(`“${item.label}”已关联文件，不能同时标记为缺失或不适用`);
    }
    if (submitted.status === "NOT_APPLICABLE" && !submitted.note) {
      throw new ActionError(`请说明“${item.label}”不适用的理由`);
    }
    if (item.required && submitted.status !== "ATTACHED") {
      if (!data.forceWithMissing) throw new ActionError(`必交项“${item.label}”没有实际材料`);
      if (!submitted.note) throw new ActionError(`请逐项说明必交项“${item.label}”的缺项或不适用理由`);
    }
    return {
      id: item.id,
      label: item.label,
      required: item.required,
      autoGenerated: false,
      status: submitted.status,
      note: submitted.note,
      documentIds
    };
  });

  const manualChecks = (supplement ? supplementChecks : ARCHIVE_MANUAL_CHECKS).map((item) => {
    const submitted = data.manualChecks[item.id];
    if (!submitted?.confirmed) throw new ActionError(`请完成归档核验：“${item.label}”`);
    return { id: item.id, label: item.label, confirmed: true, note: submitted.note };
  });
  const facts={summary:data.summary,closedReason:data.closedReason,reasonDetail:data.reasonDetail,
    originals:data.originals,judgmentSummary:data.judgmentSummary??""};
  const catalog = await buildArchiveCatalog({
    facts:supplement?undefined:facts,
    matterId: matter.id, category: matter.category, userId: session.user.id,
    assignments: Object.fromEntries(submittedItems.map(item => [item.id, item.documentIds])),
    order: data.order, supplement:data.supplement, policyHash: policy.sourceFileSha256, policyVersion: policy.version
  });
  if (catalog.fingerprint !== data.catalogFingerprint) {
    throw new ActionError("材料、顺序或归档制度已变化，请重新预览目录并核对");
  }
  const fields={matterId:matter.id,...facts};
  const selected=Object.fromEntries(submittedItems.map(i=>[i.id,i.documentIds]));
  await verifyForms(prisma,fields,data.order,selected);
  const itemIdsByDocumentId = new Map(catalog.documents.map(doc => [doc.id, doc.checklistItemIds]));
  const selectedDocumentIds = data.order;
  const missingItems = submittedItems
    .filter((item) => item.required && item.status !== "ATTACHED")
    .map((item) => item.id);

  // 渲染必须在事务外（涉及文件系统 + 加密）。先渲染再事务里建记录。
  const now = new Date();
  const change = history ? validateSupplement(history,data.supplement,catalog.documents) : undefined;
  const archiveNo = parent ? parent.archiveNo+"-补"+String(1+await prisma.archiveRecord.count({where:{supplementOfId:parent.id}})).padStart(2,"0") : await nextArchiveNo(prisma, matter.category, now);

  const extras = {
    archiveNo,
    reasonDetail:data.reasonDetail,
    closedReason: data.closedReason,
    completedAt: data.completedAt,
    archivedAt: now,
    judgmentSummary: data.judgmentSummary || undefined
  };

  let coverDocId: string;
  try {
    coverDocId = await renderArchiveCover(prisma, {
      matterId: matter.id,
      userId: session.user.id,
      extras
    });
  } catch (err) {
    if (err instanceof ActionError) throw err;
    throw new ActionError("生成卷宗封皮失败，请联系管理员检查模板和存储配置。");
  }

  let catalogDocId: string;
  try {
    catalogDocId = await renderArchiveCatalog(prisma, {
      matterId: matter.id,
      userId: session.user.id,
      extras,
      entries: catalog.rows
    });
  } catch (err) {
    // 封皮已落库；目录失败时回滚封皮文档（标记软删）。律师重试可重新生成。
    await roleMutation(session.user, "archive.submit", async roleDb => roleDb.document.update({
      where: { id: coverDocId },
      data: { deletedAt: new Date() }
    })).catch(() => null);
    if (err instanceof ActionError) throw err;
    throw new ActionError("生成卷宗目录失败，请联系管理员检查模板和存储配置。");
  }

  itemIdsByDocumentId.set(coverDocId, ["archive_cover"]);
  itemIdsByDocumentId.set(catalogDocId, ["archive_catalog"]);
  const allDocumentIds = [...selectedDocumentIds, coverDocId, catalogDocId];
  let documents;
  try {
    const generated = await createArchiveDocumentSnapshots({
      matterId: matter.id, orderedDocumentIds: [coverDocId, catalogDocId], itemIdsByDocumentId
    });
    documents = [...catalog.documents, ...generated.map(doc => ({ ...doc, order: selectedDocumentIds.length + doc.order }))];
  } catch (error) {
    await roleMutation(session.user, "archive.submit", async roleDb => roleDb.document.updateMany({
      where: { id: { in: [coverDocId, catalogDocId] } },
      data: { deletedAt: new Date() }
    })).catch(() => null);
    throw error;
  }
  const previousRecord = await prisma.archiveRecord.findFirst({
    where: { matterId: matter.id, status: "REJECTED", ...(await closureReady(prisma) ? { supplementOfId: parent?.id ?? null } : {}) },
    orderBy: { archivedAt: "desc" },
    select: { id: true }
  });
  const excludedDocuments = await prisma.document.findMany({
    where: {
      matterId: matter.id,
      deletedAt: null,
      id: { notIn: allDocumentIds },
      NOT: [{ tags: { has: "卷宗封皮" } }, { tags: { has: "卷宗目录" } }]
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, size: true, folder: { select: { name: true } } }
  });
  const autoItems = checklist.items.filter((item) => item.autoGenerated).map((item) => ({
    id: item.id,
    label: item.label,
    required: item.required,
    autoGenerated: true,
    status: "AUTO_GENERATED" as const,
    note: "系统按本次送审材料生成",
    documentIds: item.id === "archive_cover" ? [coverDocId] : [catalogDocId]
  }));
  const snapshot: ArchiveReviewSnapshot = {
    reasonDetail:data.reasonDetail, originals:data.originals,
    supplement: change,
    schemaVersion: ARCHIVE_SNAPSHOT_VERSION,
    policy: {
      configured: true,
      name: policy.name,
      version: policy.version,
      effectiveAt: policy.effectiveAt,
      sourceFileId: policy.sourceFileId,
      sourceFileName: policy.sourceFileName,
      sourceFileSha256: policy.sourceFileSha256
    },
    checklist: { kind: checklist.kind, title: checklist.title, items: [...submittedItems, ...autoItems] },
    manualChecks,
    documents,
    excludedDocuments: supplement ? [] : excludedDocuments.map((document) => ({ id: document.id, name: document.name, folderName: document.folder?.name ?? null, size: document.size })),
    documentIds: allDocumentIds,
    submittedAt: now.toISOString(),
    previousRecordId: previousRecord?.id ?? null
  };
  try {
    await verifyArchivePolicySource(snapshot);
  } catch (error) {
    await prisma.document.updateMany({
      where: { id: { in: [coverDocId, catalogDocId] } },
      data: { deletedAt: new Date() }
    }).catch(() => null);
    throw error;
  }

  let submitted;
  let unifiedAssignees: string[] = [];
  try {
    submitted = await approvalTransaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "archive.submit");
    if(supplement){const actor=await tx.user.findUniqueOrThrow({where:{id:session.user.id},select:{role:true}});if(scopeFor(await resolveRoleUser(session.user.id,actor.role,tx),'archive.supplement')!=='OWN')throw new ActionError('补充归档须独立授权');}
      const current = await tx.matter.findUnique({ where: { id: matter.id, deletedAt: null }, select: { status: true,closedAt:true,category:true } });
      if(current?.category!==matter.category || current.closedAt?.getTime()!==matter.closedAt?.getTime())throw new ActionError("案件类别或结案时间已变化，请重新核对");
      if (current?.status !== (supplement ? "ARCHIVED" : "CLOSED")) throw new ActionError("案件状态已变化，请重新核对结案状态");
      const liveRows = await tx.document.findMany({
        where: { matterId: matter.id, id: { in: selectedDocumentIds }, deletedAt: null },
        select: { id: true, name: true, status: true, version: true, sha256: true, isLatest: true, category: true }
      });
      const live = new Map(liveRows.map(doc => [doc.id, doc]));
      for (const doc of catalog.documents) {
        const row = live.get(doc.id);
        if (!row || row.name !== doc.name || row.version !== doc.version || row.isLatest !== doc.isLatest ||
            row.status !== doc.workflowStatus || row.category !== doc.category || (row.sha256 && row.sha256 !== doc.sha256)) {
          throw new ActionError("目录材料已发生变化，请重新核对");
        }
      }
      const workflow=await assertClosureReady(tx,matter.id,undefined,{supplement});
      const alreadyPending = await tx.archiveRecord.findFirst({
        where: { matterId: matter.id, status: "PENDING_REVIEW" },
        select: { archiveNo: true }
      });
      if (alreadyPending) throw new ActionError(`本案已有待审归档申请 ${alreadyPending.archiveNo}`);
      if (history && await tx.archiveRecord.count({where:{matterId:matter.id,status:"APPROVED"}})!==history.summary.batches.length)
        throw new ActionError("卷宗批次已变化，请重新整理");
      await verifyForms(tx,fields,data.order,selected);
      await writeDraft(tx,session.user,matter.id,data.draftRevision,null);
      const record = await tx.archiveRecord.create({
        data: {
          matterId: matter.id,
          archiveNo,
          summary: data.summary,
          judgmentSummary: data.judgmentSummary || null,
          closedReason: data.closedReason,
          completedAt: data.completedAt,
          checklistJson: snapshot as unknown as Prisma.InputJsonValue,
          missingItems,
          coverDocId,
          catalogDocId,
          archivedBy: session.user.name ?? session.user.id,
          archivedById: session.user.id,
          status: "PENDING_REVIEW",
          reviewedById: null,
          reviewedAt: null
        }
      });
      if (unified) {
        const prevApproval = previousRecord
          ? await tx.archiveRecord.findUnique({ where: { id: previousRecord.id }, select: { approvalRequestId: true } })
          : null;
        const created = await createApprovalRequestTx(tx, {
          title: `归档审批 · ${matter.title} (${archiveNo})`,
          requesterId: session.user.id,
          matterId: matter.id,
          priorRequestId: prevApproval?.approvalRequestId ?? null,
          bizType: "ARCHIVE_RECORD",
          bizId: record.id,
          items: [{ key: "archive", action: "ARCHIVE_APPROVE", label: "归档审批", matterCategory: matter.category }]
        });
        await tx.archiveRecord.update({ where: { id: record.id }, data: { approvalRequestId: created.requestId } });
        unifiedAssignees = created.activeAssigneeIds;
      }
      if(workflow)await tx.$executeRaw`UPDATE "ArchiveRecord" SET "workflowSnapshot"=${JSON.stringify(workflow)}::jsonb,"supplementOfId"=${parent?.id??null} WHERE id=${record.id}`;
      await recordTimelineEvent(tx, {
          matterId: matter.id,
          eventType: "MATTER_ARCHIVE_REQUESTED",
          title: `归档申请已提交（${archiveNo}，待审批）`,
          content: change ? `补充归档：${change.targetLabel}。原因：${change.reason}` : `结案方式：${CLOSED_REASON_CN[data.closedReason]}。送审材料 ${documents.length} 份；${missingItems.length ? `必交缺项 ${missingItems.length} 项。` : "必交项均已关联材料。"}${data.summary}`,
          occurredAt: now
        });
      return record;
    });
  } catch (error) {
    await roleMutation(session.user, "archive.submit", async roleDb => roleDb.document.updateMany({
      where: { id: { in: [coverDocId, catalogDocId] } },
      data: { deletedAt: new Date() }
    })).catch(() => null);
    throw error;
  }

  if (unified) {
    await approvalTransaction(async (tx) => {
      await notifyApprovalUsersTx(tx, {
        userIds: unifiedAssignees,
        excludeUserId: session.user.id,
        title: "新的归档申请待审批",
        content: `${matter.title} · ${archiveNo}`,
        href: `/approvals?type=ARCHIVE_APPROVE&id=${submitted.id}`,
        refType: "ArchiveRecord",
        refId: submitted.id,
        priority: "HIGH"
      });
    });
  } else {
    await notifyRoleApprovers({ roles: ["PRINCIPAL_LAWYER"], excludeUserId: session.user.id, title: "新的归档申请待审批", content: archiveNo, href: "/approvals", refType: "ArchiveRecord", refId: submitted.id });
  }

  await audit({
    userId: session.user.id,
    action: "MATTER_ARCHIVE",
    targetType: "Matter",
    targetId: matter.id,
    detail: {
      archiveNo,
      closedReason: data.closedReason,
      missingCount: missingItems.length,
      forced: data.forceWithMissing && missingItems.length > 0,
      attachmentIds: allDocumentIds,
      policyVersion: policy.version
    }
  });

  await revalidateMatter(matter.id);
  revalidatePath("/matters");
  revalidatePath("/archive");
  revalidatePath("/approvals");
  return { ok: true, archiveNo, status: "PENDING_REVIEW" };
}

/**
 * v0.16: 管理员审批通过归档申请（PENDING_REVIEW → APPROVED）
 */
export async function approveArchiveRecord(input: ArchiveApproveInput) {
  const session = await requireSession("approval");
  const data = archiveApproveSchema.parse(input);

  const record = await prisma.archiveRecord.findUnique({
    where: { id: data.archiveId },
    select: {
      id: true,
      matterId: true,
      status: true,
      completedAt: true,
      archiveNo: true,
      coverDocId: true,
      catalogDocId: true,
      checklistJson: true,
      archivedById: true,
      approvalRequestId: true
    }
  });
  if (!record) throw new ActionError("归档记录不存在");
  if (record.approvalRequestId) {
    if (!(await canUserActOnApprovalRequest(session.user.id, record.approvalRequestId))) {
      throw new ActionError("当前未轮到你审批，或你已处理此步骤");
    }
  } else {
    await assertApprovalItem(session.user.id, "ARCHIVE_APPROVE", data.archiveId);
  }
  if (record.status !== "PENDING_REVIEW") throw new ActionError("此归档申请已审批");
  const snapshot = parseArchiveSnapshot(record.checklistJson);
  if (!snapshot) throw new ActionError("该历史归档申请没有固定实际材料，请驳回后重新提交");
  const requiredIds = assertArchiveApprovalReady({ snapshot, verificationIds: data.verificationIds, exceptionApproved: data.exceptionApproved, note: data.note });
  await verifyArchivePolicySource(snapshot);
  await verifyArchiveSnapshotDocuments(snapshot, record.matterId);

  const now = new Date();
  let finalApproved = true;
  await approvalTransaction(async (tx) => {
    if (record.approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId: record.approvalRequestId,
        userId: session.user.id,
        decision: "APPROVE",
        note: data.note
      });
      if (res.outcome === "STEP_PARTIAL" || res.outcome === "STEP_ADVANCED") {
        finalApproved = false;
        await approvalAudit(tx, session.user.id, "ARCHIVE_APPROVE", data.archiveId, {
          note: data.note?.trim() ?? "",
          stepOrder: res.stepOrder,
          pendingNextStep: true,
          attachmentIds: snapshot.documentIds,
          verificationIds: requiredIds,
          exceptionApproved: data.exceptionApproved
        });
        if (res.nextAssigneeIds.length) {
          await notifyApprovalUsersTx(tx, {
            userIds: res.nextAssigneeIds,
            excludeUserId: session.user.id,
            title: "归档审批已流转至您处理",
            content: record.archiveNo,
            href: `/approvals?type=ARCHIVE_APPROVE&id=${record.id}`,
            refType: "ArchiveRecord",
            refId: record.id,
            priority: "HIGH"
          });
        }
        return;
      }
    } else {
      await assertApprovalItem(session.user.id, "ARCHIVE_APPROVE", data.archiveId, tx);
    }
    let supplementOfId:string|null=null;
    if(await closureReady(tx)){
      const [saved]=await tx.$queryRaw<{workflowSnapshot:{fingerprint:string}|null;supplementOfId:string|null}[]>`SELECT "workflowSnapshot","supplementOfId" FROM "ArchiveRecord" WHERE id=${record.id}`;
      if(!saved?.workflowSnapshot)throw new ActionError('缺少归档核对快照，请退回重新送审');
      await assertClosureReady(tx,record.matterId,saved.workflowSnapshot.fingerprint,{supplement:Boolean(saved.supplementOfId)});supplementOfId=saved.supplementOfId;
    }
    await approvalAudit(tx, session.user.id, "ARCHIVE_APPROVE", data.archiveId, {
      note: data.note?.trim() ?? "",
      attachmentIds: snapshot.documentIds,
      policyFileId: snapshot.policy.sourceFileId,
      policyVersion: snapshot.policy.version,
      verificationIds: requiredIds,
      exceptionApproved: data.exceptionApproved
    });
    await tx.archiveRecord.update({
      where: { id: record.id, status: "PENDING_REVIEW" },
      data: {
        status: "APPROVED",
        reviewedById: session.user.id,
        reviewedAt: now,
        reviewNote: data.note?.trim() || null
      }
    });
    if(!supplementOfId)await tx.matter.update({
      where: { id: record.matterId, status: "CLOSED" },
      data: { status: "ARCHIVED", archivedAt: now, closedAt: record.completedAt }
    });
    await recordTimelineEvent(tx, {
        matterId: record.matterId,
        eventType: "MATTER_ARCHIVED",
        title: `案件已归档（${record.archiveNo}）`,
        content: data.note?.trim() ? `审批意见：${data.note.trim()}` : "审批人已逐项核验并通过",
        occurredAt: now
      });
    if(await closureReady(tx)){const frozen=await buildArchiveManifest(tx,record.id);await tx.$executeRaw`UPDATE "ArchiveRecord" SET "frozenManifest"=${JSON.stringify(frozen)}::jsonb WHERE id=${record.id}`;}
  });

  if (!finalApproved) {
    revalidatePath("/archive");
    revalidatePath("/approvals");
    return { ok: true, pendingNextStep: true };
  }

  // v0.18: 通知申请人
  if (record.archivedById && record.archivedById !== session.user.id) {
    const matter = await prisma.matter.findUnique({
      where: { id: record.matterId },
      select: { title: true, internalCode: true }
    });
    await createNotification({
      userId: record.archivedById,
      type: "ARCHIVE_APPROVED",
      priority: "NORMAL",
      title: `归档申请已通过（${record.archiveNo}）`,
      content: `案件 ${matter?.internalCode ?? record.matterId}·${matter?.title ?? ""} 的归档申请已获管理员批准。`,
      href: matterHref({ id: record.matterId, internalCode: matter?.internalCode ?? null }),
      refType: "ArchiveRecord",
      refId: record.id
    });
  }

  await audit({
    userId: session.user.id,
    action: "ARCHIVE_APPROVE",
    targetType: "ArchiveRecord",
    targetId: record.id,
    detail: { matterId: record.matterId, archiveNo: record.archiveNo }
  });

  await revalidateMatter(record.matterId);
  revalidatePath("/matters");
  revalidatePath("/archive");
  revalidatePath("/approvals");
  return { ok: true };
}

/**
 * v0.16: 管理员驳回归档申请
 */
export async function rejectArchiveRecord(input: { archiveId: string; note: string }) {
  const session = await requireSession("approval");
  if (!input.note.trim()) throw new ActionError("请填写驳回原因");

  const record = await prisma.archiveRecord.findUnique({
    where: { id: input.archiveId },
    select: {
      id: true,
      matterId: true,
      status: true,
      archiveNo: true,
      coverDocId: true,
      catalogDocId: true,
      checklistJson: true,
      archivedById: true,
      approvalRequestId: true
    }
  });
  if (!record) throw new ActionError("归档记录不存在");
  if (record.status !== "PENDING_REVIEW") throw new ActionError("此归档申请已审批");

  await approvalTransaction(async tx => {
    if (record.approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId: record.approvalRequestId,
        userId: session.user.id,
        decision: "REJECT",
        note: input.note
      });
      if (res.cancelledAssigneeIds.length) {
        await notifyApprovalUsersTx(tx, {
          userIds: res.cancelledAssigneeIds,
          excludeUserId: session.user.id,
          title: "归档待办已终止（已被驳回）",
          content: record.archiveNo,
          href: `/approvals?type=ARCHIVE_APPROVE&id=${record.id}`,
          refType: "ArchiveRecord",
          refId: record.id,
          priority: "NORMAL"
        });
      }
    } else {
      await assertApprovalItem(session.user.id, "ARCHIVE_APPROVE", input.archiveId, tx);
    }
    await tx.archiveRecord.update({
      where: { id: record.id, status: "PENDING_REVIEW" },
      data: {
        status: "REJECTED",
        reviewedById: session.user.id,
        reviewedAt: new Date(),
        reviewNote: input.note.trim()
      }
    });
    const snapshot = parseArchiveSnapshot(record.checklistJson);
    await approvalAudit(tx, session.user.id, "ARCHIVE_REJECT", input.archiveId, {
      note: input.note.trim(),
      attachmentIds: snapshot?.documentIds ?? [record.coverDocId, record.catalogDocId].filter((id): id is string => !!id),
      legacyMaterialSnapshot: !snapshot
    });
  });

  // v0.18: 通知申请人
  if (record.archivedById && record.archivedById !== session.user.id) {
    const matter = await prisma.matter.findUnique({
      where: { id: record.matterId },
      select: { title: true, internalCode: true }
    });
    await createNotification({
      userId: record.archivedById,
      type: "ARCHIVE_REJECTED",
      priority: "HIGH",
      title: `归档申请被驳回（${record.archiveNo}）`,
      content: `案件 ${matter?.internalCode ?? record.matterId}·${matter?.title ?? ""} 的归档申请被驳回。原因：${input.note.trim()}`,
      href: matterHref({ id: record.matterId, internalCode: matter?.internalCode ?? null }),
      refType: "ArchiveRecord",
      refId: record.id
    });
  }


  await revalidateMatter(record.matterId);
  revalidatePath("/archive");
  revalidatePath("/approvals");
  return { ok: true };
}

/**
 * 获取案件的归档准备数据：当前 checklist 模板 + 已有 ArchiveRecord（若有）
 */
export async function saveArchiveDraft(input:ReturnType<typeof draftSaveSchema.parse>){
  const session=await requireSession("personal");
  const {matterId,revision,payload}=draftSaveSchema.parse(input);
  return approvalTransaction(db=>writeDraft(db,session.user,matterId,revision,payload));
}

export async function getArchivePrepData(matterId: string) {
  const session = await requireSession("personal");
  const access=await draftAccess(prisma,session.user,matterId);
  const draft=await prisma.archiveDraft.findUnique({where:{matterId},include:{updatedBy:{select:{name:true}}}});
  const withClosure = await closureReady(prisma);
  const matter = await prisma.matter.findUnique({
    where: { id: matterId },
    select: {
      id: true,
      title: true,
      internalCode: true,
      category: true,
      status: true,
      closedAt: true,
      archivedAt: true,
      archiveRecords: {
        orderBy: { archivedAt: "desc" },
        take: 1,
        select: {
          status: true, reviewNote: true,
          ...(withClosure ? { supplementOfId: true } : {}),
          summary: true, judgmentSummary: true, closedReason: true,
          completedAt: true, checklistJson: true
        }
      }
    }
  });
  if (!matter) throw new ActionError("案件不存在");

  const supplement = matter.status === "ARCHIVED";
  const checklist = submissionChecklist(matter.category,supplement);
  if (supplement && scopeFor(session.user, "archive.supplement") !== "OWN") {
    throw new ActionError("补充归档须独立授权");
  }
  const { archiveRecords, ...matterInfo } = matter;
  const latest = archiveRecords[0];
  const rejected = access.submit && latest?.status === "REJECTED" && Boolean(latest.supplementOfId) === supplement ? latest : null;
  let closureIssue: string | null = null;
  if (!access.submit || !["CLOSED","ARCHIVED"].includes(matter.status)) {
    closureIssue = null;
  } else if (latest?.status === "PENDING_REVIEW") {
    closureIssue = "本案已有待审归档申请，请先完成该申请。";
  } else {
    try {
      await assertClosureReady(prisma, matterId, undefined, { supplement });
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      closureIssue = error.message;
    }
  }

  // v0.11: 取最近一次结案事件的 content 作为预填小结
  const lastCloseEvent = await prisma.timelineEvent.findFirst({
    where: { matterId, eventType: "MATTER_CLOSED" },
    orderBy: { occurredAt: "desc" },
    select: { content: true, refType: true, refId: true }
  });

  const [availableDocuments, policy, templateIssue, folders] = await Promise.all([
    prisma.document.findMany({
      where: {
        matterId,
        deletedAt: null,
        NOT: [{ tags: { has: "卷宗封皮" } }, { tags: { has: "卷宗目录" } }]
      },
      select: {
        id: true,
        name: true,
        category: true,
        mimeType: true,
        size: true,
        templateContextSnapshot:true, archiveChecklistItemId: true, version: true, sha256: true, isLatest: true, familyId: true,
        matterId: true, intakeId: true, uploadedById: true, sourceOrigin: true,
        procedure: {select:{matterId:true,type:true,customLabel:true,caseNumber:true}},
        sealAsStamped: {select:{matterId:true,status:true,sealDocTypeLabel:true}},
        sealAsDraft: {select:{id:true}},
        smsInboundFiles: {where:{matterId},select:{id:true},take:1},
        folder: { select: { name: true } },
        createdAt: true
      },
      orderBy: [{ folder: { orderIndex: "asc" } }, { createdAt: "asc" }]
    }),
    getArchivePolicy(),
    archiveTemplateIssue(prisma),
    supplement ? prisma.documentFolder.findMany({
      where: { matterId }, select: { id: true, name: true }, orderBy: { orderIndex: "asc" }
    }) : []
  ]);

  const history = supplement ? await approvedHistory(matterId) : null;
  const frozen = history?.frozen ?? new Set<string>();
  const files: ArchiveFile[] = [];
  for (const doc of availableDocuments) {
    // 已核实主办/协办。用章附件仍须按具体用章申请校验。
    if ((!access.submit || doc.sealAsDraft || doc.sealAsStamped || !hasCustomPermission(session.user,"documents.read"))
        && !await canReadDocument(session.user.id,doc,"preview")) continue;
    const proof = lastCloseEvent?.refType === "Document" && lastCloseEvent.refId === doc.id;
    const stamped = doc.sealAsStamped?.matterId === matterId && doc.sealAsStamped.status === "STAMPED";
    const proc = doc.procedure?.matterId === matterId ? doc.procedure : null;
    files.push({
      id: doc.id, name: doc.name, category: doc.category, mimeType: doc.mimeType, size: doc.size,
      folderName: doc.folder?.name ?? null, familyId: doc.familyId, archiveChecklistItemId: doc.archiveChecklistItemId,
      version: doc.version, sha256: doc.sha256, isLatest: doc.isLatest,
      generatedForm:(doc.templateContextSnapshot as {archiveForm?:boolean}|null)?.archiveForm===true,
      source: proof ? "结案证明" : stamped ? "用章回填" : doc.sealAsDraft ? "用章申请" :
        doc.smsInboundFiles.length || doc.sourceOrigin === "COURT_SERVED" ? "法院来件" :
        doc.intakeId ? "收案材料" : doc.folder?.name ?? "案件材料",
      procedure: proc ? [proc.customLabel || procedureTypeLabel[proc.type],proc.caseNumber].filter(Boolean).join(" ") : null,
      fromIntake: Boolean(doc.intakeId), closingProof: proof, unsafeDraft: !!doc.sealAsDraft,
      inOriginal: frozen.has(doc.id) || (!!doc.sha256 && frozen.has(doc.sha256)),
      stampedType: stamped ? doc.sealAsStamped?.sealDocTypeLabel ?? null : null
    });
  }
  const available=files.filter(doc=>!doc.inOriginal);
  const resumed=restoreDraft(draft?.payload,available,draft?.updatedById===session.user.id,access.submit,matter.status);
  const assignments = !supplement && !rejected ? taggedAssignments(checklist, files) : {};
  const restored = rejected ? restoreArchiveSelection(rejected.checklistJson, checklist, files) : null;
  return {
    access, draftRevision:draft?.revision??0, resumed,
    savedBy:resumed?draft?.updatedBy.name:null,
    pending:latest?.status==="PENDING_REVIEW",
    history: history ? {...history.summary,reasonDetail:parseArchiveSnapshot(history.root.checklistJson)?.reasonDetail,completedAt:history.root.completedAt,summary:history.root.summary,
      closedReason:history.root.closedReason,judgmentSummary:history.root.judgmentSummary} : null,
    priorDetails: rejected ? {reasonDetail:parseArchiveSnapshot(rejected.checklistJson)?.reasonDetail,originals:parseArchiveSnapshot(rejected.checklistJson)?.originals} : null,
    change: rejected ? parseArchiveSnapshot(rejected.checklistJson)?.supplement : undefined,
    matter: matterInfo,
    closureIssue,
    templateIssue,
    uploadFolderId: folders.find((folder) => isArchiveFolderName(folder.name))?.id ?? null,
    revision: rejected ? {
      reviewNote: rejected.reviewNote, summary: rejected.summary, judgmentSummary: rejected.judgmentSummary,
      completedAt: rejected.completedAt, closedReason: rejected.closedReason, restored
    } : null,
    assignments: resumed?.assignments ?? restored?.assignments ?? assignments,
    checklist,
    policy,
    existingSummary: access.submit ? lastCloseEvent?.content ?? null : null,
    previousClosedReason: supplement && latest?.status === "APPROVED" ? latest.closedReason : null,
    availableDocuments: available
  };
}

/**
 * 已归档案件列表（/archive 总览页）—— 仅 status=APPROVED
 */
export async function listArchivedMatters() {
  const session = await requireSession("archive.read");
  const rows = await prisma.archiveRecord.findMany({
    where: {
      status: "APPROVED",
      matter: { deletedAt: null, ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) }
    },
    orderBy: { archivedAt: "desc" },
    take: 200,
    select: {
      id: true,
      archiveNo: true,
      summary: true,
      closedReason: true,
      completedAt: true,
      archivedAt: true,
      archivedBy: true,
      archivedById: true,
      missingItems: true,
      checklistJson: true,
      supplements:{where:{status:"APPROVED"},select:{matterId:true,checklistJson:true}},
      matter: {
        select: {
          id: true,
          title: true,
          internalCode: true,
          firmCaseNo: true,
          category: true,
          primaryClient: { select: { name: true } }
        }
      }
    }
  });
  // 台账可见不代表能导出整卷。按当前页的案件批量核对，下载时接口再次授权。
  const user = session.user;
  const eligible = rows.length && hasCustomPermission(user, "matters.export") &&
    hasCustomPermission(user, "matters.read") && hasCustomPermission(user, "documents.download")
    ? await prisma.matter.findMany({
        where: {
          id: { in: rows.map(row => row.matter.id) },
          status: "ARCHIVED",
          ...matterExportFilter(user)
        },
        select: { id: true }
      })
    : [];
  const exportIds = new Set(eligible.map(item => item.id));
  return rows.map(({supplements,...row}) => {
    const parsed=parseArchiveSnapshot(row.checklistJson);
    return {
      ...row,
      gaps:archiveGapCounts(parsed,supplements.filter(child=>child.matterId===row.matter.id).map(child=>child.checklistJson)),
      reasonDetail:parsed?.reasonDetail,
      supplementKind:parsed?.supplement?.kind,
      materialSnapshotVerified: !!parsed,
      canExport: exportIds.has(row.matter.id),
      checklistJson: undefined
    };
  });
}

/**
 * v0.18: 律师端查询自己的已驳回归档申请
 * 用于"我的已驳回归档"入口或案件详情页 banner
 */
export async function listRejectedArchiveRecords() {
  const session = await requireSession("archive.read");
  return prisma.archiveRecord.findMany({
    where: {
      archivedById: session.user.id,
      matter: matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions),
      status: "REJECTED"
    },
    orderBy: { archivedAt: "desc" },
    take: 100,
    select: {
      id: true,
      archiveNo: true,
      matterId: true,
      summary: true,
      reviewedAt: true,
      reviewNote: true,
      matter: {
        select: {
          id: true,
          title: true,
          internalCode: true,
          status: true,
          archivedAt: true
        }
      }
    }
  });
}

/**
 * v0.18: 获取案件最新一条 ArchiveRecord（无论状态）
 * 案件详情页展示"归档中/已驳回"状态 banner 用
 */
export async function getLatestArchiveRecord(matterId: string) {
  const { user } = await requireSession("archive.read");
  return prisma.archiveRecord.findFirst({
    where: { matterId, matter: matterReadVisibilityFilter(user.id, user.role, user.rolePermissions) },
    orderBy: { archivedAt: "desc" },
    select: {
      id: true,
      archiveNo: true,
      status: true,
      archivedAt: true,
      reviewedAt: true,
      reviewNote: true,
      archivedBy: true,
      missingItems: true
    }
  });
}

/**
 * v0.20: 批量审批 —— 通过
 *
 * 单条独立处理（不强求原子），逐条复用 approveArchiveRecord 的事务。
 * 返回 { succeeded, failed }，failed 含失败原因，前端展示部分失败的情况。
 */
export async function batchApproveArchiveRecords(input: {
  archiveIds: string[];
  note?: string;
}): Promise<{
  succeeded: string[];
  failed: { id: string; error: string }[];
}> {
  void input;
  throw new ActionError("归档申请必须逐件核对制度、材料和人工核验事项，不能批量通过");
}

/**
 * v0.20: 批量审批 —— 驳回（统一原因）
 */
export async function batchRejectArchiveRecords(input: {
  archiveIds: string[];
  note: string;
}): Promise<{
  succeeded: string[];
  failed: { id: string; error: string }[];
}> {
  const session = await requireSession("approval");
  if (!input.archiveIds.length) throw new ActionError("未选择任何归档申请");
  if (input.archiveIds.length > 100) throw new ActionError("单次批量不超过 100 条");
  if (!input.note.trim()) throw new ActionError("请填写驳回原因");

  const succeeded: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of input.archiveIds) {
    try {
      await rejectArchiveRecord({ archiveId: id, note: input.note });
      succeeded.push(id);
    } catch (err) {
      failed.push({ id, error: err instanceof Error ? err.message : "未知错误" });
    }
  }
  await audit({
    userId: session.user.id,
    action: "ARCHIVE_BATCH_REJECT",
    targetType: "ArchiveRecord",
    targetId: input.archiveIds.join(","),
    detail: {
      total: input.archiveIds.length,
      succeeded: succeeded.length,
      failed: failed.length,
      note: input.note.trim()
    }
  });
  return { succeeded, failed };
}
