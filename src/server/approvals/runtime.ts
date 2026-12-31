import { notifyApprovalBlock } from "@/lib/approvals/availability";
import { randomUUID } from "node:crypto";
import type { ApprovalAction, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ActionError } from "@/lib/action-error";
import { shParts } from "@/lib/ui/sh-time";
import { approvalAudit, approvalSettings, type ApprovalDb } from "@/lib/approvals/service";
import {
  isUserRoleEnabled,
  resolveApprovalPlan,
  resolveSealStampEligibleUsers,
  type PlanItemSpec
} from "@/lib/approvals/engine";

async function generateApprovalCode(db: ApprovalDb): Promise<string> {
  const year = shParts(new Date()).y;
  const key = `approval-counter-${year}`;
  const existing = await db.systemSetting.findUnique({ where: { key } });
  const next = ((existing?.value as { value?: number } | null)?.value ?? 0) + 1;
  await db.systemSetting.upsert({
    where: { key },
    create: { key, value: { value: next } },
    update: { value: { value: next } }
  });
  return `APR-${year}-${String(next).padStart(5, "0")}`;
}

export type CreateApprovalRequestInput = {
  title: string;
  requesterId: string;
  matterId?: string | null;
  intakeId?: string | null;
  preferredTeamId?: string | null;
  priorRequestId?: string | null;
  bizType: string;
  bizId: string;
  items: (PlanItemSpec & { subKey?: string })[];
};

export type CreatedApprovalResult = {
  requestId: string;
  code: string;
  activeAssigneeIds: string[];
  stepCount: number;
  teamId: string | null;
  isTeamAffair: boolean;
};

/**
 * 在调用方的 approvalTransaction 事务内创建统一审批单、事项与锁定后的步骤链。
 * 调用方在事务外或事务内使用返回的 activeAssigneeIds 发送「当前激活步」通知。
 */
export async function createApprovalRequestTx(
  db: ApprovalDb,
  input: CreateApprovalRequestInput
): Promise<CreatedApprovalResult> {
  const plan = await resolveApprovalPlan(db, {
    requesterId: input.requesterId,
    matterId: input.matterId,
    intakeId: input.intakeId,
    preferredTeamId: input.preferredTeamId,
    items: input.items
  });

  const code = await generateApprovalCode(db);
  const now = new Date();
  const request = await db.approvalRequest.create({
    data: {
      code,
      title: input.title.slice(0, 200),
      requesterId: input.requesterId,
      matterId: input.matterId ?? null,
      isTeamAffair: plan.team.isTeamAffair,
      teamId: plan.team.teamId,
      status: "PENDING",
      priorRequestId: input.priorRequestId ?? null,
      submittedAt: now
    }
  });

  // 为每个事项生成稳定 ID，供步骤 itemIds 引用
  const itemKeyToId = new Map<string, string>();
  const createdItems: { id: string; key: string }[] = [];
  for (let idx = 0; idx < plan.items.length; idx++) {
    const resolved = plan.items[idx];
    const spec = input.items[idx];
    const itemId = randomUUID();
    itemKeyToId.set(resolved.key, itemId);
    createdItems.push({ id: itemId, key: resolved.key });
    await db.approvalItem.create({
      data: {
        id: itemId,
        requestId: request.id,
        action: resolved.action,
        bizType: input.bizType,
        bizId: input.bizId,
        subKey: spec.subKey ?? "",
        matchedRouteId: resolved.routeId,
        matchSnapshot: {
          label: resolved.label,
          routeName: resolved.routeName,
          signMode: resolved.signMode,
          usedDirectorDefault: resolved.usedDirectorDefault,
          sealType: resolved.sealType ?? null,
          sealDocTypeId: resolved.sealDocTypeId ?? null,
          matterCategory: resolved.matterCategory ?? null,
          isTeamAffair: plan.team.isTeamAffair,
          teamName: plan.team.teamName
        } as Prisma.InputJsonValue,
        status: "PENDING"
      }
    });
  }

  let activeAssigneeIds: string[] = [];
  for (const step of plan.steps) {
    const mappedItemIds = step.itemKeys
      .map((k) => itemKeyToId.get(k))
      .filter((id): id is string => Boolean(id));
    const skipReason = step.skipReason ?? (step.mergedTeamLeader ? "兼团队负责人与所级审批" : null);
    const createdStep = await db.approvalStep.create({
      data: {
        requestId: request.id,
        stepOrder: step.stepOrder,
        stage: step.stage,
        signMode: step.signMode,
        itemIds: mappedItemIds,
        status: step.status,
        skipReason,
        activatedAt: step.status === "ACTIVE" ? now : null,
        completedAt: step.status === "SKIPPED" ? now : null
      }
    });

    for (const userId of step.userIds) {
      await db.approvalStepAssignee.create({
        data: {
          stepId: createdStep.id,
          userId,
          status: step.status === "SKIPPED" ? "SKIPPED" : "PENDING",
          decidedAt: step.status === "SKIPPED" ? now : null
        }
      });
    }

    if (step.status === "ACTIVE") {
      activeAssigneeIds = [...step.userIds];
    }
  }

  await approvalAudit(db, input.requesterId, "APPROVAL_SUBMIT", request.id, {
    code,
    bizType: input.bizType,
    bizId: input.bizId,
    actions: [...new Set(input.items.map((i) => i.action))],
    isTeamAffair: plan.team.isTeamAffair,
    teamId: plan.team.teamId,
    stepCount: plan.steps.length,
    activeAssigneeIds
  });

  return {
    requestId: request.id,
    code,
    activeAssigneeIds,
    stepCount: plan.steps.length,
    teamId: plan.team.teamId,
    isTeamAffair: plan.team.isTeamAffair
  };
}

