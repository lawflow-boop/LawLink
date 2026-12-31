"use server";
import {assertExecutionOpen} from "@/server/approval-permissions/termination";
import { checkRoleMutation } from "@/lib/roles/service";
import { isManager } from "@/lib/permissions";
import { shParts } from "@/lib/ui/sh-time";
import { shMonthStart } from "@/server/finance/facts";
import { approvalTransaction, approvalAudit, assertApprovalItem, approvalContextFor, requireApprovalRoute, canApproveItem, approvalRecipients } from "@/lib/approvals/service";
import { canUserActOnApprovalRequest, isUnifiedApprovalEnabled, resolveSealStampEligibleUsers } from "@/lib/approvals/engine";
import { SEAL_TYPE_LABELS } from "@/lib/approvals/unified-types";
import { cancelApprovalRequestTx, canUserStampSealUnified, createApprovalRequestTx, decideApprovalStepTx, hasUserDecidedApprovalRequest, notifyApprovalUsersTx } from "@/server/approvals/runtime";
import { singleSealSelfConfirm } from "@/lib/approvals/self-confirm";
import { canReadDocument } from "@/lib/approvals/documents";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma, type SealType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { createNotification } from "@/server/notifications/create";
import { notifyDirectApprovers } from "@/server/notifications/approval";
import { assertMatterWritable } from "@/lib/archive/guard";
import { assertCanAssociateMatter } from "@/lib/permissions";
import { storage } from "@/lib/storage";
import { validateUploadedFile } from "@/lib/storage/file-validator";
import { decryptBuffer, encryptBuffer, sha256 } from "@/lib/storage/crypto";
import { normalizeUploadedFilename } from "@/lib/filename";
import {
  sealCreateSchema,
  sealApproveSchema,
  sealRejectSchema,
  sealCancelSchema,
  sealListFilterSchema
} from "./schemas";
import { revalidateMatter } from "@/server/matters/route";
import { intakeWorkflowReady } from "@/server/intakes/workflow";
import { assertMatterReviewCurrent } from "@/server/conflicts/matter-review";
import { ActionError } from "@/lib/action-error";

const MAX_FILE_SIZE = 20 * 1024 * 1024;


function assertPdfDocument(file: { name?: string | null; type?: string | null; mimeType?: string | null }) {
  const type = file.type ?? file.mimeType ?? "";
  const name = file.name ?? "";
  if (type !== "application/pdf" && !name.toLowerCase().endsWith(".pdf")) {
    throw new ActionError("需上传 pdf 格式文件");
  }
}

// ============================================================
// 流水号 SEAL-YYYY-NNNN
// ============================================================
async function generateSealCode(): Promise<string> {
  // 2026-09-20 第五轮审计时区修复：编号年份按上海（元旦 0-8 点不再生成去年编号、落去年计数器）
  const year = shParts(new Date()).y;
  const key = `seal-counter-${year}`;
  const next = await prisma.$transaction(
    async (tx) => {
      const existing = await tx.systemSetting.findUnique({ where: { key } });
      const current = (existing?.value as { value?: number })?.value ?? 0;
      const incremented = current + 1;
      await tx.systemSetting.upsert({
        where: { key },
        update: { value: { value: incremented } },
        create: { key, value: { value: incremented } }
      });
      return incremented;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
  );
  return `SEAL-${year}-${String(next).padStart(4, "0")}`;
}

// ============================================================
// 权限 - 谁能审批某 sealType
// ============================================================
// ============================================================
// 列表
// ============================================================
export async function listSealRequests(input?: z.input<typeof sealListFilterSchema>) {
  const session = await requireSession("approval");
  const filter = sealListFilterSchema.parse(input ?? {});
  const rows = await prisma.sealRequest.findMany({
    where: { ...(filter.status ? { status: filter.status } : {}), ...(filter.sealType ? { sealType: filter.sealType } : {}), ...(filter.scope === "mine" ? { requestedById: session.user.id } : {}), ...(filter.scope === "approval" ? { status: "PENDING" } : {}) },
    orderBy: [{ status: "asc" }, { requestedAt: "desc" }],
    include: {
      matter: { select: { id: true, internalCode: true, title: true, category: true } },
      requestedBy: { select: { id: true, name: true } }, approvedBy: { select: { id: true, name: true } },
      stampedByUser: { select: { id: true, name: true } }, draftDoc: { select: { id: true, name: true, size: true } }, stampedDoc: { select: { id: true, name: true, size: true } }
    }
  });
  const allowed = await Promise.all(rows.map(async row => {
    const canApprove = row.status === "PENDING"
      ? (row.approvalRequestId
          ? await canUserActOnApprovalRequest(session.user.id, row.approvalRequestId)
          : await canApproveItem(session.user.id, "SEAL_APPROVE", row.id))
      : false;
    const canStamp = row.status === "APPROVED"
      ? (Boolean(row.approvalRequestId || row.sealDocTypeId) && await isUnifiedApprovalEnabled("SEAL_STAMP")
          ? await canUserStampSealUnified(session.user.id, row)
          : await canApproveItem(session.user.id, "SEAL_STAMP", row.id))
      : false;
    const decided = row.approvalRequestId ? await hasUserDecidedApprovalRequest(session.user.id, row.approvalRequestId) : false;
    const canRead = row.requestedById === session.user.id || canApprove || canStamp || decided || row.approvedById === session.user.id || row.stampedById === session.user.id || (row.status === "PENDING" && isManager(session.user));
    return (filter.scope === "approval" ? canApprove : canRead) ? { ...row, canApprove, canStamp } : null;
  }));
  return allowed.filter((row): row is NonNullable<typeof row> => row !== null);
}

async function notifySealApprovalRequested(input: {
  sealRequestId: string;
  code: string;
  sealType: SealType;
  documentTitle: string;
  purpose: string;
  requesterId: string;
  requesterName?: string | null;
  urgency: "NORMAL" | "URGENT";
}) {
  const userIds = await approvalRecipients(await approvalContextFor("SEAL_APPROVE", input.sealRequestId));
  await notifyDirectApprovers({
    userIds,
    excludeUserId: input.requesterId,
    title: "新的用印审批待处理",
    content: `${input.requesterName ?? "有用户"} 提交了用印申请：${input.code} · ${input.documentTitle} · ${input.purpose}`,
    href: `/approvals/seals?id=${input.sealRequestId}`,
    refType: "SealRequest",
    refId: input.sealRequestId,
    priority: input.urgency === "URGENT" ? "URGENT" : "HIGH"
  });
}

export async function getSealApprovalCapabilities() {
  await requireSession("approval");
  return { canApprove: true, canViewFirmQueue: true };
}

export async function getSealRequest(id: string) {
  const rows = await listSealRequests({ scope: "all" });
  return rows.find(row => row.id === id) ?? null;
}

export async function listSealTypeConfigs() {
  await requireSession("approval");
  return prisma.sealTypeConfig.findMany({ orderBy: { type: "asc" } });
}

/** 供用章申请弹窗加载统一开关状态、文书类型清单及旧用章事项（用于回退开关关闭时切换旧路径）。 */
export async function getSealRequestFormConfig() {
  await requireSession("approval");
  const [unified, docTypes, purposes] = await Promise.all([
    isUnifiedApprovalEnabled("SEAL_APPROVE"),
    prisma.sealDocType.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, sortOrder: true }
    }),
    prisma.sealPurposeConfig.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, allowedSealTypes: true }
    })
  ]);
  return { unified, docTypes, purposes };
}

