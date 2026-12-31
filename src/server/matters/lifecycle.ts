"use server";
import {closureReady,closureFacts} from "@/server/archive/closure";
import { isUnifiedApprovalEnabled, resolveApprovalPlan } from "@/lib/approvals/engine";
import { approvalRecipients } from "@/lib/approvals/service";
import { checkRoleMutation } from "@/lib/roles/service";
import { createHash } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { assertMatterWritable } from "@/lib/archive/guard";
import { assertCanLeadMatter, enabledUserWhere } from "@/lib/permissions";
import { revalidateMatter } from "@/server/matters/route";
import { recordTimelineEvent } from "@/server/timeline/record";
import { shDayKey } from "@/lib/ui/sh-time";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { ActionError } from "@/lib/action-error";

const closeMatterSchema = z.object({
  id: z.string().cuid(),
  proofDocumentId: z.string().cuid("请上传或选择本案结案证明"),
  summary: z.string().trim().min(1, "结案小结必填").max(2000)
});

const holdMatterSchema = z.object({
  id: z.string().cuid(),
  reason: z.string().max(500).optional().or(z.literal(""))
});

export type CloseMatterInput = z.infer<typeof closeMatterSchema>;
export type HoldMatterInput = z.infer<typeof holdMatterSchema>;

/**
 * 结案：把案件状态切到 CLOSED，记录结案小结到 TimelineEvent。
 * 服务结束前核对开放程序、待办、保全和未承接交接；财务独立收尾。
 */
export async function closeMatter(input: CloseMatterInput) {
  const session = await requireSession("matters.write");
  const data = closeMatterSchema.parse(input);
  await assertMatterWritable(data.id);
  await assertCanLeadMatter(session.user.id, data.id, "仅案件主办/协办可以结案");

  const closedMatter = await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "matters.write");
    const proof = await tx.document.findFirst({
      where: {
        id: data.proofDocumentId, matterId: data.id, deletedAt: null, isLatest: true,
        path: { not: "" }, size: { gt: 0 },
        ...(!hasCustomPermission(session.user, "documents.read") ? { uploadedById: session.user.id } : {})
      },
      select: { id: true }
    });
    if (!proof) throw new ActionError("请选择本案有效的结案证明文件");
    if(await closureReady(tx)){const f=await closureFacts(tx,data.id);if(f.snapshot.procedures.length||f.snapshot.work.length||f.snapshot.preservations.length||f.snapshot.handovers.length)throw new ActionError("结案前须处理开放程序、事项、保全及未承接交接；移交到新案件的须记明处置结果");}
    const updated = await tx.matter.update({
      where: { id: data.id, deletedAt: null, status: { notIn: ["CLOSED", "ARCHIVED"] } },
      data: {
        status: "CLOSED",
        closedAt: new Date()
      },
      select: {
        id: true,
        internalCode: true,
        firmCaseNo: true,
        title: true,
        category: true,
        teamAccessRestricted: true
      }
    });
    await recordTimelineEvent(tx, {
        matterId: data.id,
        eventType: "MATTER_CLOSED",
        title: "案件已结案",
        refType: "Document", refId: proof.id,
        content: data.summary,
        occurredAt: new Date()
      });
    return updated;
  }, { isolationLevel: "Serializable" });

  // 第4步（阶段三）：结案提示归档岗验收（仅含概要层编号与标题；受限案件不跨经办广播；不自动发起归档审批）
  if (closedMatter && !closedMatter.teamAccessRestricted) {
    try {
      const resolveArchiveApprovers = async (): Promise<string[]> => {
        if (await isUnifiedApprovalEnabled("ARCHIVE_APPROVE")) {
          try {
            const plan = await resolveApprovalPlan(prisma, {
              requesterId: session.user.id,
              matterId: closedMatter.id,
              items: [
                {
                  key: "archive",
                  action: "ARCHIVE_APPROVE",
                  label: "归档审批",
                  matterCategory: closedMatter.category
                }
              ]
            });
            return plan.steps.filter((s) => s.status !== "SKIPPED").flatMap((s) => s.userIds);
          } catch {
            return [];
          }
        }
        return approvalRecipients({
          action: "ARCHIVE_APPROVE",
          category: closedMatter.category,
          requesterId: session.user.id
        });
      };
      const [approvers, archiveReaders] = await Promise.all([
        resolveArchiveApprovers(),
        prisma.user.findMany({
          where: {
            ...enabledUserWhere,
            role: "CUSTOM",
            roleDefinition: { active: true, permissions: { some: { permissionKey: "archive.read", scope: "ALL" } } }
          },
          select: { id: true }
        })
      ]);
      const targets = [...new Set([...approvers, ...archiveReaders.map((u) => u.id)])].filter((uid) => uid !== session.user.id);
      if (targets.length) {
        const dayKey = shDayKey(new Date());
        const caseNo = closedMatter.firmCaseNo?.trim() || closedMatter.internalCode;
        await prisma.notification.createMany({
          skipDuplicates: true,
          data: targets.map((uid) => ({
            id: `archive_accept_${createHash("sha256").update(JSON.stringify([closedMatter.id, dayKey, uid])).digest("hex")}`,
            userId: uid,
            type: "SYSTEM" as const,
            priority: "NORMAL" as const,
            title: "案件已结案，待归档验收",
            content: `${caseNo} · ${closedMatter.title} 已结案，请关注归档材料移交与验收。`,
            href: "/archive",
            refType: "MatterCloseArchivePrompt",
            refId: closedMatter.id
          }))
        });
      }
    } catch (err) {
      console.warn("[closeMatter] 归档岗结案验收提示发送失败", err);
    }
  }

  await audit({
    userId: session.user.id,
    action: "MATTER_CLOSE",
    targetType: "Matter",
    targetId: data.id,
    detail: { summaryLen: data.summary.length, proofDocumentId: data.proofDocumentId }
  });

  await revalidateMatter(data.id);
  revalidatePath("/matters");
  return { ok: true };
}

