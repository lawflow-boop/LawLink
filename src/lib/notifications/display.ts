import type { Notification, NotificationType } from "@prisma/client";

const labels: Record<NotificationType,string> = {
  PRESERVATION_EXPIRY:"保全到期", HEARING_REMINDER:"开庭", DEADLINE_REMINDER:"期限",
  SEAL_STATUS_CHANGE:"用章", SMS_ARRIVAL:"法院短信", TASK_ASSIGNED:"任务",
  SYSTEM:"系统", ARCHIVE_APPROVED:"归档", ARCHIVE_REJECTED:"归档"
};
const subjects: Record<string,string> = {
  Reimbursement:"报销", SealRequest:"用章", Intake:"收案", Document:"文书",
  ArchiveRecord:"归档", ArchiveBorrow:"借阅", InvoiceRequest:"开票", ApprovalRequest:"审批",
  FeeEntry:"收付", ArchiveClosurePlan:"财务收尾", MatterHandover:"交接", WorkResponsibility:"事项"
};
export function notificationLabel(n:Pick<Notification,"type"|"refType">) {
  return n.type==="SYSTEM" ? subjects[n.refType ?? ""] ?? "系统" : labels[n.type] ?? "系统";
}

export const notificationsChanged = "lawlink:notifications-changed";