export async function getSealStats() {
  const rows = await listSealRequests({ scope: "all" });
  // 2026-09-20 第五轮审计时区修复：本月窗口按上海月首
  const monthStart = shMonthStart();
  return { monthStamped: rows.filter(r => r.status === "STAMPED" && r.stampedAt && r.stampedAt >= monthStart).length,
    pendingApprovalCount: rows.filter(r => r.canApprove).length, waitingStampCount: rows.filter(r => r.canStamp).length };
}

// ============================================================
// 新建申请 - FormData（含 draftDoc 文件）
// ============================================================
export async function createSealRequest(formData: FormData) {
  const companionId=String(formData.get("companionId")||"");
  let sourceProcedure:string|null=null;
  const session = await requireSession("seals.request");
  if (
    session.user.role !== "CUSTOM" &&
    !isManager(session.user) &&
    !["PRINCIPAL_LAWYER", "INDEPENDENT_LAWYER", "LAWYER"].includes(session.user.role)
  ) {
    throw new ActionError("仅律师、合伙人或获授权岗位可申请用章");
  }

  const rawSealTypes = formData.getAll("sealTypes").filter((v): v is string => typeof v === "string" && v.length > 0);
  const primarySealType = rawSealTypes[0] ?? formData.get("sealType");
  const raw = {
    sealType: primarySealType,
    sealTypes: rawSealTypes.length ? rawSealTypes : undefined,
    matterId: formData.get("matterId") || null,
    purposeConfigId: formData.get("purposeConfigId") || null,
    sealDocTypeId: formData.get("sealDocTypeId") || null,
    purpose: formData.get("purpose"),
    documentTitle: formData.get("documentTitle"),
    pageCount: formData.get("pageCount") ?? "1",
    requireCrossPageSeal: formData.get("requireCrossPageSeal") === "true",
    copies: formData.get("copies") ?? "1",
    urgency: formData.get("urgency") ?? "NORMAL",
    requestNote: formData.get("requestNote") || "",
    parentSealRequestId: formData.get("parentSealRequestId") || null
  };
  const data = sealCreateSchema.parse(raw);
  const unified = await isUnifiedApprovalEnabled("SEAL_APPROVE");

  // 统一引擎：支持一张审批单同选公章、主任章等多种章种，同审同盖一次回填
  const alsoLegalRep =
    formData.get("alsoLegalRep") === "true" && data.sealType !== "LEGAL_REP_SEAL";
  const selectedSealTypes: SealType[] = unified
    ? [...new Set([...(data.sealTypes ?? [data.sealType]), ...(alsoLegalRep ? ["LEGAL_REP_SEAL" as const] : [])])]
    : [data.sealType];

  const category = data.matterId ? (await prisma.matter.findUniqueOrThrow({ where: { id: data.matterId }, select: { category: true } })).category : null;
  const purposeConfig = data.purposeConfigId ? await prisma.sealPurposeConfig.findUnique({ where: { id: data.purposeConfigId } }) : null;
  const sealDocType = data.sealDocTypeId ? await prisma.sealDocType.findUnique({ where: { id: data.sealDocTypeId } }) : null;

  if (unified) {
    if (!sealDocType?.active) throw new ActionError("请选择有效的用章文书类型");
    for (const type of selectedSealTypes) {
      const cfg = await prisma.sealTypeConfig.findUnique({ where: { type } });
      if (!cfg?.enabled) throw new ActionError(`印章「${SEAL_TYPE_LABELS[type] ?? type}」已停用`);
    }
  } else {
    if (!purposeConfig) throw new ActionError("请选择管理员配置的用章事项");
  }

  // 自确认：多章合单走完整审批；单章申请（含律所主任章）统一按管理员自确认清单判定
  const requestedSeals = !unified && alsoLegalRep ? [...selectedSealTypes, "LEGAL_REP_SEAL"] : selectedSealTypes;
  const mainSealSelfConfirm = await singleSealSelfConfirm(prisma, requestedSeals, category, session.user.id);

  if (!unified) {
    for (const type of [data.sealType, ...(alsoLegalRep ? ["LEGAL_REP_SEAL" as const] : [])]) {
      const cfg = await prisma.sealTypeConfig.findUnique({ where: { type } });
      if (!cfg?.enabled) throw new ActionError("该印章已停用");
      if (purposeConfig && (!purposeConfig.active || !purposeConfig.allowedSealTypes.includes(type))) throw new ActionError("所选事项不允许使用此印章");
      const typeSelfConfirm = mainSealSelfConfirm && type === data.sealType;
      if (!typeSelfConfirm) {
        await requireApprovalRoute({ action: "SEAL_APPROVE", category, requesterId: session.user.id, sealType: type, purposeId: purposeConfig?.id });
      }
    }
  }

  let priorApprovalRequestId: string | null = null;
  if (data.parentSealRequestId) {
    const parent = await prisma.sealRequest.findUnique({ where: { id: data.parentSealRequestId }, select: { requestedById: true, status: true, approvalRequestId: true } });
    if (!parent || parent.requestedById !== session.user.id || parent.status !== "REJECTED") throw new ActionError("仅能重新提交自己被驳回的申请");
    priorApprovalRequestId = parent.approvalRequestId ?? null;
  }

  const existingDraftDocId = formData.get("existingDraftDocId");
  const draftFile = formData.get("draftDoc");

  // 若有 matterId 校验存在与当前冲突复核状态（对外盖章出文前须通过最新当事人与范围冲突复核）
  if (data.matterId) {
    await assertCanAssociateMatter(session.user.id, data.matterId);
    await assertMatterWritable(data.matterId);
    const m = await prisma.matter.findUnique({
      where: { id: data.matterId },
      select: { id: true }
    });
    if (!m) throw new ActionError("关联案件不存在");
    if (await intakeWorkflowReady(prisma)) {
      await assertMatterReviewCurrent(prisma, data.matterId);
    }
  }

  // 准备 draftDocId：要么复制现有文档（卷宗联动），要么上传新文件
  // plainBuf 保留明文，便于"同时加盖主任章"时复制副本
  let plainBuf: Buffer;
  let draftDocPrepare: {
    name: string;
    mimeType: string;
    size: number;
    sha: string;
    path: string;
    algorithm: string;
    iv: string;
    authTag: string;
  };

  if (typeof existingDraftDocId === "string" && existingDraftDocId) {
    // 联动：从卷宗带来的现有文档 → 复制一份独立副本（SealRequest.draftDocId 是 unique）
    const src = await prisma.document.findUnique({
      where: { id: existingDraftDocId }
    });
    if (!src || src.deletedAt || !await canReadDocument(session.user.id, src)) throw new ActionError("待盖章文档不存在或无权访问");
    if(companionId&&(!src.isLatest||src.matterId!==data.matterId))throw new ActionError("请选择本案最新版本的材料");
    sourceProcedure=src.procedureId;
    assertPdfDocument(src);
    const srcCt = await storage.readFile(src.path);
    plainBuf =
      src.encrypted && src.iv && src.authTag
        ? decryptBuffer(srcCt, src.iv, src.authTag)
        : srcCt;
    const enc = encryptBuffer(plainBuf);
    const newPath = await storage.writeFile(
      data.matterId ? `m_${data.matterId}` : "seals",
      enc.ciphertext
    );
    draftDocPrepare = {
      name: src.name,
      mimeType: src.mimeType ?? "application/octet-stream",
      size: src.size ?? plainBuf.length,
      sha: sha256(plainBuf),
      path: newPath,
      algorithm: enc.algorithm,
      iv: enc.iv.toString("base64"),
      authTag: enc.authTag.toString("base64")
    };
  } else if (draftFile instanceof File && draftFile.size > 0) {
    assertPdfDocument(draftFile);
    const validatedDraft = validateUploadedFile(draftFile, { purpose: "seal", maxBytes: MAX_FILE_SIZE });
    plainBuf = Buffer.from(await draftFile.arrayBuffer());
    const enc = encryptBuffer(plainBuf);
    const newPath = await storage.writeFile(
      data.matterId ? `m_${data.matterId}` : "seals",
      enc.ciphertext
    );
    draftDocPrepare = {
      name: normalizeUploadedFilename(draftFile.name),
      mimeType: validatedDraft.mimeType,
      size: draftFile.size,
      sha: sha256(plainBuf),
      path: newPath,
      algorithm: enc.algorithm,
      iv: enc.iv.toString("base64"),
      authTag: enc.authTag.toString("base64")
    };
  } else {
    throw new ActionError("请上传待盖章稿");
  }

  const code = await generateSealCode();
  // 仅旧模式拆双单；统一引擎同单承载多章，共用同一待盖章稿与回填件
  const legacySplitLegalRep = !unified && alsoLegalRep;
  const legalRepCode = legacySplitLegalRep ? await generateSealCode() : null;

  let legalRepDocPrepare: typeof draftDocPrepare | null = null;
  if (legacySplitLegalRep) {
    const enc2 = encryptBuffer(plainBuf);
    const path2 = await storage.writeFile(
      data.matterId ? `m_${data.matterId}` : "seals",
      enc2.ciphertext
    );
    legalRepDocPrepare = {
      name: draftDocPrepare.name,
      mimeType: draftDocPrepare.mimeType,
      size: draftDocPrepare.size,
      sha: draftDocPrepare.sha,
      path: path2,
      algorithm: enc2.algorithm,
      iv: enc2.iv.toString("base64"),
      authTag: enc2.authTag.toString("base64")
    };
  }

  const created = await approvalTransaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "seals.request");
    if (data.matterId && await intakeWorkflowReady(tx)) {
      await assertMatterReviewCurrent(tx, data.matterId);
    }
    if (mainSealSelfConfirm) {
      const currentCategory = data.matterId
        ? (await tx.matter.findUniqueOrThrow({ where: { id: data.matterId }, select: { category: true } })).category
        : null;
      if (!await singleSealSelfConfirm(tx, requestedSeals, currentCategory, session.user.id)) {
        throw new ActionError("用章自确认条件已变化，请重新核对申请");
      }
    }
    const draftDoc = await tx.document.create({
      data: {
        matterId: data.matterId ?? undefined,
        name: draftDocPrepare.name,
        category: "OTHER",
        path: draftDocPrepare.path,
        mimeType: draftDocPrepare.mimeType,
        size: draftDocPrepare.size,
        sha256: draftDocPrepare.sha,
        encrypted: true,
        algorithm: draftDocPrepare.algorithm,
        iv: draftDocPrepare.iv,
        authTag: draftDocPrepare.authTag,
        tags: ["用章申请", "待盖章稿"],
        uploadedById: session.user.id
      }
    });

    const seal = await tx.sealRequest.create({
      data: {
        code,
        sealType: selectedSealTypes[0],
        sealTypes: selectedSealTypes,
        matterId: data.matterId ?? undefined,
        purposeConfigId: purposeConfig?.id,
        purposeLabel: purposeConfig?.name ?? sealDocType?.name ?? null,
        sealDocTypeId: sealDocType?.id ?? null,
        sealDocTypeLabel: sealDocType?.name ?? null,
        purpose: data.purpose.trim(),
        documentTitle: data.documentTitle.trim(),
        pageCount: data.pageCount,
        requireCrossPageSeal: data.requireCrossPageSeal,
        copies: data.copies,
        urgency: data.urgency,
        requestNote: (data.requestNote || "").trim() || null,
        draftDocId: draftDoc.id,
        requestedById: session.user.id,
        status: mainSealSelfConfirm ? "APPROVED" : "PENDING",
        parentSealRequestId: data.parentSealRequestId ?? undefined
      }
    });

    if(companionId){
      const {requestSealLink}=await import("@/server/tasks/companion-links");
      await requestSealLink(tx,session.user.id,companionId,data.matterId??null,seal.id,sourceProcedure);
    }
    let unifiedAssignees: string[] = [];
    if (mainSealSelfConfirm) {
      await approvalAudit(tx, session.user.id, "SEAL_SELF_CONFIRM", seal.id, {
        sealType: selectedSealTypes[0],
        sealTypes: selectedSealTypes,
        purpose: sealDocType?.name ?? purposeConfig?.name ?? data.purpose,
        note: "命中自确认清单，申请人自我确认即生效；盖章回填流程不变"
      });
    } else if (unified) {
      const sealNames = selectedSealTypes.map((t) => SEAL_TYPE_LABELS[t] ?? t).join(" + ");
      const req = await createApprovalRequestTx(tx, {
        title: `${data.documentTitle.trim()}（${sealNames}）`,
        requesterId: session.user.id,
        matterId: data.matterId ?? null,
        priorRequestId: priorApprovalRequestId,
        bizType: "SEAL",
        bizId: seal.id,
        items: selectedSealTypes.map((st) => ({
          key: `seal:${st}`,
          subKey: st,
          action: "SEAL_APPROVE",
          label: SEAL_TYPE_LABELS[st] ?? st,
          sealType: st,
          sealDocTypeId: sealDocType?.id ?? null,
          matterCategory: category
        }))
      });
      await tx.sealRequest.update({ where: { id: seal.id }, data: { approvalRequestId: req.requestId } });
      unifiedAssignees = req.activeAssigneeIds;
    }

    let legalRepSealId: string | null = null;
    if (legalRepDocPrepare && legalRepCode) {
      const legalRepDoc = await tx.document.create({
        data: {
          matterId: data.matterId ?? undefined,
          name: legalRepDocPrepare.name,
          category: "OTHER",
          path: legalRepDocPrepare.path,
          mimeType: legalRepDocPrepare.mimeType,
          size: legalRepDocPrepare.size,
          sha256: legalRepDocPrepare.sha,
          encrypted: true,
          algorithm: legalRepDocPrepare.algorithm,
          iv: legalRepDocPrepare.iv,
          authTag: legalRepDocPrepare.authTag,
          tags: ["用章申请", "待盖章稿", "主任章副本"],
          uploadedById: session.user.id
        }
      });
      const legalRepSeal = await tx.sealRequest.create({
        data: {
          code: legalRepCode,
          sealType: "LEGAL_REP_SEAL",
          sealTypes: ["LEGAL_REP_SEAL"],
          matterId: data.matterId ?? undefined,
          purposeConfigId: purposeConfig?.id,
          purposeLabel: purposeConfig?.name,
          purpose: `${data.purpose.trim()}（与 ${code} 同时加盖）`,
          documentTitle: data.documentTitle.trim(),
          pageCount: data.pageCount,
          requireCrossPageSeal: data.requireCrossPageSeal,
          copies: data.copies,
          urgency: data.urgency,
          requestNote: (data.requestNote || "").trim() || null,
          draftDocId: legalRepDoc.id,
          requestedById: session.user.id,
          status: "PENDING",
          parentSealRequestId: seal.id
        }
      });
      legalRepSealId = legalRepSeal.id;
    }

    return { seal, legalRepSealId, unifiedAssignees };
  });

  await audit({
    userId: session.user.id,
    action: "SEAL_REQUEST_CREATE",
    targetType: "SealRequest",
    targetId: created.seal.id,
    detail: {
      code,
      sealType: selectedSealTypes[0],
      sealTypes: selectedSealTypes,
      sealDocTypeId: sealDocType?.id ?? null,
      matterId: data.matterId,
      alsoLegalRep: !!created.legalRepSealId
    }
  });
  if (created.legalRepSealId && legalRepCode) {
    await audit({
      userId: session.user.id,
      action: "SEAL_REQUEST_CREATE",
      targetType: "SealRequest",
      targetId: created.legalRepSealId,
      detail: {
        code: legalRepCode,
        sealType: "LEGAL_REP_SEAL",
        matterId: data.matterId,
        parentCode: code
      }
    });
  }

  if (mainSealSelfConfirm) {
    await prisma.notification.create({
      data: {
        userId: session.user.id,
        type: "SYSTEM",
        title: "用章申请已按自确认配置直接生效",
        content: `${data.documentTitle.trim()}（${code}）`,
        href: "/approvals?tab=mine",
        refType: "SealRequest",
        refId: created.seal.id
      }
    });
    if (Boolean(created.seal.approvalRequestId || created.seal.sealDocTypeId) && await isUnifiedApprovalEnabled("SEAL_STAMP")) {
      const stamperIds = await resolveSealStampEligibleUsers(prisma, {
        sealTypes: selectedSealTypes,
        sealDocTypeId: sealDocType?.id ?? null,
        matterId: data.matterId ?? null,
        matterCategory: category,
        requesterId: session.user.id
      });
      if (stamperIds.length) {
        const names = selectedSealTypes.map((t) => SEAL_TYPE_LABELS[t] ?? t).join("、");
        await notifyDirectApprovers({
          userIds: stamperIds,
          excludeUserId: session.user.id,
          title: "用章已自确认生效，待盖章回填",
          content: `${code} · ${data.documentTitle.trim()}（${names}）已自确认生效，请盖章后上传扫描件`,
          href: `/approvals?type=SEAL_APPROVE&id=${created.seal.id}`,
          refType: "SealRequest",
          refId: created.seal.id,
          priority: data.urgency === "URGENT" ? "URGENT" : "HIGH"
        });
      }
    }
  } else if (unified) {
    await notifyDirectApprovers({
      userIds: created.unifiedAssignees,
      excludeUserId: session.user.id,
      title: "新的用印审批待处理",
      content: `${session.user.name ?? "有用户"} 提交了用印申请：${code} · ${data.documentTitle.trim()} · ${data.purpose.trim()}`,
      href: `/approvals?type=SEAL_APPROVE&id=${created.seal.id}`,
      refType: "SealRequest",
      refId: created.seal.id,
      priority: data.urgency === "URGENT" ? "URGENT" : "HIGH"
    });
  } else {
    await notifySealApprovalRequested({
      sealRequestId: created.seal.id,
      code,
      sealType: data.sealType,
      documentTitle: data.documentTitle.trim(),
      purpose: data.purpose.trim(),
      requesterId: session.user.id,
      requesterName: session.user.name,
      urgency: data.urgency
    });
  }

  if (created.legalRepSealId && legalRepCode) {
    await notifySealApprovalRequested({
      sealRequestId: created.legalRepSealId,
      code: legalRepCode,
      sealType: "LEGAL_REP_SEAL",
      documentTitle: data.documentTitle.trim(),
      purpose: `${data.purpose.trim()}（与 ${code} 同时加盖）`,
      requesterId: session.user.id,
      requesterName: session.user.name,
      urgency: data.urgency
    });
  }

  revalidatePath("/approvals/seals");
  revalidatePath("/approvals");
  if (data.matterId) await revalidateMatter(data.matterId);
  return { ok: true, id: created.seal.id, code };
}

