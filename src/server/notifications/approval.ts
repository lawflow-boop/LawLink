import { approvalContextFor, approvalRecipients } from "@/lib/approvals/service";
import type { ApprovalAction } from "@prisma/client";
import { approvalHref } from "@/lib/approvals/workspace";
// 内部 helper：仅供 server action / cron 调用，不做鉴权。
// 不能标 "use server"，否则任何客户端可直接调用给审批角色伪造通知。
import type { NotificationPriority, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/server/notifications/create";
import { ActionError } from "@/lib/action-error";

type ApprovalNotificationInput = {
  roles: UserRole[];
  excludeUserId?: string;
  title: string;
  content?: string;
  href: string;
  refType: string;
  refId: string;
  priority?: NotificationPriority;
};

type DirectApprovalNotificationInput = Omit<ApprovalNotificationInput, "roles"> & {
  userIds: string[];
};

async function notifyUsers(input: DirectApprovalNotificationInput) {
  const uniqueUserIds = Array.from(new Set(input.userIds)).filter(
    (id) => id && id !== input.excludeUserId
  );
  if (uniqueUserIds.length === 0) return;

  await Promise.all(
    uniqueUserIds.map((userId) =>
      createNotification({
        userId,
        type: "SYSTEM",
        priority: input.priority ?? "HIGH",
        title: input.title,
        content: input.content,
        href: input.href,
        refType: input.refType,
        refId: input.refId
      })
    )
  );
}

export async function notifyRoleApprovers(input: ApprovalNotificationInput) {
  const action: ApprovalAction | undefined = ({ Intake: "INTAKE_APPROVE", Document: "DOCUMENT_APPROVE", ArchiveRecord: "ARCHIVE_APPROVE", InvoiceRequest: "INVOICE_APPROVE" } as Record<string, ApprovalAction>)[input.refType];
  if (action) {
    await notifyUsers({ ...input, href: approvalHref(action, input.refId), userIds: await approvalRecipients(await approvalContextFor(action, input.refId)) });
    return;
  }
  if (input.refType !== "ExternalContact") throw new ActionError("审批事项未配置，无法确定审批人员");
  const roles = Array.from(new Set(input.roles));
  const users = await prisma.user.findMany({
    where: {
      active: true,
      OR: [
        { managerAuthorized: true },
        { role: "CUSTOM", roleDefinition: { active: true, permissions: { some: { permissionKey: "contacts.review", scope: "ALL" } } } },
        ...(roles.length ? [{ role: { in: roles } }] : [])
      ]
    },
    select: { id: true }
  });

  await notifyUsers({
    ...input,
    userIds: users.map((user) => user.id)
  });
}

export async function notifyDirectApprovers(input: DirectApprovalNotificationInput) {
  const users = await prisma.user.findMany({
    where: {
      active: true,
      id: { in: Array.from(new Set(input.userIds)) }
    },
    select: { id: true }
  });

  await notifyUsers({
    ...input,
    userIds: users.map((user) => user.id)
  });
}
