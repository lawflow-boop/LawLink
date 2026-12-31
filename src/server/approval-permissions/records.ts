import { refileStatuses } from "@/lib/approvals/reimbursements";
import { participantScope, type Viewer } from "@/server/reimbursements/access";
import {executionTerminations,canResolveTermination} from "./termination";
import type { ApprovalAction, SealType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canApproveItem, canExecuteInvoice } from "@/lib/approvals/service";
import { canUserActOnApprovalRequest, isUnifiedApprovalEnabled } from "@/lib/approvals/engine";
import { SEAL_TYPE_LABELS } from "@/lib/approvals/unified-types";
import { canUserStampSealUnified } from "@/server/approvals/runtime";
import { APPROVAL_EVENTS, approvalTargetType, canonicalApprovalAction, type ApprovalHistoryEntry, type ApprovalWorkspaceRow } from "@/lib/approvals/workspace";
import { isSystemAdmin } from "@/lib/auth/system-role";
import { isManager } from "@/lib/permissions";
import { ActionError } from "@/lib/action-error";

export type ApprovalRecord = Omit<ApprovalWorkspaceRow, "task"> & {
  // 仅服务端使用，不进入列表 DTO。
  expenseVisibleTo?: string;
  refiled?: boolean;
  pendingNames?: string;
  returnReason?: string | null;
  approvalRequestId?: string | null;
  sealMeta?: {
    sealType: SealType;
    sealTypes: SealType[];
    sealDocTypeId: string | null;
    matterId: string | null;
    matterCategory: string | null;
    requestedById: string;
  };
  requesterId: string | null; intakeOwnerId?: string | null; history: ApprovalHistoryEntry[]; participantIds: string[];
};

