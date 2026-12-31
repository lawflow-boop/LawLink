"use server";
/**
 * 归档案卷借阅（F-6，docs/ARCHIVE-BORROW-PLAN-20260921.md）：申请 → 审批 →
 * 限时可读 → 归还/到期，全程审计。归档不可变。默认在线预览，下载须批准人单独勾选。
 *
 * - 审批资格复用 ARCHIVE_APPROVE 规则（含自审批排除——申请人不能批自己的借阅）；
 * - 限时：批准即 accessUntil（默认 30 天），读取路径经 mayBorrowDocument
 *   实时校验卷内材料，到期读取即失效；
 * - 到期提醒走 F-1 台账（ARCHIVE_BORROW / OFFSET -3、0），审批时登记未来时刻行，
 *   投递器复核借阅单仍有效后送达；归还/驳回即作废未投递行。
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { createNotification } from "@/server/notifications/create";
import { approvalTransaction, canApproveContext } from "@/lib/approvals/service";
import { canUserActOnApprovalRequest, isUnifiedApprovalEnabled } from "@/lib/approvals/engine";
import { createApprovalRequestTx, decideApprovalStepTx, notifyApprovalUsersTx } from "@/server/approvals/runtime";
import { activeBorrow, borrowLinks, borrowOptions } from "@/lib/archive/borrow-access";
import { matterSummary, matterSummarySelect, summarySearch } from "@/server/matters/summary";
import { hasCustomPermission, scopeFor } from "@/lib/roles/catalog";
import { isManager } from "@/lib/permissions";
import { registerReminderDelivery, voidPendingDeliveries } from "@/server/reminders/ledger";
import { shDayKey } from "@/lib/ui/sh-time";
import { ActionError } from "@/lib/action-error";

const createSchema = z.object({
  archiveRecordId: z.string().cuid(),
  reason: z.string().min(5, "请填写借阅事由（至少 5 字）").max(500),
  scope: z.enum(["WHOLE_VOLUME", "LISTED"]).default("WHOLE_VOLUME"),
  documentIds: z.array(z.string()).max(50).optional()
});

const decideSchema = z.object({
  id: z.string().cuid(),
  revision: z.number().int().nonnegative(),
  decision: z.enum(["APPROVED", "REJECTED"]),
  rejectReason: z.string().max(500).optional(),
  allowDownload: z.boolean().default(false),
  days: z.number().int().min(1).max(180).optional()
});

/** 有效借阅资格：已批准、未归还、未到期（读取路径实时调用） */
export async function hasActiveBorrowGrant(userId: string, archiveRecordId: string): Promise<boolean> {
  if ((await requireSession("personal")).user.id !== userId) return false;
  const row = await prisma.archiveBorrowRequest.findFirst({
    where: { archiveRecordId, ...activeBorrow(userId) },
    select: { id: true }
  });
  return Boolean(row);
}

/** 到期自动失效（读取入口顺带收敛，无需独立 cron） */
async function expireOverdue(): Promise<number> {
  const r = await prisma.archiveBorrowRequest.updateMany({
    where: { status: "APPROVED", accessUntil: { lt: new Date() } },
    data: { status: "EXPIRED" }
  });
  return r.count;
}

/** 待审取数窗口：大于展示窗口，避免逐条资格过滤把本人该审的挤出（见 listArchiveBorrows） */
const PENDING_SCAN_LIMIT = 200;
const PENDING_DISPLAY_LIMIT = 50;

const borrowSelect = {
  id: true, documentIds: true, status: true, reason: true, scope: true, revision: true, approvalRequestId: true,
  decidedAt: true, rejectReason: true, accessUntil: true, returnedAt: true, createdAt: true,
  applicant: { select: { id: true, name: true } },
  approver: { select: { id: true, name: true } },
  archiveRecord: {
    select: {
      id: true, checklistJson: true,
      matter: { select: { id: true, internalCode: true, title: true, category: true } }
    }
  }
} as const;

export type BorrowRow = {
  files: ReturnType<typeof borrowLinks>;
  id: string; status: string; reason: string; scope: string; revision: number;
  decidedAt: Date | null; rejectReason: string | null; accessUntil: Date | null; returnedAt: Date | null; createdAt: Date;
  applicant: { id: string; name: string };
  approver: { id: string; name: string } | null;
  archiveRecord: { id: string; matter: { internalCode: string; title: string } };
};