// ============================================================
// 审批通过
// ============================================================
export async function approveSealRequest(input: z.infer<typeof sealApproveSchema>) {
  const session = await requireSession("approval");
  const data = sealApproveSchema.parse(input);

  const seal = await prisma.sealRequest.findUnique({
    where: { id: data.id },
    select: {
      id: true, code: true, documentTitle: true, status: true, sealType: true, sealTypes: true,
      sealDocTypeId: true, matterId: true, requestedById: true, updatedAt: true, approvalRequestId: true,
      matter: { select: { category: true } }
    }
  });
  if (!seal) throw new ActionError("申请不存在");
  if (seal.status !== "PENDING") throw new ActionError("此申请已处理");

  let finalApproved = true;
  let nextAssigneeIds: string[] = [];
  let stamperIds: string[] = [];

  await approvalTransaction(async tx => {
    if (seal.approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId: seal.approvalRequestId,
        userId: session.user.id,
        decision: "APPROVE",
        note: data.note
      });
      if (res.outcome === "STEP_PARTIAL" || res.outcome === "STEP_ADVANCED") {
        finalApproved = false;
        nextAssigneeIds = res.nextAssigneeIds;
        await approvalAudit(tx, session.user.id, "SEAL_APPROVED", data.id, {
          note: data.note ?? "", stepOrder: res.stepOrder, pendingNextStep: true
        });
        return;
      }
      await tx.sealRequest.update({
        where: { id: data.id, status: "PENDING" },
        data: {
          status: "APPROVED",
          approveNote: (data.note || "").trim() || null,
          approvedById: session.user.id,
          approvedAt: new Date()
        }
      });
      await approvalAudit(tx, session.user.id, "SEAL_APPROVED", data.id, { note: data.note ?? "" });
      if (await isUnifiedApprovalEnabled("SEAL_STAMP", tx)) {
        stamperIds = await resolveSealStampEligibleUsers(tx, {
          sealTypes: seal.sealTypes.length ? seal.sealTypes : [seal.sealType],
          sealDocTypeId: seal.sealDocTypeId,
          matterId: seal.matterId,
          matterCategory: seal.matter?.category ?? null,
          requesterId: seal.requestedById
        });
      }
      return;
    }

    await assertApprovalItem(session.user.id, "SEAL_APPROVE", data.id, tx);
    await tx.sealRequest.update({
      where: { id: data.id, status: "PENDING", updatedAt: seal.updatedAt },
      data: {
        status: "APPROVED",
        approveNote: (data.note || "").trim() || null,
        approvedById: session.user.id,
        approvedAt: new Date()
      }
    });
    await approvalAudit(tx, session.user.id, "SEAL_APPROVED", data.id, { note: data.note ?? "" });
  });

  if (finalApproved) {
    const names = (seal.sealTypes.length ? seal.sealTypes : [seal.sealType])
      .map((t) => SEAL_TYPE_LABELS[t] ?? t)
      .join("、");
    await createNotification({
      userId: seal.requestedById,
      type: "SEAL_STATUS_CHANGE",
      title: "用章申请已通过",
      content: `您的用章申请（${seal.code} · ${names}）已全部审批通过，等待盖章回填`,
      href: `/approvals?type=SEAL_APPROVE&id=${data.id}`,
      refType: "SealRequest",
      refId: data.id
    });
    if (stamperIds.length) {
      await notifyDirectApprovers({
        userIds: stamperIds,
        excludeUserId: session.user.id,
        title: "用章已批准，待盖章回填",
        content: `${seal.code} · ${seal.documentTitle}（${names}）已通过审批，请盖章后上传扫描件`,
        href: `/approvals?type=SEAL_APPROVE&id=${data.id}`,
        refType: "SealRequest",
        refId: data.id,
        priority: "HIGH"
      });
    }
  } else if (nextAssigneeIds.length) {
    await notifyDirectApprovers({
      userIds: nextAssigneeIds,
      excludeUserId: session.user.id,
      title: "用印申请已流转至您审批",
      content: `${seal.code} · ${seal.documentTitle}`,
      href: `/approvals?type=SEAL_APPROVE&id=${data.id}`,
      refType: "SealRequest",
      refId: data.id,
      priority: "HIGH"
    });
  }

  revalidatePath("/approvals/seals");
  revalidatePath("/approvals");
  if (seal.matterId) await revalidateMatter(seal.matterId);
  return { ok: true, pendingNextStep: !finalApproved };
}