// 只在服务端加载最小业务索引，详情和附件在对象级授权后另行读取。
export async function loadApprovalRecords(user: Viewer, filter?: { action: ApprovalAction; id: string | { in: string[] } } | { matterId: string }) {
  const target = filter && "action" in filter ? filter : null;
  const action = target ? canonicalApprovalAction(target.action) : null;
  const matterId = filter && "matterId" in filter ? filter.matterId : undefined;
  const whereId = target ? { id: target.id } : {};
  const matterScope = matterId !== undefined ? { matterId } : {};
  const whereBusiness = { ...whereId, ...matterScope };
  const hasUnifiedTables = Boolean((prisma as unknown as { approvalRequest?: { findMany?: unknown } }).approvalRequest?.findMany);
  const unifiedHistoryCondition = hasUnifiedTables
    ? [{
        approvalRequest: {
          steps: {
            some: {
              assignees: {
                some: {
                  userId: user.id,
                  status: { in: ["APPROVED", "REJECTED", "RETURNED"] as ("APPROVED" | "REJECTED" | "RETURNED")[] }
                }
              }
            }
          }
        }
      }]
    : [];
  const [intakes, documents, archives, invoices, seals, expenses] = await Promise.all([
    !action || action === "INTAKE_APPROVE" ? prisma.intake.findMany({ where: { ...whereId, ...(matterId !== undefined ? { matter: { id: matterId } } : {}), status: { not: "INTAKE" } }, select: { id: true, title: true, status: true, receivedAt: true, ownerUserId: true, createdById: true, createdBy: { select: { name: true } }, matter: { select: { title: true } }, ...(hasUnifiedTables ? { revisions: { orderBy: { round: "desc" as const }, take: 1, select: { approvalRequestId: true } } } : {}) } }) : [],
    !action || action === "DOCUMENT_APPROVE" ? prisma.document.findMany({ where: { ...whereBusiness, deletedAt: null }, select: { id: true, name: true, status: true, createdAt: true, updatedAt: true, uploadedById: true, uploadedBy: { select: { name: true } }, approvedById: true, approvedBy: { select: { name: true } }, approvedAt: true, reviewedById: true, reviewedBy: { select: { name: true } }, reviewedAt: true, matter: { select: { title: true } } } }) : [],
    !action || action === "ARCHIVE_APPROVE" ? prisma.archiveRecord.findMany({ where: whereBusiness, select: { id: true, archiveNo: true, status: true, archivedAt: true, archivedBy: true, archivedById: true, reviewedById: true, reviewedAt: true, reviewNote: true, approvalRequestId: true, matter: { select: { title: true } } } }) : [],
    !action || action === "INVOICE_APPROVE" ? prisma.invoiceRequest.findMany({ where: whereBusiness, select: { id: true, buyerName: true, title: true, amount: true, status: true, requestedAt: true, requestedById: true, requestedBy: { select: { name: true } }, processedById: true, processedBy: { select: { name: true } }, processedAt: true, processNote: true, approvalRequestId: true, matter: { select: { title: true } } } }) : [],
    !action || action === "SEAL_APPROVE" ? prisma.sealRequest.findMany({ where: whereBusiness, select: { id: true, _count:{select:{resubmissions:true}}, documentTitle: true, sealType: true, sealTypes: true, sealDocTypeId: true, matterId: true, status: true, requestedAt: true, requestedById: true, requestedBy: { select: { name: true } }, approvedById: true, approvedBy: { select: { name: true } }, approvedAt: true, approveNote: true, stampedById: true, stampedByUser: { select: { name: true } }, stampedAt: true, approvalRequestId: true, matter: { select: { title: true, category: true } } } }) : [],
    !action || action === "REIMBURSE_APPROVE" ? prisma.reimbursement.findMany({
      where: { ...whereBusiness, OR: [participantScope(user), {status:"PENDING"}, ...unifiedHistoryCondition] },
      select: { id:true, category:true, amount:true, status:true, submittedAt:true, applicantId:true, opinion:true, financeNote:true, decidedAt:true, _count:{select:{refilings:true}}, approvalRequestId:true,
        applicant:{select:{name:true}}, matter:{select:{title:true}} }
    }) : []
  ]);

  // 单案按业务主键收窄历史查询，不靠同名案件或标题匹配。
  const logScope = target ? { targetId: target.id, targetType: approvalTargetType(target.action) }
    : matterId !== undefined ? { targetId: { in: [...intakes, ...documents, ...archives, ...invoices, ...seals, ...expenses].map(r => r.id) } }
    : {};
  const logs = await prisma.auditLog.findMany({
    where: { action: { in: Object.keys(APPROVAL_EVENTS) }, ...logScope },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, action: true, targetId: true, targetType: true, userId: true, user: { select: { name: true } }, createdAt: true, detail: true }
  });

  // 关联 Document 的统一审批单（如有）
  const docApprovalMap = new Map<string, string>();
  if (hasUnifiedTables && documents.length && (prisma as unknown as { approvalItem?: { findMany?: unknown } }).approvalItem?.findMany) {
    const docItems = await prisma.approvalItem.findMany({
      where: { bizType: "DOCUMENT", bizId: { in: documents.map((d) => d.id) }, action: "DOCUMENT_APPROVE" },
      orderBy: { createdAt: "desc" },
      select: { bizId: true, requestId: true }
    });
    for (const it of docItems) {
      if (!docApprovalMap.has(it.bizId)) docApprovalMap.set(it.bizId, it.requestId);
    }
  }

  const historyMap = new Map<string, ApprovalHistoryEntry[]>();
  for (const log of logs) {
    const event = APPROVAL_EVENTS[log.action];
    if (!event || !log.targetId || log.targetType !== approvalTargetType(event.action)) continue;
    const key = `${event.action}:${log.targetId}`;
    const entries = historyMap.get(key) ?? [];
    const detail = log.detail && typeof log.detail === "object" && !Array.isArray(log.detail) ? log.detail : {};
    // 旧收案转化及归档有同一次事务后再次记录的兼容日志。
    const compatibilityDuplicate = log.action === "INTAKE_CONVERT" || (log.action === "ARCHIVE_APPROVE" && typeof detail.archiveNo === "string") || (log.action === "SEAL_STAMPED" && typeof detail.sealType === "string");
    if (compatibilityDuplicate && entries.some(e => e.decision && e.userId === log.userId && e.label === (log.action === "INTAKE_CONVERT" ? "审批通过" : event.label) && Math.abs(log.createdAt.getTime() - e.at.getTime()) < 5000)) continue;
    const previous = detail.previousApproval;
    if (log.action === "SEAL_LEGACY_CLASSIFY" && previous && typeof previous === "object" && !Array.isArray(previous) && typeof previous.userId === "string" && typeof previous.at === "string") {
      const at = new Date(previous.at);
      if (Number.isFinite(at.getTime()) && !entries.some(e => e.userId === previous.userId && e.decision && Math.abs(e.at.getTime() - at.getTime()) < 5000)) entries.push({ id: log.id + "-previous", label: "审批通过", userId: previous.userId, userName: typeof previous.userName === "string" ? previous.userName : "历史账号", at, note: typeof previous.note === "string" ? previous.note : null, decision: true, legacy: true });
    }
    const note = [detail.note, detail.reason, detail.processNote].find(v => typeof v === "string" && v.trim());
    entries.push({ id: log.id, label: event.label, userId: log.userId, userName: log.user?.name ?? "历史账号", at: log.createdAt, note: typeof note === "string" ? note : null, decision: event.decision });
    historyMap.set(key, entries);
  }
  const rows: ApprovalRecord[] = [];
  const reviewerIds = [...new Set(archives.flatMap(r => r.reviewedById ? [r.reviewedById] : []))];
  const reviewers = reviewerIds.length ? await prisma.user.findMany({ where: { id: { in: reviewerIds } }, select: { id: true, name: true } }) : [];
  const reviewerNames = new Map(reviewers.map(r => [r.id, r.name]));
  function add(row: Omit<ApprovalRecord, "history" | "participantIds" | "processedAt" | "processor">, fallback: ApprovalHistoryEntry[] = []) {
    const history = [...(historyMap.get(`${row.action}:${row.id}`) ?? [])];
    for (const entry of fallback) {
      const recorded = history.find(e => e.decision && e.label === entry.label && e.userId === entry.userId && Math.abs(e.at.getTime() - entry.at.getTime()) < 5000);
      if (!recorded) history.push(entry);
      else if (!recorded.note && entry.note) recorded.note = entry.note;
    }
    history.sort((a, b) => a.at.getTime() - b.at.getTime());
    const decisions = history.filter(e => e.decision);
    const last = decisions.at(-1);
    rows.push({ ...row, history, participantIds: decisions.flatMap(e => e.userId ? [e.userId] : []), processedAt: last?.at ?? null, processor: last?.userName ?? null });
  }
  function fallback(id: string, label: string, userId: string | null, at: Date | null, userName?: string | null, note?: string | null): ApprovalHistoryEntry[] {
    return userId && at ? [{ id: `legacy-${id}-${label}`, label, userId, userName: userName ?? "历史处理人（姓名未记录）", at, note: note ?? null, decision: true, legacy: true }] : [];
  }
  if (expenses.length) {
    for (const r of expenses) add({id:r.id, action:"REIMBURSE_APPROVE", refiled:!!r._count?.refilings, expenseVisibleTo:r.status==="PENDING"?undefined:user.id, approvalRequestId:r.approvalRequestId ?? null,
      returnReason:r.status==="REJECTED" ? r.opinion : r.status==="RETURNED" ? r.financeNote : null,
      waitingFrom:r.status==="APPROVED" ? r.decidedAt ?? undefined : undefined,
      title:r.category+" · ¥"+r.amount.toFixed(2), status:r.status==="APPROVED"?"WAITING_PAYMENT":r.status,
      submittedAt:r.submittedAt, requesterId:r.applicantId, requester:r.applicant.name, matter:r.matter?.title??"所级公共费用"});
  }
  for (const r of intakes) {
    const revisions = (r as { revisions?: { approvalRequestId: string | null }[] }).revisions;
    add({ id: r.id, action: "INTAKE_APPROVE", approvalRequestId: revisions?.[0]?.approvalRequestId ?? null, title: r.title, status: r.status === "PENDING_CONFIRMATION" ? "PENDING" : r.status, submittedAt: r.receivedAt, intakeOwnerId: r.ownerUserId, requesterId: r.createdById, requester: r.createdBy.name, matter: r.matter?.title ?? r.title });
  }
  for (const r of documents) {
    const history = historyMap.get(`DOCUMENT_APPROVE:${r.id}`) ?? [];
    if (r.status !== "PENDING_REVIEW" && !r.approvedAt && !r.reviewedAt && !history.length) continue;
    add({ id: r.id, action: "DOCUMENT_APPROVE", approvalRequestId: docApprovalMap.get(r.id) ?? null, title: r.name, status: r.status === "PENDING_REVIEW" ? "PENDING" : r.status, submittedAt: history.filter(e => e.label === "提交审核").at(-1)?.at ?? r.createdAt, requesterId: r.uploadedById, requester: r.uploadedBy.name, matter: r.matter?.title ?? "非案件事项" }, [...fallback(r.id, "审批通过", r.approvedById, r.approvedAt, r.approvedBy?.name), ...fallback(r.id, "驳回修改", r.reviewedById, r.reviewedAt, r.reviewedBy?.name)]);
  }
  for (const r of archives) add({ id: r.id, action: "ARCHIVE_APPROVE", approvalRequestId: r.approvalRequestId ?? null, title: `${r.matter.title} · ${r.archiveNo}`, status: r.status === "PENDING_REVIEW" ? "PENDING" : r.status === "APPROVED" ? "FILED" : r.status, submittedAt: r.archivedAt, requesterId: r.archivedById, requester: r.archivedBy, matter: r.matter.title }, fallback(r.id, r.status === "REJECTED" ? "驳回归档" : "审批通过并归档", r.reviewedById, r.reviewedAt, r.reviewedById ? reviewerNames.get(r.reviewedById) : null, r.reviewNote));
  for (const r of invoices) add({ id: r.id, action: "INVOICE_APPROVE", approvalRequestId: r.approvalRequestId ?? null, title: [r.title ?? "开票申请", `¥${Number(r.amount).toLocaleString("zh-CN")}`, r.buyerName ? `抬头 ${r.buyerName}` : null].filter(Boolean).join(" · "), status: r.status === "APPROVED" ? "WAITING_INVOICE" : r.status, submittedAt: r.requestedAt, requesterId: r.requestedById, requester: r.requestedBy.name, matter: r.matter?.title ?? "非案件事项" }, fallback(r.id, r.status === "ISSUED" ? "完成开票" : r.status === "REJECTED" ? "驳回开票" : "审批通过", r.processedById, r.processedAt, r.processedBy?.name, r.processNote));
  for (const r of seals) {
    const types = r.sealTypes?.length ? r.sealTypes : [r.sealType];
    const badges = types.map((t) => SEAL_TYPE_LABELS[t] ?? t);
    add({
      id: r.id, action: "SEAL_APPROVE", refiled:!!r._count?.resubmissions, approvalRequestId: r.approvalRequestId ?? null,
      itemBadges: badges.length > 1 ? badges : undefined,
      sealMeta: {
        sealType: r.sealType, sealTypes: types, sealDocTypeId: r.sealDocTypeId ?? null,
        matterId: r.matterId ?? null, matterCategory: r.matter?.category ?? null, requestedById: r.requestedById
      },
      title: r.documentTitle, status: r.status === "APPROVED" ? "WAITING_STAMP" : r.status,
      submittedAt: r.requestedAt, requesterId: r.requestedById, requester: r.requestedBy.name, matter: r.matter?.title ?? "非案件事项"
    }, [...fallback(r.id, r.status === "REJECTED" ? "驳回用章" : "审批通过", r.approvedById, r.approvedAt, r.approvedBy?.name, r.approveNote), ...fallback(r.id, "完成盖章回填", r.stampedById, r.stampedAt, r.stampedByUser?.name)]);
  }

  // 借阅沿用归档审批类型，单独标识，点击前往原借阅面板。仅向当前待签人列出。
  if (!target) {
    const pendingBorrows = await prisma.archiveBorrowRequest.findMany({
      where: { status: "PENDING", archiveRecord: { ...matterScope, status: "APPROVED", matter: { deletedAt: null, teamAccessRestricted: false } },
        approvalRequest: { status: "PENDING", steps: { some: { status: "ACTIVE",
          assignees: { some: { userId: user.id, status: "PENDING" } } } } } },
      select: { id: true, approvalRequestId: true, applicantId: true, applicant: { select: { name: true } },
        createdAt: true, archiveRecord: { select: { archiveNo: true, matter: { select: { title: true } } } } }
    });
    for (const r of pendingBorrows) add({ id: "borrow-" + r.id, action: "ARCHIVE_APPROVE",
      approvalRequestId: r.approvalRequestId, title: "案卷借阅 · " + r.archiveRecord.archiveNo,
      status:"PENDING", submittedAt:r.createdAt, requesterId:r.applicantId, requester:r.applicant.name,
      matter:r.archiveRecord.matter.title });
  }

  // 批量附加统一审批单步骤进度与历史参与人
  const reqIds = [...new Set(rows.map((r) => r.approvalRequestId).filter((id): id is string => Boolean(id)))];
  if (hasUnifiedTables && reqIds.length) {
    const reqs = await prisma.approvalRequest.findMany({
      where: { id: { in: reqIds } },
      select: {
        id: true, submittedAt: true, completedAt: true, _count:{select:{refilings:true}},
        steps: {
          orderBy: { stepOrder: "asc" },
          select: {
            stepOrder: true, signMode: true, status: true, activatedAt: true,
            assignees: { select: { userId: true, status: true, user: { select: { active:true, name:true } } } }
          }
        }
      }
    });
    const reqMap = new Map(reqs.map((q) => [q.id, q]));
    for (const row of rows) {
      if (!row.approvalRequestId) continue;
      const req = reqMap.get(row.approvalRequestId);
      if (!req) continue;
      if (req.submittedAt) row.submittedAt = req.submittedAt;
      if (req._count?.refilings) row.refiled = true;
      if (row.status.startsWith("WAITING_") && req.completedAt) row.waitingFrom = req.completedAt;
      const execSteps = req.steps.filter((s) => s.status !== "SKIPPED");
      const activeIdx = execSteps.findIndex((s) => s.status === "ACTIVE");
      if (activeIdx >= 0) {
        const st = execSteps[activeIdx];
        if (row.status === "PENDING") {
          row.waitingFrom = st.activatedAt ?? row.submittedAt;
          row.pendingNames = st.assignees.filter(a=>a.status==="PENDING" && a.user?.active)
            .map(a=>a.user.name).join("、") || "请管理员核对审批人";
        }
        const doneCount = st.assignees.filter((a) => a.status === "APPROVED").length;
        const modeText = st.signMode === "AND" && st.assignees.length > 1 ? ` · 并签 ${doneCount}/${st.assignees.length}` : st.signMode === "OR" && st.assignees.length > 1 ? " · 或签" : "";
        row.stepSummary = `第 ${activeIdx + 1}/${execSteps.length} 步${modeText}`;
      }
      for (const s of req.steps) {
        for (const a of s.assignees) {
          if (["APPROVED", "REJECTED", "RETURNED"].includes(a.status) && !row.participantIds.includes(a.userId)) {
            row.participantIds.push(a.userId);
          }
        }
      }
    }
  }

  const terminations = matterId === undefined ? await executionTerminations(prisma)
    : await prisma.executionTermination.findMany({
        where: { OR: [{ invoiceId: { in: invoices.map(r => r.id) } }, { sealId: { in: seals.map(r => r.id) } }] },
        select: { invoiceId: true, sealId: true, status: true, createdAt: true },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
  for (const row of rows) {
    if (row.status.startsWith("WAITING_")) row.waitingFrom ??= row.processedAt ?? row.submittedAt;
    if (row.action!=="INVOICE_APPROVE" && row.action!=="SEAL_APPROVE") continue;
    const terms = terminations.filter(t=>(row.action==="INVOICE_APPROVE"?t.invoiceId:t.sealId)===row.id);
    const pending = terms.find(t=>t.status==="PENDING");
    if (terms.some(t=>t.status==="CONFIRMED")) row.status="EXECUTION_TERMINATED";
    else if (pending) {
      row.status="TERMINATION_PENDING";
      row.waitingFrom=pending.createdAt;
    }
  }
  return rows;
}

export async function approvalRecordAccess(user: { id: string; role: string; systemRole: string; managerAuthorized?: boolean }, row: ApprovalRecord) {
  let task: ApprovalWorkspaceRow["task"] = null;
  if (row.status === "PENDING") {
    if (row.approvalRequestId) {
      if (await canUserActOnApprovalRequest(user.id, row.approvalRequestId)) task = "approve";
    } else if (await canApproveItem(user.id, row.action, row.id)) {
      task = "approve";
    }
  }
  if (row.id.startsWith("borrow-")) return {task,readable:!!task};
  if (row.action === "REIMBURSE_APPROVE") {
    // 非待审已在上游按身份及财务范围筛选。待审还须逐单排除既无任务也无财务权的旁观人。
    const readable = row.expenseVisibleTo === user.id || !!task || row.requesterId === user.id || row.participantIds.includes(user.id) ||
      !!await prisma.reimbursement.count({ where:{id:row.id,...participantScope(user)} });
    return { task, readable };
  }
  if (row.status === "WAITING_INVOICE" && await canExecuteInvoice(user.id, row.id)) task = "issue";
  if (row.status === "WAITING_STAMP") {
    if (Boolean(row.approvalRequestId || row.sealMeta?.sealDocTypeId) && row.sealMeta && await isUnifiedApprovalEnabled("SEAL_STAMP")) {
      if (await canUserStampSealUnified(user.id, {
        sealType: row.sealMeta.sealType,
        sealTypes: row.sealMeta.sealTypes,
        sealDocTypeId: row.sealMeta.sealDocTypeId,
        matterId: row.sealMeta.matterId,
        matter: row.sealMeta.matterCategory ? { category: row.sealMeta.matterCategory } : null,
        requestedById: row.sealMeta.requestedById
      })) task = "stamp";
    } else if (await canApproveItem(user.id, "SEAL_STAMP", row.id)) {
      task = "stamp";
    }
  }
  const terminationAccess=row.status==='TERMINATION_PENDING'&&await canResolveTermination(prisma,user.id,row.action==='INVOICE_APPROVE'?'INVOICE':'SEAL',row.id);
  if(terminationAccess)task="terminate";
  const canManagerCancelSeal = row.action === "SEAL_APPROVE" && row.status === "PENDING" && isManager(user);
  return { task, readable: terminationAccess || canManagerCancelSeal || isSystemAdmin(user) || row.requesterId === user.id || row.intakeOwnerId === user.id || row.participantIds.includes(user.id) || task !== null };
}

export async function requireApprovalRecord(user: { id: string; role: string; systemRole: string; managerAuthorized?: boolean }, input: { action: ApprovalAction; id: string }) {
  const row = (await loadApprovalRecords(user,input))[0];
  if (!row) throw new ActionError("审批申请不存在或不可查看");
  const access = await approvalRecordAccess(user, row);
  if (!access.readable) throw new ActionError("审批申请不存在或不可查看");
  return { row, ...access };
}

// 仅供已通过案件业务权限的详情页调用，逐单沿用审批中心的可见性。
// 不向客户端传递审核历史、参与人列表或完整申请对象。
export async function listMatterApprovals(user: Viewer & { systemRole: string }, matterId: string) {
  if (!matterId) return [];
  const records = await loadApprovalRecords(user, { matterId });
  const rows = await Promise.all(records.map(async row => {
    const { readable, task } = await approvalRecordAccess(user, row);
    if (!readable) return null;
    const mine = row.requesterId === user.id;
    const pending = row.status === "PENDING" || row.status === "TERMINATION_PENDING" || row.status.startsWith("WAITING_");
    const returned = ["RETURNED", "REJECTED", "NEEDS_REVISION", "DRAFT"].includes(row.status);
    return {
      id: row.id, action: row.action, title: row.title, status: row.status,
      requester: row.requester, submittedAt: row.submittedAt, task, mine, pending,
      detail: pending ? [row.stepSummary, mine && row.pendingNames ? "待签人 " + row.pendingNames : null].filter(Boolean).join(" · ")
        : mine && returned ? row.returnReason || row.history.filter(h => h.decision).at(-1)?.note : null,
      refile: mine && row.action === "REIMBURSE_APPROVE" && !row.refiled && refileStatuses.includes(row.status)
    };
  }));
  return rows.filter(row => row !== null).sort((a, b) =>
    Number(!!b.task) - Number(!!a.task) || Number(b.pending) - Number(a.pending)
    || b.submittedAt.getTime() - a.submittedAt.getTime()
  );
}