/** 归档台账页数据：我的借阅 + 待我审批（含审批资格标记）与在途清单 */
export async function listArchiveBorrows(focus?: string): Promise<{
  expiredNow: number;
  mine: BorrowRow[];
  pending: BorrowRow[];
  currentUserId: string;
}> {
  const session = await requireSession("personal");
  const expiredNow = await expireOverdue();
  const archiveRecord = { status: "APPROVED" as const, matter: { deletedAt: null, teamAccessRestricted: false } };
  const [mine, pending] = await Promise.all([
    prisma.archiveBorrowRequest.findMany({
      where: { applicantId: session.user.id, archiveRecord },
      orderBy: { createdAt: "desc" }, take: 50, select: borrowSelect
    }),
    // 审批资格是逐条异步判定（canApproveContext），无法下推为 where 条件：
    // 取数窗口必须大于展示窗口，否则待审总量超过窗口时，本人有资格审的条目
    // 会被无资格条目挤出取数结果而永不可见（第七轮体检）。
    prisma.archiveBorrowRequest.findMany({
      where: { status: "PENDING", archiveRecord, OR: [
        { approvalRequestId: null },
        { approvalRequest: { status: "PENDING", steps: { some: { status: "ACTIVE",
          assignees: { some: { userId: session.user.id, status: "PENDING" } } } } } }
      ] },
      orderBy: { createdAt: "asc" }, take: PENDING_SCAN_LIMIT, select: borrowSelect
    })
  ]);
  // 从统一待办跳来时，即使目标在展示窗口以外也要可达。后续照常校验当前签署资格。
  if (typeof focus === "string" && /^[a-z0-9_-]{1,100}$/i.test(focus)) {
    const existing = pending.findIndex(row => row.id === focus);
    if (existing >= 0) pending.unshift(...pending.splice(existing, 1));
    else {
      const target = await prisma.archiveBorrowRequest.findFirst({
        where: { id: focus, status: "PENDING", archiveRecord }, select: borrowSelect
      });
      if (target) pending.unshift(target);
    }
  }
  // 审批资格逐条判定（ARCHIVE_APPROVE 规则；自审批排除由 canApproveContext 内含的
  // mayApproveSelf 按 allowSelfApproval 判定——2026-09-21 全流程验收发现此前在此硬编码
  // 排除本人，单人例外开启时「待我审批」无入口而执行端可批，展示与执行口径分裂）
  const pendingWithFlag = await Promise.all(pending.map(async (row) => ({
    ...row,
    canDecide: row.approvalRequestId
      ? await canUserActOnApprovalRequest(session.user.id, row.approvalRequestId)
      : await canApproveContext(session.user.id, {
          action: "ARCHIVE_APPROVE",
          category: row.archiveRecord.matter.category,
          requesterId: row.applicant.id
        })
  })));
  function present(row: typeof mine[number], mineOnly: boolean): BorrowRow {
    const { documentIds, archiveRecord, ...fields } = row;
    const { checklistJson, matter: { internalCode, title } } = archiveRecord;
    const files = mineOnly && row.status === "APPROVED" && !row.returnedAt && row.accessUntil && row.accessUntil > new Date()
      ? borrowLinks({ scope: row.scope, documentIds, archiveRecord: { checklistJson } }) : [];
    return { ...fields, archiveRecord: { id: archiveRecord.id, matter: { internalCode, title } }, files };
  }
  return {
    expiredNow,
    mine: mine.map(r => present(r, true)),
    pending: pendingWithFlag.filter(r => r.canDecide).slice(0, PENDING_DISPLAY_LIMIT).map(r => present(r, false)),
    currentUserId: session.user.id
  };
}

