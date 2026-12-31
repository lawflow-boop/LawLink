import { resolveRoleUser } from "@/lib/roles/service";
import {financeLedgerReady} from "@/server/finance/ledger-storage";
import { hasCustomPermission,scopeFor } from "@/lib/roles/catalog";
import { mayBorrowDocument } from "@/lib/archive/borrow-access";
import { canReadMatterDetail, hasMatterBusinessAccess } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { canApproveItem, canExecuteInvoice } from "./service";
import { canUserActOnApprovalRequest, isUnifiedApprovalEnabled } from "./engine";
import { canUserStampSealUnified, hasUserDecidedApprovalRequest } from "@/server/approvals/runtime";
import { hasHandledApproval } from "./history-access";

async function canAccessByApprovalRequest(userId: string, approvalRequestId: string | null | undefined, pending: boolean) {
  if (!approvalRequestId) return false;
  if (pending && await canUserActOnApprovalRequest(userId, approvalRequestId)) return true;
  return hasUserDecidedApprovalRequest(userId, approvalRequestId);
}

export async function canReadDocument(userId: string, doc: { id: string; uploadedById: string; matterId: string | null; intakeId: string | null; deletedAt?: Date | null; sha256?: string | null }, mode: "preview" | "download" | "desktop" | "sms-analysis" | "attachment" = "attachment") {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, active: true } });
  if (!user?.active || doc.deletedAt) return false;
  const access = await resolveRoleUser(userId, user.role);
  if (!access.enabled) return false;
  // 已入卷的法院来件仅由当前经办人发起外发阅读，团队只读、借阅和审批资格均不适用。
  if (mode === "sms-analysis") {
    return !!doc.matterId && hasCustomPermission(access, "documents.read")
      && await hasMatterBusinessAccess(userId, access.role, doc.matterId, access.rolePermissions);
  }
  if (mode === "desktop") {
    return !!doc.matterId && hasCustomPermission(access, "documents.download") && hasCustomPermission(access, "matters.read")
      && !!await prisma.matter.count({ where: { id: doc.matterId, deletedAt: null, OR: [{ ownerId: userId }, { members: { some: { userId } } }] } });
  }
  if(scopeFor(access,'finance.correct')==='ALL'&&await financeLedgerReady(prisma)){
    const [basis]=await prisma.$queryRaw<{n:bigint}[]>`SELECT COUNT(*) AS n FROM "BillingAttachment" a JOIN "Billing" b ON b.id=a."billingId" WHERE a."documentId"=${doc.id} AND b.status IN ('DRAFT','ACTIVE')`;
    if(Number(basis.n))return true;
    const [adjustment]=await prisma.$queryRaw<{n:bigint}[]>`SELECT COUNT(*) AS n FROM "InvoiceAdjustment" WHERE "documentId"=${doc.id}`;
    if(Number(adjustment.n))return true;
  }
  const canReadBusiness = hasCustomPermission(access, "documents.download") && hasCustomPermission(access, "matters.read");
  if ((mode === "preview" || mode === "download") && await mayBorrowDocument(userId, doc, mode === "download")) return true;
  const seal = await prisma.sealRequest.findFirst({ where: { OR: [{ draftDocId: doc.id }, { stampedDocId: doc.id }] }, select: { id: true, requestedById: true, approvedById: true, stampedById: true, status: true, approvalRequestId: true, sealType: true, sealTypes: true, sealDocTypeId: true, matterId: true, matter: { select: { category: true } } } });
  if (seal) {
    const canApproveSeal = seal.status === "PENDING"
      ? (seal.approvalRequestId ? await canUserActOnApprovalRequest(userId, seal.approvalRequestId) : await canApproveItem(userId, "SEAL_APPROVE", seal.id))
      : false;
    const canStampSeal = seal.status === "APPROVED"
      ? (Boolean(seal.approvalRequestId || seal.sealDocTypeId) && await isUnifiedApprovalEnabled("SEAL_STAMP") ? await canUserStampSealUnified(userId, seal) : await canApproveItem(userId, "SEAL_STAMP", seal.id))
      : false;
    return seal.requestedById === userId || seal.approvedById === userId || seal.stampedById === userId
      || canApproveSeal || canStampSeal
      || await canAccessByApprovalRequest(userId, seal.approvalRequestId, false)
      || await hasHandledApproval(userId, "SEAL_APPROVE", seal.id, doc.id);
  }
  // 上传者通道只覆盖无归属材料：挂在案件/收案上的材料须经 :29 起的归属分支——
  // 否则被移出案件的成员凭历史上传关系仍可长期下载该案材料（内置角色同样适用）
  if (canReadBusiness && doc.uploadedById === userId && !doc.matterId && !doc.intakeId) return true;
  if (mode === "preview" && doc.matterId && hasCustomPermission(access, "documents.read") &&
      await canReadMatterDetail(userId, access.role, doc.matterId, access.rolePermissions)) return true;
  if (canReadBusiness && doc.matterId && await prisma.matter.count({ where: { id: doc.matterId, deletedAt: null, OR: [{ ownerId: userId }, { members: { some: { userId } } }] } })) return true;
  if (doc.intakeId) {
    const intake = await prisma.intake.findUnique({ where: { id: doc.intakeId }, select: { createdById: true, ownerUserId: true, coUserIds: true, status: true } });
    if (!doc.matterId && intake?.createdById === userId) return true;
    if (!doc.matterId && canReadBusiness && intake && (intake.createdById === userId || intake.ownerUserId === userId || intake.coUserIds.includes(userId))) return true;
    if (intake?.status === "PENDING_CONFIRMATION") {
      const rev = (prisma as unknown as { intakeRevision?: { findFirst?: unknown } }).intakeRevision?.findFirst
        ? await prisma.intakeRevision.findFirst({ where: { intakeId: doc.intakeId }, orderBy: { round: "desc" }, select: { approvalRequestId: true } })
        : null;
      if (rev?.approvalRequestId) {
        if (await canAccessByApprovalRequest(userId, rev.approvalRequestId, true)) return true;
      } else if (await canApproveItem(userId, "INTAKE_APPROVE", doc.intakeId)) return true;
    }
    if (await hasHandledApproval(userId, "INTAKE_APPROVE", doc.intakeId, doc.id)) return true;
  }
  const review = await prisma.document.findUnique({ where: { id: doc.id }, select: { status: true, approvedById: true, reviewedById: true } });
  if (doc.uploadedById === userId && review && (review.status === "PENDING_REVIEW" || await prisma.auditLog.findFirst({ where: { userId, action: "DOCUMENT_SUBMIT_REVIEW", targetType: "Document", targetId: doc.id }, select: { id: true } }))) return true;
  if (review?.status === "PENDING_REVIEW") {
    const activeItem = (prisma as unknown as { approvalItem?: { findFirst?: unknown } }).approvalItem?.findFirst
      ? await prisma.approvalItem.findFirst({ where: { bizType: "DOCUMENT", bizId: doc.id, action: "DOCUMENT_APPROVE", status: "PENDING" }, select: { requestId: true } })
      : null;
    if (activeItem?.requestId) {
      if (await canUserActOnApprovalRequest(userId, activeItem.requestId)) return true;
    } else if (await canApproveItem(userId, "DOCUMENT_APPROVE", doc.id)) return true;
  }
  if (review?.approvedById === userId || review?.reviewedById === userId || await hasHandledApproval(userId, "DOCUMENT_APPROVE", doc.id)) return true;
  const invoices = await prisma.invoiceRequest.findMany({ where: { OR: [{ evidenceDocIds: { has: doc.id } }, { contractScanId: doc.id }, { invoiceFileId: doc.id }] }, select: { id: true, requestedById: true, processedById: true, status: true, approvalRequestId: true } });
  for (const invoice of invoices) {
    const canApproveInv = invoice.status === "PENDING"
      ? (invoice.approvalRequestId ? await canUserActOnApprovalRequest(userId, invoice.approvalRequestId) : await canApproveItem(userId, "INVOICE_APPROVE", invoice.id))
      : false;
    if (invoice.requestedById === userId || invoice.processedById === userId || canApproveInv || (invoice.status === "APPROVED" && await canExecuteInvoice(userId, invoice.id)) || await canAccessByApprovalRequest(userId, invoice.approvalRequestId, false) || await hasHandledApproval(userId, "INVOICE_APPROVE", invoice.id, doc.id)) return true;
  }
  const archives = await prisma.archiveRecord.findMany({
    where: {
      OR: [
        { coverDocId: doc.id },
        { catalogDocId: doc.id },
        { checklistJson: { path: ["documentIds"], array_contains: [doc.id] } }
      ]
    },
    select: { id: true, status: true, archivedById: true, reviewedById: true, approvalRequestId: true }
  });
  for (const archive of archives) {
    const canApproveArc = archive.status === "PENDING_REVIEW"
      ? (archive.approvalRequestId ? await canUserActOnApprovalRequest(userId, archive.approvalRequestId) : await canApproveItem(userId, "ARCHIVE_APPROVE", archive.id))
      : false;
    if (archive.archivedById === userId || archive.reviewedById === userId || canApproveArc || await canAccessByApprovalRequest(userId, archive.approvalRequestId, false) || await hasHandledApproval(userId, "ARCHIVE_APPROVE", archive.id, doc.id)) return true;
  }
  return false;
}