// ============================================================
// 驳回
// ============================================================
export async function rejectSealRequest(input: z.infer<typeof sealRejectSchema>) {
  const session = await requireSession("approval");
  const data = sealRejectSchema.parse(input);

  const seal = await prisma.sealRequest.findUnique({
    where: { id: data.id },
    select: { id: true, code: true, status: true, sealType: true, sealTypes: true, matterId: true, requestedById: true, updatedAt: true, approvalRequestId: true }
  });
  if (!seal) throw new ActionError("申请不存在");
  if (seal.status !== "PENDING") throw new ActionError("此申请已处理");

  let cancelledAssigneeIds: string[] = [];
  await approvalTransaction(async tx => {
    if (seal.approvalRequestId) {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId: seal.approvalRequestId,
        userId: session.user.id,
        decision: "REJECT",
        note: data.reason
      });
      cancelledAssigneeIds = res.cancelledAssigneeIds;
      await tx.sealRequest.update({
        where: { id: data.id, status: "PENDING" },
        data: {
          status: "REJECTED",
          approveNote: data.reason,
          approvedById: session.user.id,
          approvedAt: new Date(),
          rejectedAt: new Date()
        }
      });
      await (await import("@/server/tasks/companion-links")).reviewProof(tx,session.user.id,"seal:"+data.id,"用章申请已驳回");
      await approvalAudit(tx, session.user.id, "SEAL_REJECTED", data.id, { note: data.reason });
      return;
    }

    await assertApprovalItem(session.user.id, "SEAL_APPROVE", data.id, tx);
    await tx.sealRequest.update({
      where: { id: data.id, status: "PENDING", updatedAt: seal.updatedAt },
      data: {
        status: "REJECTED",
        approveNote: data.reason,
        approvedById: session.user.id,
        approvedAt: new Date(),
        rejectedAt: new Date()
      }
    });
    await (await import("@/server/tasks/companion-links")).reviewProof(tx,session.user.id,"seal:"+data.id,"用章申请已驳回");
    await approvalAudit(tx, session.user.id, "SEAL_REJECTED", data.id, { note: data.reason });
  });

  const names = (seal.sealTypes.length ? seal.sealTypes : [seal.sealType]).map((t) => SEAL_TYPE_LABELS[t] ?? t).join("、");
  await createNotification({
    userId: seal.requestedById,
    type: "SEAL_STATUS_CHANGE",
    title: "用章申请已驳回",
    content: `您的用章申请（${seal.code} · ${names}）已被驳回，原因：${data.reason}`,
    href: `/approvals?type=SEAL_APPROVE&id=${data.id}`,
    refType: "SealRequest",
    refId: data.id
  });
  if (cancelledAssigneeIds.length) {
    await notifyDirectApprovers({
      userIds: cancelledAssigneeIds,
      excludeUserId: session.user.id,
      title: "用章待办已终止（已被驳回）",
      content: `${seal.code} 已被其他审批人驳回，无需继续处理`,
      href: `/approvals?type=SEAL_APPROVE&id=${data.id}`,
      refType: "SealRequest",
      refId: data.id,
      priority: "NORMAL"
    });
  }

  revalidatePath("/approvals/seals");
  revalidatePath("/approvals");
  if (seal.matterId) await revalidateMatter(seal.matterId);
  return { ok: true };
}