export async function createArchiveBorrow(input: z.input<typeof createSchema>) {
  const session = await requireSession("personal");
  const data = createSchema.parse(input);
  const record = await prisma.archiveRecord.findUnique({
    where: { id: data.archiveRecordId, matter: { deletedAt: null, teamAccessRestricted: false } },
    select: {
      id: true, status: true,
      matter: { select: { id: true, deletedAt: true, internalCode: true, title: true, category: true } }
    }
  });
  if (!record || record.matter.deletedAt) throw new ActionError("归档记录不存在");
  if (record.status !== "APPROVED") throw new ActionError("仅正式归档（审批通过）的案卷可申请借阅");
  // 申请人须对该案具备常规可见性（借阅开放的是归档访问，不是全所案件正文）
  const visible = await prisma.matter.findFirst({
    where: { id: record.matter.id, deletedAt: null, teamAccessRestricted: false },
    select: { id: true }
  });
  if (!visible) throw new ActionError("仅对该案件具备可见性的成员可申请借阅");
  if (data.scope === "LISTED" && (!data.documentIds || data.documentIds.length === 0)) {
    throw new ActionError("指定材料范围时至少选择一份材料");
  }
  // 在途去重：同案同申请人已有待审或未到期借阅
  const active = await prisma.archiveBorrowRequest.findFirst({
    where: {
      archiveRecordId: record.id,
      applicantId: session.user.id,
      OR: [{ status: "PENDING" }, { status: "APPROVED", accessUntil: { gte: new Date() } }]
    },
    select: { id: true }
  });
  if (active) throw new ActionError("该案卷已有在途借阅（待审或未到期），请先等待处理或归还");

  const unified = await isUnifiedApprovalEnabled("ARCHIVE_APPROVE");
  let createdId: string;
  if (unified) {
    createdId = await approvalTransaction(async (tx) => {
      const created = await tx.archiveBorrowRequest.create({
        data: {
          archiveRecordId: record.id,
          applicantId: session.user.id,
          reason: data.reason,
          scope: data.scope,
          documentIds: data.documentIds ?? undefined
        }
      });
      const req = await createApprovalRequestTx(tx, {
        title: `归档借阅 · ${record.matter.title}`,
        requesterId: session.user.id,
        matterId: record.matter.id,
        bizType: "ARCHIVE_BORROW",
        bizId: created.id,
        items: [{ key: "borrow", action: "ARCHIVE_APPROVE", label: "归档借阅审批", matterCategory: record.matter.category }]
      });
      await tx.archiveBorrowRequest.update({ where: { id: created.id }, data: { approvalRequestId: req.requestId } });
      await notifyApprovalUsersTx(tx, {
        userIds: req.activeAssigneeIds,
        excludeUserId: session.user.id,
        title: "新的归档借阅申请待审批",
        content: `${record.matter.internalCode} · ${record.matter.title}`,
        href: `/archive?borrow=${created.id}#borrow-${created.id}`,
        refType: "ArchiveBorrow",
        refId: created.id,
        priority: "HIGH"
      });
      return created.id;
    });
  } else {
    const created = await prisma.archiveBorrowRequest.create({
      data: {
        archiveRecordId: record.id,
        applicantId: session.user.id,
        reason: data.reason,
        scope: data.scope,
        documentIds: data.documentIds ?? undefined
      }
    });
    createdId = created.id;
  }
  await audit({
    userId: session.user.id,
    action: "ARCHIVE_BORROW_REQUEST",
    targetType: "ArchiveBorrowRequest",
    targetId: createdId,
    detail: { archiveRecordId: record.id, matterId: record.matter.id, scope: data.scope }
  });
  return { ok: true, id: createdId };
}