export type StepDecisionKind = "APPROVE" | "REJECT" | "RETURN";

export type StepDecisionResult = {
  outcome: "STEP_PARTIAL" | "STEP_ADVANCED" | "REQUEST_APPROVED" | "REQUEST_REJECTED" | "REQUEST_RETURNED";
  stepId: string;
  stepOrder: number;
  nextAssigneeIds: string[];
  cancelledAssigneeIds: string[];
  selfApproved: boolean;
  requesterId: string;
  code: string;
  title: string;
};

/**
 * 审批单步骤决策（在 approvalTransaction 内调用）：
 * 锁定 ApprovalRequest，复核用户有效性、当前激活步骤与自审规则，推进或终结整单。
 */
export async function decideApprovalStepTx(
  db: ApprovalDb,
  input: {
    approvalRequestId: string;
    userId: string;
    decision: StepDecisionKind;
    note?: string | null;
  }
): Promise<StepDecisionResult> {
  if (!(await isUserRoleEnabled(input.userId, db))) {
    throw new ActionError("当前账号无法审批，请核对岗位及双步验证绑定状态");
  }

  await db.$queryRaw`SELECT id FROM "ApprovalRequest" WHERE id=${input.approvalRequestId} FOR UPDATE`;
  const request = await db.approvalRequest.findUnique({
    where: { id: input.approvalRequestId },
    include: {
      items: true,
      steps: {
        orderBy: { stepOrder: "asc" },
        include: { assignees: true }
      }
    }
  });
  if (!request) throw new ActionError("审批单不存在");
  if (request.status !== "PENDING") throw new ActionError("该审批单已处理或已撤回，请刷新");

  const activeStep = request.steps.find((s) => s.status === "ACTIVE");
  if (!activeStep) throw new ActionError("当前没有可处理的审批步骤");

  const myAssignment = activeStep.assignees.find(
    (a) => a.userId === input.userId && a.status === "PENDING"
  );
  if (!myAssignment) {
    throw new ActionError("当前未轮到你审批，或你已处理此步骤");
  }

  // 自审复核：报销硬性禁止，其余事项复核全所开关
  const isReimbursement = request.items.some((i) => i.action === "REIMBURSE_APPROVE");
  const selfApproved = request.requesterId === input.userId;
  if (selfApproved) {
    if (isReimbursement) throw new ActionError("报销申请严禁本人审批");
    const settings = await approvalSettings(db);
    if (!settings.allowSelfApproval) throw new ActionError("当前系统禁止审批本人申请");
  }

  const now = new Date();
  const cleanNote = (input.note ?? "").trim().slice(0, 500) || null;
  const assigneeStatus =
    input.decision === "APPROVE" ? "APPROVED" : input.decision === "REJECT" ? "REJECTED" : "RETURNED";

  await db.approvalStepAssignee.update({
    where: { id: myAssignment.id },
    data: { status: assigneeStatus, note: cleanNote, decidedAt: now }
  });

  if (input.decision === "REJECT" || input.decision === "RETURN") {
    const stepStatus = input.decision === "REJECT" ? "REJECTED" : "RETURNED";
    const reqStatus = stepStatus;
    const cancelledAssigneeIds = activeStep.assignees
      .filter((a) => a.id !== myAssignment.id && a.status === "PENDING")
      .map((a) => a.userId);

    await db.approvalStepAssignee.updateMany({
      where: { stepId: activeStep.id, id: { not: myAssignment.id }, status: "PENDING" },
      data: { status: "SKIPPED", decidedAt: now }
    });
    await db.approvalStep.update({
      where: { id: activeStep.id },
      data: { status: stepStatus, completedAt: now }
    });
    const waitingStepIds = request.steps.filter((s) => s.status === "WAITING").map((s) => s.id);
    if (waitingStepIds.length) {
      await db.approvalStep.updateMany({
        where: { id: { in: waitingStepIds } },
        data: { status: "SKIPPED", completedAt: now }
      });
      await db.approvalStepAssignee.updateMany({
        where: { stepId: { in: waitingStepIds }, status: "PENDING" },
        data: { status: "SKIPPED", decidedAt: now }
      });
    }
    await db.approvalItem.updateMany({
      where: { requestId: request.id },
      data: { status: reqStatus }
    });
    await db.approvalRequest.update({
      where: { id: request.id },
      data: { status: reqStatus, completedAt: now, revision: { increment: 1 } }
    });

    await approvalAudit(db, input.userId, "APPROVAL_STEP_DECIDE", request.id, {
      stepId: activeStep.id,
      stepOrder: activeStep.stepOrder,
      decision: input.decision,
      note: cleanNote ?? "",
      itemIds: activeStep.itemIds,
      selfApproved
    });

    return {
      outcome: input.decision === "REJECT" ? "REQUEST_REJECTED" : "REQUEST_RETURNED",
      stepId: activeStep.id,
      stepOrder: activeStep.stepOrder,
      nextAssigneeIds: [],
      cancelledAssigneeIds,
      selfApproved,
      requesterId: request.requesterId,
      code: request.code,
      title: request.title
    };
  }

  // APPROVE 分支：判断当前步骤是否完成
  let stepDone = false;
  if (activeStep.signMode === "OR" || activeStep.signMode === "SERIAL") {
    stepDone = true;
    // OR 模式下同组其余待审人自动 SKIPPED
    await db.approvalStepAssignee.updateMany({
      where: { stepId: activeStep.id, id: { not: myAssignment.id }, status: "PENDING" },
      data: { status: "SKIPPED", decidedAt: now }
    });
  } else {
    // AND 并签：检查同组是否全部 APPROVED
    const remaining = activeStep.assignees.filter((a) => a.id !== myAssignment.id && a.status !== "APPROVED");
    stepDone = remaining.length === 0;
  }

  if (!stepDone) {
    await db.approvalRequest.update({
      where: { id: request.id },
      data: { revision: { increment: 1 } }
    });
    await approvalAudit(db, input.userId, "APPROVAL_STEP_DECIDE", request.id, {
      stepId: activeStep.id,
      stepOrder: activeStep.stepOrder,
      decision: "APPROVE",
      stepDone: false,
      note: cleanNote ?? "",
      itemIds: activeStep.itemIds,
      selfApproved
    });
    return {
      outcome: "STEP_PARTIAL",
      stepId: activeStep.id,
      stepOrder: activeStep.stepOrder,
      nextAssigneeIds: [],
      cancelledAssigneeIds: [],
      selfApproved,
      requesterId: request.requesterId,
      code: request.code,
      title: request.title
    };
  }

  // 当前步完成
  await db.approvalStep.update({
    where: { id: activeStep.id },
    data: { status: "APPROVED", completedAt: now }
  });

  const nextStep = request.steps.find((s) => s.status === "WAITING");
  if (nextStep) {
    await db.approvalStep.update({
      where: { id: nextStep.id },
      data: { status: "ACTIVE", activatedAt: now }
    });
    await db.approvalRequest.update({
      where: { id: request.id },
      data: { revision: { increment: 1 } }
    });

    const nextAssigneeIds = nextStep.assignees.map((a) => a.userId);
    // 只通知仍可处理的审批人。受阻时保留锁定的原链，提示管理员核查。
    const activeNext: string[] = [];
    for (const uid of nextAssigneeIds) {
      if (await isUserRoleEnabled(uid, db)) activeNext.push(uid);
    }
    if (!activeNext.length || (nextStep.signMode !== "OR" && activeNext.length !== nextAssigneeIds.length)) {
      await notifyApprovalBlock(db,
        `审批单 ${request.code} 第 ${nextStep.stepOrder} 步缺少可用审批人。请核对账号、岗位和双步验证绑定。原审批链保持不变。`, request.id);
    }

    await approvalAudit(db, input.userId, "APPROVAL_STEP_DECIDE", request.id, {
      stepId: activeStep.id,
      stepOrder: activeStep.stepOrder,
      decision: "APPROVE",
      stepDone: true,
      nextStepOrder: nextStep.stepOrder,
      note: cleanNote ?? "",
      itemIds: activeStep.itemIds,
      selfApproved
    });

    return {
      outcome: "STEP_ADVANCED",
      stepId: activeStep.id,
      stepOrder: activeStep.stepOrder,
      nextAssigneeIds: activeNext,
      cancelledAssigneeIds: [],
      selfApproved,
      requesterId: request.requesterId,
      code: request.code,
      title: request.title
    };
  }

  // 所有步骤全部完成 → 整单生效
  await db.approvalItem.updateMany({
    where: { requestId: request.id },
    data: { status: "APPROVED" }
  });
  await db.approvalRequest.update({
    where: { id: request.id },
    data: { status: "APPROVED", completedAt: now, revision: { increment: 1 } }
  });
  await approvalAudit(db, input.userId, "APPROVAL_STEP_DECIDE", request.id, {
    stepId: activeStep.id,
    stepOrder: activeStep.stepOrder,
    decision: "APPROVE",
    stepDone: true,
    requestCompleted: true,
    note: cleanNote ?? "",
    itemIds: activeStep.itemIds,
    selfApproved
  });

  return {
    outcome: "REQUEST_APPROVED",
    stepId: activeStep.id,
    stepOrder: activeStep.stepOrder,
    nextAssigneeIds: [],
    cancelledAssigneeIds: [],
    selfApproved,
    requesterId: request.requesterId,
    code: request.code,
    title: request.title
  };
}

