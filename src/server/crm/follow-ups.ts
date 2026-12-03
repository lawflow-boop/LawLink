"use server";

import { revalidatePath } from "next/cache";
import { ActionError } from "@/lib/action-error";
import {
  assertAssignableOwner,
  canWriteSalesLead,
  salesLeadVisibilityFilter,
} from "@/lib/crm/access";
import { requireCrmSession } from "@/lib/crm/session";
import { prisma } from "@/lib/prisma";
import { resolveRoleUser } from "@/lib/roles/service";
import { auditTx } from "@/server/audit";
import {
  completeFollowUpSchema,
  createFollowUpSchema,
  type CompleteFollowUpInput,
  type CreateFollowUpInput,
} from "./schemas";

function notificationPriority(priority: number) {
  if (priority === 2) return "HIGH" as const;
  if (priority === 1) return "NORMAL" as const;
  return "LOW" as const;
}

export async function createSalesFollowUp(input: CreateFollowUpInput) {
  const { session } = await requireCrmSession("crm.write");
  const data = createFollowUpSchema.parse(input);
  const assigneeId = data.assigneeId ?? session.user.id;

  const followUp = await prisma.$transaction(async (tx) => {
    const lead = await tx.salesLead.findFirst({
      where: {
        AND: [
          { id: data.salesLeadId },
          salesLeadVisibilityFilter(
            session.user.id,
            session.user.role,
            session.user.rolePermissions,
            session.user.managerAuthorized,
          ),
        ],
      },
      select: { id: true, ownerId: true, title: true },
    });
    if (!lead) throw new ActionError("销售机会不存在或无权操作");
    if (
      !canWriteSalesLead(
        {
          id: session.user.id,
          role: session.user.role,
          rolePermissions: session.user.rolePermissions,
          managerAuthorized: session.user.managerAuthorized,
        },
        lead,
      )
    ) {
      throw new ActionError("无权操作该销售机会");
    }

    if (assigneeId !== session.user.id) {
      const target = await tx.user.findUnique({
        where: { id: assigneeId },
        select: { active: true, role: true },
      });
      if (!target) throw new ActionError("跟进接收人不存在");
      const targetRole = await resolveRoleUser(assigneeId, target.role, tx);
      if (!targetRole.enabled) throw new ActionError("销售账号已停用");
      assertAssignableOwner({ active: target.active, ...targetRole });
      if (
        !canWriteSalesLead(
          {
            id: assigneeId,
            role: targetRole.role,
            rolePermissions: targetRole.rolePermissions,
            managerAuthorized: targetRole.managerAuthorized,
          },
          lead,
        )
      ) {
        throw new ActionError("跟进接收人无权查看该销售机会");
      }
    }

    const created = await tx.clientFollowUp.create({
      data: {
        salesLeadId: data.salesLeadId,
        assigneeId,
        type: data.type,
        title: data.title,
        dueAt: data.dueAt,
        priority: data.priority,
        createdById: session.user.id,
      },
      select: { id: true },
    });

    const earliest = await tx.clientFollowUp.aggregate({
      where: { salesLeadId: data.salesLeadId, status: "PENDING" },
      _min: { dueAt: true },
    });
    await tx.salesLead.update({
      where: { id: data.salesLeadId },
      data: { nextFollowUpAt: earliest._min.dueAt },
    });

    if (assigneeId !== session.user.id) {
      await tx.notification.create({
        data: {
          userId: assigneeId,
          type: "SYSTEM",
          priority: notificationPriority(data.priority),
          title: "新的客户跟进任务",
          content: `${lead.title}：${data.title}`,
          href: `/crm/leads/${data.salesLeadId}`,
          refType: "ClientFollowUp",
          refId: created.id,
        },
      });
    }

    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_FOLLOW_UP_CREATE",
      targetType: "SalesLead",
      targetId: data.salesLeadId,
      detail: {
        followUpId: created.id,
        assigneeId,
        type: data.type,
        title: data.title,
        dueAt: data.dueAt.toISOString(),
        priority: data.priority,
      },
    });

    return created;
  });

  revalidatePath("/crm");
  revalidatePath("/crm/follow-ups");
  revalidatePath(`/crm/leads/${data.salesLeadId}`);
  return { ok: true as const, id: followUp.id };
}

export async function completeSalesFollowUp(input: CompleteFollowUpInput) {
  const { session } = await requireCrmSession("crm.write");
  const data = completeFollowUpSchema.parse(input);
  const completedAt = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const followUp = await tx.clientFollowUp.findFirst({
      where: { id: data.followUpId },
      select: {
        id: true,
        salesLeadId: true,
        status: true,
        salesLead: { select: { ownerId: true } },
      },
    });
    if (!followUp || followUp.status !== "PENDING") {
      throw new ActionError("跟进任务不存在或已处理");
    }
    if (
      !canWriteSalesLead(
        {
          id: session.user.id,
          role: session.user.role,
          rolePermissions: session.user.rolePermissions,
          managerAuthorized: session.user.managerAuthorized,
        },
        followUp.salesLead,
      )
    ) {
      throw new ActionError("无权操作该销售机会");
    }

    const updated = await tx.clientFollowUp.updateMany({
      where: { id: data.followUpId, status: "PENDING" },
      data: {
        status: "DONE",
        completedAt,
        result: data.result,
      },
    });
    if (updated.count !== 1) {
      throw new ActionError("跟进任务已被其他人处理，请刷新后重试");
    }

    const earliest = await tx.clientFollowUp.aggregate({
      where: { salesLeadId: followUp.salesLeadId, status: "PENDING" },
      _min: { dueAt: true },
    });
    await tx.salesLead.update({
      where: { id: followUp.salesLeadId },
      data: { nextFollowUpAt: earliest._min.dueAt },
    });

    await auditTx(tx, {
      userId: session.user.id,
      action: "CRM_FOLLOW_UP_COMPLETE",
      targetType: "SalesLead",
      targetId: followUp.salesLeadId,
      detail: {
        followUpId: followUp.id,
        completedAt: completedAt.toISOString(),
      },
    });

    return {
      id: followUp.id,
      salesLeadId: followUp.salesLeadId,
      nextFollowUpAt: earliest._min.dueAt,
    };
  });

  revalidatePath("/crm");
  revalidatePath("/crm/follow-ups");
  revalidatePath(`/crm/leads/${result.salesLeadId}`);
  return {
    ok: true as const,
    id: result.id,
    nextFollowUpAt: result.nextFollowUpAt,
  };
}