export async function decideArchiveBorrow(input: z.input<typeof decideSchema>) {
  const session = await requireSession("personal");
  const data = decideSchema.parse(input);
  const row = await prisma.archiveBorrowRequest.findUnique({
    where: { id: data.id },
    select: {
      id: true, status: true, revision: true, applicantId: true, documentIds: true, approvalRequestId: true,
      archiveRecord: { select: { id: true, archiveNo: true, matter: { select: { id: true, internalCode: true, title: true, category: true } } } }
    }
  });
  if (!row) throw new ActionError("借阅申请不存在");
  if (row.status !== "PENDING") throw new ActionError("该申请已被处理");
  if (data.decision === "REJECTED" && !data.rejectReason?.trim()) throw new ActionError("驳回请填写理由");

  const now = new Date();
  const days = data.days ?? 30;
  let finalDecision = true;

  if (row.approvalRequestId) {
    await approvalTransaction(async (tx) => {
      const res = await decideApprovalStepTx(tx, {
        approvalRequestId: row.approvalRequestId!,
        userId: session.user.id,
        decision: data.decision === "APPROVED" ? "APPROVE" : "REJECT",
        note: data.rejectReason ?? ""
      });
      if (res.outcome === "STEP_PARTIAL" || res.outcome === "STEP_ADVANCED") {
        finalDecision = false;
        if (res.nextAssigneeIds.length) {
          await notifyApprovalUsersTx(tx, {
            userIds: res.nextAssigneeIds,
            excludeUserId: session.user.id,
            title: "归档借阅审批已流转至您处理",
            content: `${row.archiveRecord.archiveNo} · ${row.archiveRecord.matter.title}`,
            href: `/archive?borrow=${row.id}#borrow-${row.id}`,
            refType: "ArchiveBorrow",
            refId: row.id,
            priority: "HIGH"
          });
        }
        return;
      }
      const updated = await tx.archiveBorrowRequest.updateMany({
        where: { id: row.id, status: "PENDING", revision: data.revision, archiveRecord: { status: "APPROVED", matter: { deletedAt: null, teamAccessRestricted: false } } },
        data: res.outcome === "REQUEST_APPROVED"
          ? { status: "APPROVED", documentIds: { ids: borrowOptions(row.documentIds).ids, download: data.allowDownload }, approverId: session.user.id, decidedAt: now, accessUntil: new Date(now.getTime() + days * 86_400_000), revision: data.revision + 1 }
          : { status: "REJECTED", approverId: session.user.id, decidedAt: now, rejectReason: data.rejectReason ?? null, revision: data.revision + 1 }
      });
      if (updated.count !== 1) throw new ActionError("申请已被其他人处理，请刷新后重试");
    });
    if (!finalDecision) {
      revalidatePath("/archive");
      revalidatePath("/approvals");
      return { ok: true, pendingNextStep: true };
    }
  } else {
    // 审批资格：ARCHIVE_APPROVE 规则 + 自审批排除（canApproveContext 内含 mayApproveSelf）
    const qualified = await canApproveContext(session.user.id, {
      action: "ARCHIVE_APPROVE",
      category: row.archiveRecord.matter.category,
      requesterId: row.applicantId
    });
    if (!qualified) throw new ActionError("未获授归档（借阅）审批权限，或不能审批本人申请");
    const updated = await prisma.archiveBorrowRequest.updateMany({
      where: { id: row.id, status: "PENDING", revision: data.revision, archiveRecord: { status: "APPROVED", matter: { deletedAt: null, teamAccessRestricted: false } } },
      data: data.decision === "APPROVED"
        ? { status: "APPROVED", documentIds: { ids: borrowOptions(row.documentIds).ids, download: data.allowDownload }, approverId: session.user.id, decidedAt: now, accessUntil: new Date(now.getTime() + days * 86_400_000), revision: data.revision + 1 }
        : { status: "REJECTED", approverId: session.user.id, decidedAt: now, rejectReason: data.rejectReason ?? null, revision: data.revision + 1 }
    });
    if (updated.count !== 1) throw new ActionError("申请已被其他人处理，请刷新后重试");
  }

  await audit({
    userId: session.user.id,
    action: data.decision === "APPROVED" ? "ARCHIVE_BORROW_APPROVE" : "ARCHIVE_BORROW_REJECT",
    targetType: "ArchiveBorrowRequest",
    targetId: row.id,
    detail: { allowDownload: data.decision === "APPROVED" && data.allowDownload, days: data.decision === "APPROVED" ? days : undefined, rejectReason: data.rejectReason }
  });
  await createNotification({
    userId: row.applicantId,
    type: "SYSTEM",
    priority: data.decision === "APPROVED" ? "HIGH" : "NORMAL",
    title: data.decision === "APPROVED" ? `借阅已批准：${row.archiveRecord.matter.title}` : `借阅被驳回：${row.archiveRecord.matter.title}`,
    content: data.decision === "APPROVED"
      ? `${row.archiveRecord.archiveNo} 可在线查阅至 ${shDayKey(new Date(now.getTime() + days * 86_400_000))}，阅毕请在归档台账标记归还。`
      : `驳回理由：${data.rejectReason}`,
    href: "/archive",
    refType: "ArchiveBorrow",
    refId: row.id
  });

  if (data.decision === "APPROVED") {
    // 到期提醒走台账：T-3 与到期日各登记一行（registeredAt＝应发动的一刻，
    // 未来时刻行由投递器 sweep 自然到期送达），归还时作废
    const until = new Date(now.getTime() + days * 86_400_000);
    for (const offset of [-3, 0]) {
      const due = new Date(until.getTime() + offset * 86_400_000);
      if (due.getTime() <= now.getTime()) continue; // 短期借阅跳过已过期档
      await registerReminderDelivery({
        objectType: "ARCHIVE_BORROW",
        objectId: row.id,
        kind: "OFFSET",
        offset,
        channel: "IN_APP",
        dayKey: shDayKey(due),
        userId: row.applicantId
      }, prisma, due); // 未来档位：registeredAt＝应发时刻，到点才由投递器送达
    }
  }
  revalidatePath("/archive");
  revalidatePath("/approvals");
  return { ok: true };
}