/** 撤回 / 代撤在途审批单。 */
export async function cancelApprovalRequestTx(
  db: ApprovalDb,
  input: {
    approvalRequestId: string;
    userId: string;
    reason: string;
    onBehalfOf?: boolean;
  }
): Promise<{ cancelledAssigneeIds: string[]; requesterId: string; code: string; title: string }> {
  await db.$queryRaw`SELECT id FROM "ApprovalRequest" WHERE id=${input.approvalRequestId} FOR UPDATE`;
  const request = await db.approvalRequest.findUnique({
    where: { id: input.approvalRequestId },
    include: {
      steps: { include: { assignees: true } }
    }
  });
  if (!request) throw new ActionError("审批单不存在");
  if (request.status !== "PENDING") throw new ActionError("仅待审批的申请可撤回");

  const now = new Date();
  const activeStep = request.steps.find((s) => s.status === "ACTIVE");
  const cancelledAssigneeIds = activeStep
    ? activeStep.assignees.filter((a) => a.status === "PENDING").map((a) => a.userId)
    : [];

  const openStepIds = request.steps
    .filter((s) => s.status === "ACTIVE" || s.status === "WAITING")
    .map((s) => s.id);
  if (openStepIds.length) {
    await db.approvalStep.updateMany({
      where: { id: { in: openStepIds } },
      data: { status: "CANCELLED", completedAt: now }
    });
    await db.approvalStepAssignee.updateMany({
      where: { stepId: { in: openStepIds }, status: "PENDING" },
      data: { status: "SKIPPED", decidedAt: now }
    });
  }
  await db.approvalItem.updateMany({
    where: { requestId: request.id },
    data: { status: "CANCELLED" }
  });
  await db.approvalRequest.update({
    where: { id: request.id },
    data: { status: "CANCELLED", completedAt: now, revision: { increment: 1 } }
  });

  await approvalAudit(db, input.userId, "APPROVAL_CANCEL", request.id, {
    reason: input.reason.trim().slice(0, 500),
    onBehalfOf: Boolean(input.onBehalfOf)
  });

  return {
    cancelledAssigneeIds,
    requesterId: request.requesterId,
    code: request.code,
    title: request.title
  };
}

