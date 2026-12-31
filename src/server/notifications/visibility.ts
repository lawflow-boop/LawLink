import { canUserActOnApprovalRequest } from "@/lib/approvals/engine";
import { approvalHref } from "@/lib/approvals/workspace";
import type { ApprovalAction } from "@prisma/client";
import { viewExpense } from "@/server/reimbursements/access";
import type { Notification } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { matterReadVisibilityFilter, scheduleMatterFilter, intakeReadVisibilityFilter } from "@/lib/permissions";
import type { RoleUser } from "@/lib/roles/catalog";
import { normalizeMatterParam } from "@/lib/matters/route";

// 历史通知和重试邮件共用。案件链接可能是旧 ID 或内部编号，均以当前授权复核。
export async function visibleNotifications<T extends Pick<Notification, "href" | "refType" | "refId" | "title" | "content">>(
  user: RoleUser & { id: string; systemRole?: string | null }, rows: T[]
) {
  const detail = matterReadVisibilityFilter(user.id, user.role, user.rolePermissions);
  const schedule = scheduleMatterFilter(user);
  const intake = intakeReadVisibilityFilter(user.id, user.role, user.rolePermissions, user.managerAuthorized);
  // 审批通知按当前单据复核。审批权限与案件详情权限相互独立。
  const byType = new Map<string,ApprovalAction>([
    ["Intake","INTAKE_APPROVE"],["Document","DOCUMENT_APPROVE"],["ArchiveRecord","ARCHIVE_APPROVE"],
    ["InvoiceRequest","INVOICE_APPROVE"],["SealRequest","SEAL_APPROVE"]
  ]);
  const batches = new Map<ApprovalAction,Set<string>>();
  const approval = (n:T) => n.href?.startsWith("/approvals") && n.refId ? byType.get(n.refType ?? "") : undefined;
  for (const n of rows) {
    const action = approval(n);
    if (!action || !n.refId) continue;
    const ids = batches.get(action) ?? new Set<string>();
    ids.add(n.refId);
    batches.set(action,ids);
  }
  const readable = new Set<string>();
  if (batches.size) {
    const { loadApprovalRecords, approvalRecordAccess } = await import("@/server/approval-permissions/records");
    const viewer = {...user, systemRole:user.systemRole ?? "NONE"};
    for (const [action,ids] of batches) {
      const records = await loadApprovalRecords(viewer,{action,id:{in:[...ids]}});
      await Promise.all(records.map(async row=>{
        if ((await approvalRecordAccess(viewer,row)).readable) readable.add(action+":"+row.id);
      }));
    }
  }
  async function allowed(n: T) {
    const action = approval(n);
    if (action) return readable.has(action+":"+n.refId);
    const type = n.refType ?? "";
    const id = n.refId;
    const key = n.href?.match(/^\/matters\/([^/?#]+)/)?.[1];
    if (key) {
      const where = /Reminder|Deadline|Hearing|Preservation|WorkResponsibility|Task|Urgent|ServiceEvent/.test(type) ? schedule : detail;
      return prisma.matter.count({ where: { AND: [where, { OR: [{ id: key }, { internalCode: normalizeMatterParam(key) }] }] } });
    }
    if (type === "PreservationRecipientMissing") return false;
    if (!id) return true;
    if (type === "Reimbursement") return !!await viewExpense(prisma,user,id);
    if (type === "MatterCloseArchivePrompt") {
      return prisma.matter.count({ where: { id, deletedAt: null, teamAccessRestricted: false } });
    }
    if (type === "ArchiveClosurePlan") return prisma.matter.count({ where: { id, deletedAt:null,
      OR: [detail, { teamAccessRestricted:false, closurePlan:{financeOwnerId:user.id} }] } });
    if (["Matter", "ArchiveOverdue"].includes(type)) return prisma.matter.count({ where: { id, ...detail } });
    if (type === "MatterHandover") return prisma.matterHandover.count({ where: { id, matter: schedule } });
    if (type === "IntakeUrgentItem") return prisma.intakeUrgentItem.count({ where: { id, OR: [{ matter: schedule }, { matterId: null, intake }] } });
    if (type === "WorkResponsibility") return prisma.workResponsibility.count({ where: { id, OR: [
      { task: { matter: schedule } }, { deadline: { procedure: { matter: schedule } } }, { hearing: { procedure: { matter: schedule } } }
    ] } });
    if (type === "SmsMessage") return prisma.smsMessage.count({ where: { id, OR: [
      { matchedMatter: detail }, { matchedMatterId: null, receivedById: user.id }
    ] } });
    if (type === "ArchiveBorrow") {
      const request = await prisma.archiveBorrowRequest.findFirst({
        where: {id, archiveRecord:{status:"APPROVED",matter:{deletedAt:null,teamAccessRestricted:false}}},
        select: { applicantId:true, approvalRequestId:true, status:true }
      });
      return request && (request.applicantId===user.id || (request.status==="PENDING" && request.approvalRequestId &&
        await canUserActOnApprovalRequest(user.id,request.approvalRequestId)));
    }
    if (type.startsWith("ArchiveBorrow")) return prisma.archiveBorrowRequest.count({
      where: { id, applicantId: user.id, archiveRecord: { matter: { deletedAt: null, teamAccessRestricted: false } } }
    });
    if (type.startsWith("Preservation")) return prisma.preservationProperty.count({
      where: { id, target: { case: { OR: [{ matter: schedule }, { matterId: null, ownerId: user.id }] } } }
    });
    if (type === "DeadlineDraft" || type.endsWith("Deadline")) return prisma.deadline.count({ where: { id, procedure: { matter: schedule } } });
    if (type === "ServiceEvent") return prisma.serviceEvent.count({ where: { id, procedure: { matter: schedule } } });
    if (type.endsWith("Hearing")) return prisma.hearing.count({ where: { id, procedure: { matter: schedule } } });
    if (type === "Task") return prisma.task.count({ where: { id, matter: schedule } });
    if (type === "Intake") return prisma.intake.count({ where: { id, ...intake } });
    return true;
  }
  return Promise.all(rows.map(async n => {
    if (await allowed(n)) {
      if (n.refType === "WorkResponsibility" && n.refId && n.title === "新事项待承接")
        return { ...n, href: "/schedule#work-" + n.refId };
      const action = approval(n);
      if (action && n.refId && n.href === "/approvals") return { ...n, href: approvalHref(action, n.refId) };
      return n;
    }
    if (n.refType === "MatterHandover" && n.refId && await prisma.matterHandover.count({
      where: { id:n.refId,toUserId:user.id,status:"PENDING",emergency:false,
        matter:{deletedAt:null,teamAccessRestricted:false,status:{not:"ARCHIVED"}} }
    })) return { ...n, title:"有案件待您确认交接", content:null, href:"/schedule#transfer-"+n.refId };
    return { ...n, title: "事项权限已变更", content: null, href: null, refType: null, refId: null };
  }));
}
