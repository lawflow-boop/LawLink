import { availableApproverWhere, bindingFields, bindingRequired } from "./availability";
import { scopeFor } from "@/lib/roles/catalog";
import { matterAssociationFilter } from "@/lib/permissions";
import { Prisma, type ApprovalAction, type MatterCategory } from "@prisma/client";
import { resolveRoleUser } from "@/lib/roles/service";
import { prisma } from "@/lib/prisma";
import { matchesApprovalRule, mayApproveSelf, type ApprovalContext } from "./rules";
import { ActionError } from "@/lib/action-error";
export type ApprovalDb = Prisma.TransactionClient;
export const APPROVAL_SETTING_KEY = "approvalAuthorization";
export async function approvalSettings(db: ApprovalDb = prisma) {
  const setting = await db.systemSetting.findUnique({ where: { key: APPROVAL_SETTING_KEY } });
  const value = setting?.value as { enabled?: boolean; allowSelfApproval?: boolean } | null;
  // enabled 是只读策略状态；历史配置不能恢复角色审批。
  return { enabled: true as const, allowSelfApproval: value?.allowSelfApproval === true };
}
export type ReimbursementRouteInfo = {
  route: "TEAM_LEADER" | "DESIGNATED";
  reason: "PUBLIC_EXPENSE" | "NO_TEAM" | "TEAM_LEADER_SELF" | "TEAM_MEMBER";
  leaderNames: string[];
  approvers: { id: string; name: string }[];
  blockCode: "NO_DESIGNATED_GROUP" | "ONLY_SELF_DESIGNATED" | "NO_TEAM_LEADER_AUTH" | null;
  blockMessage: string | null;
};

/**
 * 报销审批路由解析（2026-12-25 方案 A，禁止自审、去掉 PRINCIPAL_LAWYER 硬编码）：
 * 1. 有有效团队且申请人非负责人 → 案件报销路由给该团队负责人（须命中对应案类的 REIMBURSE_APPROVE 规则）；
 * 2. 独立律师（无有效团队）、团队负责人本人的案件报销、所级公共费用 → 路由给所级指定审批组
 *    （规则为 REIMBURSE_APPROVE + NON_CASE 的启用权限组成员，排除申请人本人）。
 */
export async function resolveReimbursementRoute(
  requesterId: string,
  category: MatterCategory | null,
  db: ApprovalDb = prisma
): Promise<ReimbursementRouteInfo> {
  let route: "TEAM_LEADER" | "DESIGNATED" = "DESIGNATED";
  let reason: ReimbursementRouteInfo["reason"] = "PUBLIC_EXPENSE";
  let teams: { id: string; leaderId: string; leader: { id: string; name: string; active: boolean; role: string; totpEnabled: boolean; totpEnforced: boolean } }[] = [];

  if (category) {
    teams = await db.team.findMany({
      where: {
        active: true,
        OR: [
          { leaderId: requesterId },
          { members: { some: { active: true, userId: requesterId } } }
        ]
      },
      select: {
        id: true,
        leaderId: true,
        leader: { select: { id: true, name: true, active: true, role: true, ...bindingFields } }
      }
    });
    if (!teams.length) {
      route = "DESIGNATED";
      reason = "NO_TEAM";
    } else if (teams.some(t => t.leaderId === requesterId)) {
      route = "DESIGNATED";
      reason = "TEAM_LEADER_SELF";
    } else {
      route = "TEAM_LEADER";
      reason = "TEAM_MEMBER";
    }
  }

  if (route === "DESIGNATED") {
    const rules = await db.approvalPermissionRule.findMany({
      where: {
        active: true,
        action: "REIMBURSE_APPROVE",
        caseScope: "NON_CASE",
        group: { active: true }
      },
      select: {
        group: {
          select: {
            members: {
              where: { active: true, user: availableApproverWhere() },
              select: { user: { select: { id: true, name: true, role: true } } }
            }
          }
        }
      }
    });
    const uniqueUsers = new Map<string, { id: string; name: string; role: string }>();
    for (const rule of rules) {
      for (const m of rule.group.members) {
        if (!uniqueUsers.has(m.user.id)) uniqueUsers.set(m.user.id, m.user);
      }
    }
    const candidates: { id: string; name: string }[] = [];
    for (const u of uniqueUsers.values()) {
      if ((await resolveRoleUser(u.id, u.role, db)).enabled) {
        candidates.push({ id: u.id, name: u.name });
      }
    }
    candidates.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    const approvers = candidates.filter(u => u.id !== requesterId);
    if (!approvers.length) {
      if (!candidates.length) {
        return {
          route, reason, leaderNames: [], approvers: [],
          blockCode: "NO_DESIGNATED_GROUP",
          blockMessage: "未配置所级指定审批组（请在「审批权限」中配置「报销审批 · 非案件事项」权限组并分配有效成员），暂无法提交"
        };
      }
      return {
        route, reason, leaderNames: [], approvers: [],
        blockCode: "ONLY_SELF_DESIGNATED",
        blockMessage: "所级指定报销审批人仅有你本人，报销禁止自审，请联系管理员在「报销审批 · 非案件事项」权限组中增配其他审批人后再提交"
      };
    }
    return { route, reason, leaderNames: [], approvers, blockCode: null, blockMessage: null };
  }

  const uniqueLeaders = new Map<string, (typeof teams)[number]["leader"]>();
  for (const t of teams) {
    if (!uniqueLeaders.has(t.leader.id)) uniqueLeaders.set(t.leader.id, t.leader);
  }
  const leaderNames = [...uniqueLeaders.values()].map(l => l.name);
  const approvers: { id: string; name: string }[] = [];
  const ctx: ApprovalContext = { action: "REIMBURSE_APPROVE", category, requesterId };
  for (const leader of uniqueLeaders.values()) {
    if (!leader.active || bindingRequired(leader) || leader.id === requesterId) continue;
    if (!(await resolveRoleUser(leader.id, leader.role, db)).enabled) continue;
    const rules = await db.approvalPermissionRule.findMany({
      where: {
        active: true,
        action: "REIMBURSE_APPROVE",
        group: { active: true, members: { some: { userId: leader.id, active: true } } }
      }
    });
    if (rules.some(rule => matchesApprovalRule(rule, ctx))) {
      approvers.push({ id: leader.id, name: leader.name });
    }
  }
  approvers.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  if (!approvers.length) {
    return {
      route, reason, leaderNames, approvers: [],
      blockCode: "NO_TEAM_LEADER_AUTH",
      blockMessage: leaderNames.length
        ? `所属团队负责人（${leaderNames.join("、")}）尚未获授该案件类别的报销审批权限，暂无法提交，请联系管理员在「审批权限」中配置`
        : "所属团队负责人尚未获授该案件类别的报销审批权限，暂无法提交，请联系管理员配置"
    };
  }
  return { route, reason, leaderNames, approvers, blockCode: null, blockMessage: null };
}