/**
 * 归档：完整流程见 src/server/archive/actions.ts → archiveMatter
 * 这里不再保留旧的轻量版本（v0.9.4 起统一走 ArchiveWizard）。
 */

/**
 * 重新开放（从 ON_HOLD / CLOSED 回到 IN_PROGRESS）。
 * ARCHIVED 状态不能重新开放（如需更正应走单独的审计流程）。
 */
export async function reopenMatter(id: string) {
  const session = await requireSession("matters.write");
  const matter = await prisma.matter.findUnique({ where: { id }, select: { status: true } });
  if (!matter) throw new ActionError("案件不存在");
  await assertMatterWritable(id);
  await assertCanLeadMatter(session.user.id, id, "仅案件主办/协办可以重新开放案件");
  if (matter.status === "ARCHIVED") {
    throw new ActionError("已归档案件不能重新开放");
  }

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "matters.write");
    await tx.matter.update({
      where: { id },
      data: {
        status: "IN_PROGRESS",
        closedAt: null
      }
    });
    await recordTimelineEvent(tx, {
        matterId: id,
        eventType: "MATTER_REOPENED",
        title: "案件已重新开放",
        occurredAt: new Date()
      });
  });

  await audit({
    userId: session.user.id,
    action: "MATTER_REOPEN",
    targetType: "Matter",
    targetId: id
  });

  await revalidateMatter(id);
  revalidatePath("/matters");
  return { ok: true };
}

/**
 * 暂停案件（客户失联、待补充材料等）。
 */