// ============================================================
// 盖章回填（FormData：stampedDoc 必传）
// ============================================================
export async function stampSealRequest(formData: FormData) {
  const session = await requireSession("approval");

  const id = formData.get("id");
  if (typeof id !== "string" || !id) throw new ActionError("id 缺失");

  const seal = await prisma.sealRequest.findUnique({
    where: { id },
    select: {
      id: true, status: true, sealType: true, sealTypes: true, sealDocTypeId: true,
      matterId: true, requestedById: true, approvalRequestId: true,
      matter: { select: { category: true } }
    }
  });
  if (!seal) throw new ActionError("申请不存在");
  if (seal.status !== "APPROVED") throw new ActionError("仅已批准的申请可回填盖章件");

  await assertExecutionOpen(prisma,"SEAL",id);
  const useUnifiedStamp = Boolean(seal.approvalRequestId || seal.sealDocTypeId) && await isUnifiedApprovalEnabled("SEAL_STAMP");
  if (useUnifiedStamp) {
    if (!(await canUserStampSealUnified(session.user.id, seal))) {
      throw new ActionError("未获授此用章的盖章回填权限");
    }
  } else {
    await assertApprovalItem(session.user.id, "SEAL_STAMP", id);
  }

  const stampedFile = formData.get("stampedDoc");
  if (!(stampedFile instanceof File) || stampedFile.size === 0) {
    throw new ActionError("请上传盖章后扫描件");
  }
  assertPdfDocument(stampedFile);
  const validatedStamped = validateUploadedFile(stampedFile, { purpose: "stamp", maxBytes: MAX_FILE_SIZE });

  const buf = Buffer.from(await stampedFile.arrayBuffer());
  const enc = encryptBuffer(buf);
  const path = await storage.writeFile(
    seal.matterId ? `m_${seal.matterId}` : "seals",
    enc.ciphertext
  );

  await approvalTransaction(async (tx) => {
    await assertExecutionOpen(tx,"SEAL",id);
    if (useUnifiedStamp) {
      if (!(await canUserStampSealUnified(session.user.id, seal, tx))) {
        throw new ActionError("未获授此用章的盖章回填权限");
      }
    } else {
      await assertApprovalItem(session.user.id, "SEAL_STAMP", id, tx);
    }
    const allTypes = seal.sealTypes.length ? seal.sealTypes : [seal.sealType];
    await approvalAudit(tx, session.user.id, "SEAL_STAMPED", id, {
      sealTypes: allTypes,
      ...(seal.requestedById === session.user.id ? { selfStamp: true } : {})
    });
    const stampedDoc = await tx.document.create({
      data: {
        matterId: seal.matterId ?? undefined,
        name: normalizeUploadedFilename(stampedFile.name),
        category: "OTHER",
        path,
        mimeType: validatedStamped.mimeType,
        size: stampedFile.size,
        sha256: sha256(buf),
        encrypted: true,
        algorithm: enc.algorithm,
        iv: enc.iv.toString("base64"),
        authTag: enc.authTag.toString("base64"),
        tags: ["用章申请", "盖章后扫描件"],
        uploadedById: session.user.id
      }
    });
    await tx.sealRequest.update({
      where: { id, status: "APPROVED" },
      data: {
        status: "STAMPED",
        stampedDocId: stampedDoc.id,
        stampedById: session.user.id,
        stampedAt: new Date()
      }
    });
    if(formData.get("closeCompanion")==="true"){
      const link=await (await import("@/server/tasks/companion-links")).pendingStamp(tx,id);
      if(!link||link.taskId!==formData.get("companionId"))throw new ActionError("用章手续已变化，请重新打开申请");
      await (await import("@/server/tasks/companion-core")).closeCompanionTaskTx(tx,session.user,{taskId:link.taskId,sealRequestId:id});
    }
  });

  await audit({
    userId: session.user.id,
    action: "SEAL_STAMPED",
    targetType: "SealRequest",
    targetId: id,
    detail: { sealType: seal.sealType, sealTypes: seal.sealTypes.length ? seal.sealTypes : [seal.sealType] }
  });

  revalidatePath("/approvals/seals");
  revalidatePath("/approvals");
  if (seal.matterId) await revalidateMatter(seal.matterId);
  return { ok: true };
}