/** 查询用户是否曾参与过某审批单（已审批/驳回/退回）。 */
export async function hasUserDecidedApprovalRequest(
  userId: string,
  approvalRequestId: string,
  db: ApprovalDb = prisma
): Promise<boolean> {
  const hit = await db.approvalStepAssignee.findFirst({
    where: {
      userId,
      status: { in: ["APPROVED", "REJECTED", "RETURNED"] },
      step: { requestId: approvalRequestId }
    },
    select: { id: true }
  });
  return Boolean(hit);
}

/** 盖章回填资格（统一引擎）：支持多章合单。 */
export async function canUserStampSealUnified(
  userId: string,
  seal: {
    sealType: string;
    sealTypes?: string[];
    sealDocTypeId?: string | null;
    matterId?: string | null;
    matter?: { category: Prisma.MatterScalarFieldEnum | string } | null;
    requestedById: string;
  },
  db: ApprovalDb = prisma
): Promise<boolean> {
  if (!(await isUserRoleEnabled(userId, db))) return false;
  const types = (seal.sealTypes?.length ? seal.sealTypes : [seal.sealType]) as never[];
  const eligible = await resolveSealStampEligibleUsers(db, {
    sealTypes: types,
    sealDocTypeId: seal.sealDocTypeId ?? null,
    matterId: seal.matterId ?? null,
    matterCategory: (seal.matter?.category ?? null) as never,
    requesterId: seal.requestedById
  });
  return eligible.includes(userId);
}