export async function holdMatter(input: HoldMatterInput) {
  const session = await requireSession("matters.write");
  const data = holdMatterSchema.parse(input);
  await assertMatterWritable(data.id);
  await assertCanLeadMatter(session.user.id, data.id, "仅案件主办/协办可以暂停案件");

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "matters.write");
    await tx.matter.update({
      where: { id: data.id },
      data: { status: "ON_HOLD" }
    });
    await recordTimelineEvent(tx, {
        matterId: data.id,
        eventType: "MATTER_ON_HOLD",
        title: "案件已暂停",
        content: data.reason || undefined,
        occurredAt: new Date()
      });
  });

  await audit({
    userId: session.user.id,
    action: "MATTER_HOLD",
    targetType: "Matter",
    targetId: data.id,
    detail: { reason: data.reason }
  });

  await revalidateMatter(data.id);
  revalidatePath("/matters");
  return { ok: true };
}

/* ---------- v1.x P2 状态轴分离（报告 §6.4 最小版） ---------- */

const completeServiceSchema = z.object({
  id: z.string().cuid(),
  note: z.string().max(500).optional().or(z.literal(""))
});
export type CompleteMatterServiceInput = z.input<typeof completeServiceSchema>;

/**
 * 服务完成（服务轴）。与程序轴（status：办理中/已结案/已归档）分离——
 * 样例 6：一审程序结束不等于律师服务完成；服务完成是主办显式动作，
 * 不自动联动 status，也不校验款项（核销体系独立表达）。
 * UI 入口待 A 线（案件详情操作区）。
 */
export async function completeMatterService(input: CompleteMatterServiceInput) {
  const session = await requireSession("matters.write");
  const data = completeServiceSchema.parse(input);

  const matter = await prisma.matter.findUnique({ where: { id: data.id }, select: { serviceStatus: true } });
  if (!matter) throw new ActionError("案件不存在");
  await assertMatterWritable(data.id);
  await assertCanLeadMatter(session.user.id, data.id, "仅案件主办/协办可以完成服务");
  if (matter.serviceStatus === "SERVICE_COMPLETED") throw new ActionError("服务已完成，请勿重复操作");

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "matters.write");
    await tx.matter.update({
      where: { id: data.id },
      data: { serviceStatus: "SERVICE_COMPLETED" }
    });
    await recordTimelineEvent(tx, {
        matterId: data.id,
        eventType: "MATTER_SERVICE_COMPLETED",
        title: "律师服务已完成",
        content: data.note || undefined,
        occurredAt: new Date()
      });
  });

  await audit({
    userId: session.user.id,
    action: "MATTER_SERVICE_COMPLETE",
    targetType: "Matter",
    targetId: data.id,
    detail: { noteLen: data.note?.length ?? 0 }
  });

  await revalidateMatter(data.id);
  revalidatePath("/matters");
  return { ok: true };
}

/**
 * 撤销服务完成（回 SERVICE_ACTIVE）。仅从服务完成态回退；
 * 程序轴状态不变。已归档案件不可回退（assertMatterWritable 拦截）。
 */
export async function activateMatterService(id: string) {
  const session = await requireSession("matters.write");

  const matter = await prisma.matter.findUnique({ where: { id }, select: { serviceStatus: true } });
  if (!matter) throw new ActionError("案件不存在");
  await assertMatterWritable(id);
  await assertCanLeadMatter(session.user.id, id, "仅案件主办/协办可以恢复服务");
  if (matter.serviceStatus === "SERVICE_ACTIVE") throw new ActionError("服务尚在进行中");

  await prisma.$transaction(async (tx) => {
    await checkRoleMutation(tx, session.user, "matters.write");
    await tx.matter.update({
      where: { id },
      data: { serviceStatus: "SERVICE_ACTIVE" }
    });
    await recordTimelineEvent(tx, {
        matterId: id,
        eventType: "MATTER_SERVICE_ACTIVATED",
        title: "服务已恢复进行中",
        occurredAt: new Date()
      });
  });

  await audit({
    userId: session.user.id,
    action: "MATTER_SERVICE_ACTIVATE",
    targetType: "Matter",
    targetId: id
  });

  await revalidateMatter(id);
  revalidatePath("/matters");
  return { ok: true };
}