// ============================================================
// 撤销（仅待审：申请人本人，或当前待审人/具所务管理权管理员代撤，代撤必填原因并通知审计）
// ============================================================
export async function cancelSealRequest(input: z.infer<typeof sealCancelSchema>) {
  const session = await requireSession("approval");
  const data = sealCancelSchema.parse(input);
  const reason = (data.reason ?? "").trim();

  const seal = await prisma.sealRequest.findUnique({
    where: { id: data.id },
    select: { id: true, code: true, documentTitle: true, status: true, sealType: true, requestedById: true, matterId: true, approvalRequestId: true }
  });
  if (!seal) throw new ActionError("申请不存在");
  if (seal.status !== "PENDING") throw new ActionError("仅未审批的申请可撤销");

  const isOwner = seal.requestedById === session.user.id;
  if (!isOwner && seal.approvalRequestId && !reason) {
    throw new ActionError("代他人撤销用章申请必须填写原因");
  }

  let cancelledAssigneeIds: string[] = [];
  await approvalTransaction(async (tx) => {
    const isCurrentApprover = seal.approvalRequestId
      ? await canUserActOnApprovalRequest(session.user.id, seal.approvalRequestId, tx)
      : (seal.sealType ? await canApproveItem(session.user.id, "SEAL_APPROVE", seal.id, tx) : false);
    const canCancelOthers = isCurrentApprover || isManager(session.user);
    if (!isOwner && !canCancelOthers) {
      throw new ActionError("仅申请人、当前待审人或具备行政职务人员可撤销");
    }

    if (seal.approvalRequestId) {
      const res = await cancelApprovalRequestTx(tx, {
        approvalRequestId: seal.approvalRequestId,
        userId: session.user.id,
        reason: reason || "申请人主动撤回",
        onBehalfOf: !isOwner
      });
      cancelledAssigneeIds = res.cancelledAssigneeIds;
    }

    await tx.sealRequest.update({
      where: { id: data.id, status: "PENDING" },
      data: { status: "CANCELLED" }
    });
    await (await import("@/server/tasks/companion-links")).reviewProof(tx,session.user.id,"seal:"+data.id,"用章申请已撤销");
    await approvalAudit(tx, session.user.id, "SEAL_CANCELLED", data.id, {
      reason: reason || "申请人主动撤回",
      onBehalfOf: !isOwner
    });
    const notifyTargets = [...cancelledAssigneeIds, ...(!isOwner ? [seal.requestedById] : [])];
    await notifyApprovalUsersTx(tx, {
      userIds: notifyTargets,
      excludeUserId: session.user.id,
      title: !isOwner ? "用章申请已被代为撤销" : "用章待办已撤回",
      content: `${seal.code} · ${seal.documentTitle}${reason ? `（原因：${reason}）` : ""}`,
      href: `/approvals?type=SEAL_APPROVE&id=${data.id}`,
      refType: "SealRequest",
      refId: data.id,
      priority: !isOwner ? "HIGH" : "NORMAL"
    });
  });

  revalidatePath("/approvals/seals");
  revalidatePath("/approvals");
  if (seal.matterId) await revalidateMatter(seal.matterId);
  return { ok: true };
}