export async function canApproveContext(userId: string, context: ApprovalContext, db: ApprovalDb = prisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { active: true, role: true, ...bindingFields } });
  if (!user?.active || bindingRequired(user) || !(await resolveRoleUser(userId, user.role, db)).enabled) return false;
  const settings = await approvalSettings(db);
  if (context.sealType) {
    const config = await db.sealTypeConfig.findUnique({ where: { type: context.sealType } });
    if (!config?.enabled) return false;
    const purpose = context.purposeId ? await db.sealPurposeConfig.findUnique({ where: { id: context.purposeId } }) : null;
    if (!purpose?.active || !purpose.allowedSealTypes.includes(context.sealType)) return false;
  }
  if (!mayApproveSelf(userId, context, settings.allowSelfApproval)) return false;
  const rules = await db.approvalPermissionRule.findMany({ where: {
    active: true, action: context.action, group: { active: true, members: { some: { userId, active: true } } }
  } });
  if (context.action === "REIMBURSE_APPROVE") {
    if (!context.requesterId) return false;
    let useDesignated = !context.category;
    if (context.category) {
      const teams = await db.team.findMany({
        where: {
          active: true,
          OR: [
            { leaderId: context.requesterId },
            { members: { some: { active: true, userId: context.requesterId } } }
          ]
        },
        select: { leaderId: true }
      });
      if (!teams.length || teams.some(t => t.leaderId === context.requesterId)) {
        useDesignated = true;
      } else if (!teams.some(t => t.leaderId === userId)) {
        return false;
      }
    }
    return rules.some(rule => matchesApprovalRule(rule, useDesignated ? { ...context, category: null } : context));
  }
  return rules.some(rule => matchesApprovalRule(rule, context));
}
export async function approvalContextFor(action: ApprovalAction, id: string, db: ApprovalDb = prisma): Promise<ApprovalContext> {
  const base = { action, category: null, requesterId: null } as ApprovalContext;
  if (action === "REIMBURSE_APPROVE") {
    const row = await db.reimbursement.findUniqueOrThrow({ where: { id }, select: {
      applicantId: true, matter: { select: { category: true } }
    } });
    return { ...base, category: row.matter?.category ?? null, requesterId: row.applicantId };
  }
  if (action === "INTAKE_APPROVE") {
    const row = await db.intake.findUniqueOrThrow({ where: { id }, select: { category: true, createdById: true } });
    return { ...base, category: row.category, requesterId: row.createdById };
  }
  if (action === "DOCUMENT_APPROVE") {
    const row = await db.document.findUniqueOrThrow({ where: { id, deletedAt: null }, select: {
      uploadedById: true, matter: { select: { category: true } }, intake: { select: { category: true } }
    } });
    return { ...base, category: row.matter?.category ?? row.intake?.category ?? null, requesterId: row.uploadedById };
  }
  if (action === "ARCHIVE_APPROVE") {
    const row = await db.archiveRecord.findUniqueOrThrow({ where: { id }, select: { archivedById: true, matter: { select: { category: true } } } });
    return { ...base, category: row.matter.category, requesterId: row.archivedById };
  }
  if (action === "INVOICE_APPROVE") {
    const row = await db.invoiceRequest.findUniqueOrThrow({ where: { id }, select: { requestedById: true, matter: { select: { category: true } } } });
    return { ...base, category: row.matter?.category ?? null, requesterId: row.requestedById };
  }
  const row = await db.sealRequest.findUniqueOrThrow({ where: { id }, select: { requestedById: true, sealType: true, purposeConfigId: true, matter: { select: { category: true } } } });
  return { ...base, category: row.matter?.category ?? null, requesterId: row.requestedById, sealType: row.sealType, purposeId: row.purposeConfigId };
}
export async function canApproveItem(userId: string, action: ApprovalAction, id: string, db: ApprovalDb = prisma) {
  return canApproveContext(userId, await approvalContextFor(action, id, db), db);
}
export async function assertApprovalItem(userId: string, action: ApprovalAction, id: string, db: ApprovalDb = prisma) {
  if (!await canApproveItem(userId, action, id, db)) throw new ActionError("未获授此事项的审批权限，或申请人不能审批本人申请");
}
export async function approvalRecipients(context: ApprovalContext, db: ApprovalDb = prisma) {
  const users = await db.user.findMany({ where: { active: true }, select: { id: true } });
  const checks = await Promise.all(users.map(async user => await canApproveContext(user.id, context, db) ? user.id : null));
  return checks.filter((id): id is string => id !== null);
}
export async function requireApprovalRoute(context: ApprovalContext, db: ApprovalDb = prisma) {
  if (!(await approvalRecipients(context, db)).length) throw new ActionError("此事项尚无可审批人员，请联系管理员配置审批权限后再提交");
}
export async function approvalTransaction<T>(fn: (db: ApprovalDb) => Promise<T>, retrySerialization = false) {
  try {
    return await prisma.$transaction(async db => {
      // 与授权变更共用事务锁，确保撤权与审批具有明确的提交先后顺序。
      await db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(72606101)`;
      return fn(db);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 20000 });
  } catch (error) {
    // 仅纯数据库送审事务允许重试。等待事务锁时取得的旧快照可能被 PostgreSQL 判定为序列化冲突。
    if (retrySerialization && error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" || (error.code === "P2010" && String(error.meta?.code) === "40001"))) {
      return approvalTransaction(fn);
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P2025"].includes(error.code)) {
      throw new ActionError("权限或申请状态已发生变化，请刷新后重新处理");
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2010" && ["40001","40P01"].includes(String(error.meta?.code))) {
        throw new ActionError("权限或申请状态已发生变化，请刷新后重新处理");
      }
      if (error.code === "P2002" && error.meta?.modelName === "Reimbursement") {
        throw new ActionError("该票号或主票已提交报销，请勿重复提交");
      }
      if (error.code === "P2002") throw new ActionError("名称已存在，请使用其他名称");
      throw new ActionError("审批权限或处理结果未能保存，请稍后重试；如持续失败，请联系管理员检查数据库");
    }
    throw error;
  }
}
export async function approvalAudit(db: ApprovalDb, userId: string, action: string, targetId: string, detail: Prisma.InputJsonValue = {}) {
  const targetType = action.startsWith("USER_") ? "User"
    : action.startsWith("APPROVAL_ROUTE_") ? "ApprovalRoute"
    : action === "APPROVAL_SUBMIT" || action === "APPROVAL_STEP_DECIDE" || action === "APPROVAL_CANCEL" ? "ApprovalRequest"
    : action.startsWith("SEAL_DOC_TYPE_") ? "SealDocType"
    : action.startsWith("REIMBURSE_") ? "Reimbursement"
    : action.startsWith("INTAKE_") ? "Intake"
    : action.startsWith("DOCUMENT_") ? "Document"
    : action.startsWith("ARCHIVE_") ? "ArchiveRecord"
    : action.startsWith("INVOICE_") ? "InvoiceRequest"
    : action.startsWith("SEAL_PURPOSE_") ? "SealPurposeConfig"
    : action.startsWith("SEAL_") ? "SealRequest"
    : action === "APPROVAL_PERMISSION_GROUP_SAVE" ? "ApprovalPermissionGroup" : "SystemSetting";
  await db.auditLog.create({ data: { userId, action, targetType, targetId, detail } });
}

/** 开票执行独立于审批：自定义岗位仅能执行已批准且在授权范围内的申请。 */
export async function canExecuteInvoice(userId: string, id: string, db: ApprovalDb = prisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { active: true, role: true, ...bindingFields } });
  if (!user?.active || bindingRequired(user)) return false;
  if (user.role !== "CUSTOM") return canApproveItem(userId, "INVOICE_APPROVE", id, db);
  const access = await resolveRoleUser(userId, user.role, db);
  const scope = access.enabled ? scopeFor(access, "invoices.process") : undefined;
  if (!scope) return false;
  return Boolean(await db.invoiceRequest.count({ where: { id, status: "APPROVED", ...(scope === "ALL" ? {} : { matter: { deletedAt: null, ...matterAssociationFilter(userId) } }) } }));
}