export async function returnArchiveBorrow(id: string) {
  const session = await requireSession("personal");
  const row = await prisma.archiveBorrowRequest.findUnique({
    where: { id },
    select: { id: true, status: true, applicantId: true, approverId: true, archiveRecord: { select: { archiveNo: true } } }
  });
  if (!row) throw new ActionError("借阅单不存在");
  if (row.status !== "APPROVED") throw new ActionError("仅已批准的借阅可标记归还");
  if (row.applicantId !== session.user.id && row.approverId !== session.user.id) {
    throw new ActionError("仅借阅人或审批人可标记归还");
  }
  await prisma.archiveBorrowRequest.update({
    where: { id },
    data: { status: "RETURNED", returnedAt: new Date() }
  });
  // 未投递的到期提醒随归还作废
  await voidPendingDeliveries("ARCHIVE_BORROW", [id], "CANCELLED", "BORROW_RETURNED");
  await audit({
    userId: session.user.id,
    action: "ARCHIVE_BORROW_RETURN",
    targetType: "ArchiveBorrowRequest",
    targetId: id,
    detail: { archiveNo: row.archiveRecord.archiveNo }
  });
  revalidatePath("/archive");
  revalidatePath("/approvals");
  return { ok: true };
}

/** 借阅申请前的案卷检索（最小披露：仅归档记录键及案件概要） */
export async function searchArchiveForBorrow(q: string) {
  const session = await requireSession("personal");
  const term = q.trim();
  if (term.length < 2) return [];
  const rows = await prisma.archiveRecord.findMany({
    where: {
      status: "APPROVED",
      matter: { deletedAt: null, teamAccessRestricted: false, ...summarySearch(term) }
    },
    orderBy: { id: "desc" }, take: 10,
    select: { id: true, matter: { select: matterSummarySelect } }
  });
  // 借阅检索可跨本人经办范围查到全所已归档案卷（借阅功能的前提），故检索行为
  // 本身留痕：只记检索词与命中数，不记命中的案名（第七轮体检 P3-6）。
  await audit({
    userId: session.user.id,
    action: "ARCHIVE_BORROW_SEARCH",
    targetType: "ArchiveRecord",
    targetId: "",
    detail: { term, hits: rows.length }
  });
  return rows.map(r => ({ id: r.id, matter: matterSummary(r.matter) }));
}

/** 归档台账页数据（页面已放开为登录可进）：archive.read 持有者另见详情范围内的台账 */
export async function listArchivePageData(focus?: string) {
  const session = await requireSession("personal");
  // 归档台账全所授权仅认行政职务或自定义 archive.read:ALL；逐案仍受详情范围限制，借阅独立开放。
  const hasArchiveRead = session.user.role === "CUSTOM"
    ? scopeFor(session.user, "archive.read") === "ALL"
    : isManager(session.user);
  const canListArchive = hasCustomPermission(session.user, "archive.read");
  const borrows = await listArchiveBorrows(focus);
  return { hasArchiveRead, canListArchive, currentUserId: session.user.id, borrows };
}