export type ApprovalTimelineView = {
  requestId: string;
  code: string;
  status: string;
  isTeamAffair: boolean;
  teamName: string | null;
  items: {
    id: string;
    action: ApprovalAction;
    label: string;
    routeName: string;
    status: string;
  }[];
  steps: {
    id: string;
    stepOrder: number;
    stage: string;
    signMode: string;
    status: string;
    skipReason: string | null;
    itemLabels: string[];
    assignees: {
      userId: string;
      userName: string;
      status: string;
      note: string | null;
      decidedAt: Date | null;
    }[];
  }[];
};

export async function getApprovalTimeline(
  approvalRequestId: string,
  db: ApprovalDb = prisma
): Promise<ApprovalTimelineView | null> {
  if (!(db as unknown as { approvalRequest?: { findUnique?: unknown } }).approvalRequest?.findUnique) {
    return null;
  }
  const req = await db.approvalRequest.findUnique({
    where: { id: approvalRequestId },
    include: {
      team: { select: { name: true } },
      items: { orderBy: { createdAt: "asc" } },
      steps: {
        orderBy: { stepOrder: "asc" },
        include: {
          assignees: {
            orderBy: { id: "asc" },
            include: { user: { select: { id: true, name: true } } }
          }
        }
      }
    }
  });
  if (!req) return null;
  const itemLabelMap = new Map<string, string>();
  const items = req.items.map((it) => {
    const snap = (it.matchSnapshot ?? {}) as Record<string, unknown>;
    const label = typeof snap.label === "string" ? snap.label : it.action;
    const routeName = typeof snap.routeName === "string" ? snap.routeName : "";
    itemLabelMap.set(it.id, label);
    return { id: it.id, action: it.action, label, routeName, status: it.status };
  });

  return {
    requestId: req.id,
    code: req.code,
    status: req.status,
    isTeamAffair: req.isTeamAffair,
    teamName: req.team?.name ?? null,
    items,
    steps: req.steps.map((s) => ({
      id: s.id,
      stepOrder: s.stepOrder,
      stage: s.stage,
      signMode: s.signMode,
      status: s.status,
      skipReason: s.skipReason,
      itemLabels: s.itemIds.map((id) => itemLabelMap.get(id) ?? id),
      assignees: s.assignees.map((a) => ({
        userId: a.userId,
        userName: a.user.name,
        status: a.status,
        note: a.note,
        decidedAt: a.decidedAt
      }))
    }))
  };
}

/** 批量发送系统内通知（自动去重并排除操作者本人）。 */
export async function notifyApprovalUsersTx(
  db: ApprovalDb,
  input: {
    userIds: string[];
    excludeUserId?: string | null;
    title: string;
    content?: string;
    href: string;
    refType: string;
    refId: string;
    priority?: "NORMAL" | "HIGH" | "URGENT";
  }
) {
  const targets = [...new Set(input.userIds)].filter((id) => id && id !== input.excludeUserId);
  if (!targets.length) return;
  await db.notification.createMany({
    data: targets.map((userId) => ({
      userId,
      type: "SYSTEM" as const,
      priority: input.priority ?? "HIGH",
      title: input.title,
      content: input.content,
      href: input.href,
      refType: input.refType,
      refId: input.refId
    }))
  });
}
