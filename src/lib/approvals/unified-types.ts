import type {
  ApprovalAction,
  ApprovalSignMode,
  ApprovalStepStage,
  MatterCategory,
  SealType
} from "@prisma/client";
import { ActionError } from "@/lib/action-error";

export const UNIFIED_TOGGLES_SETTING_KEY = "unifiedApprovalToggles";
export const FIRM_DIRECTOR_SETTING_KEY = "firmDirectorUserId";
export const LEGACY_LEGAL_REP_SETTING_KEY = "firmLegalRepUserId";

export const ALL_APPROVAL_ACTIONS: ApprovalAction[] = [
  "INTAKE_APPROVE",
  "DOCUMENT_APPROVE",
  "ARCHIVE_APPROVE",
  "INVOICE_APPROVE",
  "SEAL_APPROVE",
  "SEAL_STAMP",
  "REIMBURSE_APPROVE"
];

export const SIGN_MODE_LABELS: Record<ApprovalSignMode, string> = {
  SERIAL: "串行（按序审批）",
  AND: "并签（全部通过）",
  OR: "或签（任一通过）"
};

export const STEP_STAGE_LABELS: Record<ApprovalStepStage, string> = {
  TEAM_LEADER: "团队负责人审批",
  FIRM: "所级审批"
};

export const SEAL_TYPE_LABELS: Record<SealType, string> = {
  OFFICIAL_SEAL: "律师事务所公章",
  CONTRACT_SEAL: "合同专用章",
  FINANCE_SEAL: "财务专用章",
  LEGAL_REP_SEAL: "律所主任章",
  CONTRACT_REVIEW_SEAL: "合同审核章"
};

export const DEFAULT_SEAL_DOC_TYPES = [
  { id: "sdt_legal_opinion", name: "法律意见书", sortOrder: 10 },
  { id: "sdt_due_diligence", name: "尽职调查报告", sortOrder: 20 },
  { id: "sdt_lawyer_letter", name: "律师函", sortOrder: 30 },
  { id: "sdt_complaint", name: "起诉状", sortOrder: 40 },
  { id: "sdt_engagement", name: "委托代理合同", sortOrder: 50 },
  { id: "sdt_poa", name: "授权委托书", sortOrder: 60 },
  { id: "sdt_other", name: "其他", sortOrder: 999 }
] as const;

export type UnifiedApprovalToggles = Record<ApprovalAction, boolean>;

export function defaultUnifiedToggles(): UnifiedApprovalToggles {
  return {
    INTAKE_APPROVE: true,
    DOCUMENT_APPROVE: true,
    ARCHIVE_APPROVE: true,
    INVOICE_APPROVE: true,
    SEAL_APPROVE: true,
    SEAL_STAMP: true,
    REIMBURSE_APPROVE: true
  };
}

export function parseUnifiedToggles(raw: unknown): UnifiedApprovalToggles {
  const base = defaultUnifiedToggles();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  for (const action of ALL_APPROVAL_ACTIONS) {
    if (typeof obj[action] === "boolean") base[action] = obj[action];
  }
  return base;
}

export type RouteLike = {
  id: string;
  action: ApprovalAction;
  name: string;
  priority: number;
  isDefault: boolean;
  sealTypes: SealType[];
  sealDocTypeIds: string[];
  matterCategories: MatterCategory[];
  isTeamAffair: boolean | null;
  signMode: ApprovalSignMode;
  approverUserIds: string[];
  useDirectorDefault: boolean;
  active: boolean;
};

export type RouteMatchQuery = {
  action: ApprovalAction;
  sealType?: SealType | null;
  sealDocTypeId?: string | null;
  matterCategory?: MatterCategory | null;
  isTeamAffair: boolean;
};

/**
 * 优先级路由表首条命中匹配：非默认规则按 priority ASC, id ASC 依次匹配；
 * 均不命中时回落该事项的默认规则（isDefault=true）。条件为空数组/null 表示不限。
 */
export function matchApprovalRoute(routes: RouteLike[], query: RouteMatchQuery): RouteLike | null {
  const candidates = routes
    .filter((r) => r.active && r.action === query.action)
    .sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? 1 : -1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id.localeCompare(b.id);
    });

  for (const route of candidates) {
    if (route.isDefault) return route;
    if (route.sealTypes.length > 0) {
      if (!query.sealType || !route.sealTypes.includes(query.sealType)) continue;
    }
    if (route.sealDocTypeIds.length > 0) {
      if (!query.sealDocTypeId || !route.sealDocTypeIds.includes(query.sealDocTypeId)) continue;
    }
    if (route.matterCategories.length > 0) {
      if (!query.matterCategory || !route.matterCategories.includes(query.matterCategory)) continue;
    }
    if (route.isTeamAffair !== null && route.isTeamAffair !== undefined) {
      if (route.isTeamAffair !== query.isTeamAffair) continue;
    }
    return route;
  }
  return null;
}

export type ResolvedItemInput = {
  key: string;
  action: ApprovalAction;
  label: string;
  routeId: string | null;
  routeName: string;
  signMode: ApprovalSignMode;
  approverUserIds: string[];
  usedDirectorDefault: boolean;
};

export type ResolvedTeamInput = {
  isTeamAffair: boolean;
  teamId: string | null;
  teamName: string | null;
  leaderId: string | null;
  skippedBecauseSelf: boolean;
};

export type CompiledStep = {
  stepOrder: number;
  stage: ApprovalStepStage;
  signMode: ApprovalSignMode;
  userIds: string[];
  itemKeys: string[];
  status: "ACTIVE" | "WAITING" | "SKIPPED";
  skipReason: string | null;
  mergedTeamLeader: boolean;
};

type FirmNode = {
  id: string;
  kind: "SINGLE" | "AND" | "OR";
  signMode: ApprovalSignMode;
  userIds: string[];
  itemKeys: Set<string>;
  mergedTeamLeader: boolean;
  orderHint: number;
};

function uniqueStrings(arr: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of arr) {
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/**
 * 纯函数编译审批链：
 * 1) 报销硬性禁止自审；其余事项遵循全所 allowSelfApproval；
 * 2) 团队事务固定前置团队负责人（无团队或申请人即负责人则跳过）；
 * 3) 多事项按拓扑序合编，检测串行环路即阻断；
 * 4) 同一人在同单重复出现合并成唯一签核步（并集 itemKeys）。
 */
export function compileApprovalSteps(input: {
  items: ResolvedItemInput[];
  requesterId: string;
  allowSelfApproval: boolean;
  team: ResolvedTeamInput;
}): CompiledStep[] {
  if (!input.items.length) throw new ActionError("至少需要一个审批事项");
  const isReimbursement = input.items.some((i) => i.action === "REIMBURSE_APPROVE");
  const selfAllowed = !isReimbursement && input.allowSelfApproval;

  // 1) 为每个事项过滤自审并构建所级节点与串行有向边
  const nodes = new Map<string, FirmNode>();
  const edges = new Map<string, Set<string>>();
  const serialPairs: [string, string][] = [];
  let hintSeq = 0;

  const ensureNode = (
    id: string,
    kind: FirmNode["kind"],
    signMode: ApprovalSignMode,
    userIds: string[],
    itemKey: string
  ): FirmNode => {
    const existing = nodes.get(id);
    if (existing) {
      existing.itemKeys.add(itemKey);
      return existing;
    }
    const created: FirmNode = {
      id,
      kind,
      signMode,
      userIds,
      itemKeys: new Set([itemKey]),
      mergedTeamLeader: false,
      orderHint: hintSeq++
    };
    nodes.set(id, created);
    return created;
  };

  const addEdge = (from: string, to: string) => {
    if (from === to) return;
    let set = edges.get(from);
    if (!set) {
      set = new Set<string>();
      edges.set(from, set);
    }
    set.add(to);
  };

  const redirectNode = (oldId: string, newId: string) => {
    if (oldId === newId) return;
    for (const [from, targets] of edges.entries()) {
      if (targets.has(oldId)) {
        targets.delete(oldId);
        if (from !== newId) targets.add(newId);
      }
    }
    const outgoing = edges.get(oldId);
    if (outgoing) {
      for (const t of outgoing) {
        if (t !== newId) addEdge(newId, t);
      }
      edges.delete(oldId);
    }
  };

  const rekeyNode = (node: FirmNode, newId: string): FirmNode => {
    if (node.id === newId) return node;
    const oldId = node.id;
    const existing = nodes.get(newId);
    if (existing) {
      for (const k of node.itemKeys) existing.itemKeys.add(k);
      existing.orderHint = Math.min(existing.orderHint, node.orderHint);
      existing.mergedTeamLeader = existing.mergedTeamLeader || node.mergedTeamLeader;
      redirectNode(oldId, newId);
      nodes.delete(oldId);
      return existing;
    }
    nodes.delete(oldId);
    node.id = newId;
    nodes.set(newId, node);
    redirectNode(oldId, newId);
    return node;
  };

  for (const item of input.items) {
    const rawIds = uniqueStrings(item.approverUserIds);
    const filtered = selfAllowed ? rawIds : rawIds.filter((id) => id !== input.requesterId);
    if (!filtered.length) {
      if (isReimbursement) {
        throw new ActionError("报销禁止自审，扣除申请人本人后无可用审批人，请联系管理员补充报销审批路由");
      }
      throw new ActionError(`「${item.label}」扣除申请人本人后无可用审批人，请联系管理员调整审批路由`);
    }

    if (item.signMode === "SERIAL" || filtered.length === 1) {
      let prevUid: string | null = null;
      let prevId: string | null = null;
      for (const uid of filtered) {
        const node = ensureNode(`u:${uid}`, "SINGLE", "SERIAL", [uid], item.key);
        if (prevId && prevUid) {
          addEdge(prevId, node.id);
          serialPairs.push([prevUid, uid]);
        }
        prevId = node.id;
        prevUid = uid;
      }
    } else if (item.signMode === "AND") {
      const sorted = [...filtered].sort();
      ensureNode(`and:${sorted.join(",")}`, "AND", "AND", filtered, item.key);
    } else {
      const sorted = [...filtered].sort();
      ensureNode(`or:${sorted.join(",")}`, "OR", "OR", filtered, item.key);
    }
  }

  const assertNoSerialInsideAnd = () => {
    for (const node of nodes.values()) {
      if (node.kind !== "AND") continue;
      const memberSet = new Set(node.userIds);
      for (const [u, v] of serialPairs) {
        if (memberSet.has(u) && memberSet.has(v)) {
          throw new ActionError("多事项审批链存在签署方式冲突：同一批审批人同时配置了串行顺序与并签，请调整审批路由后再提交");
        }
      }
    }
  };

  // 2a) 合并重叠 AND 节点（共享任意成员的并签节点合并为一个并签节点，保证同人只签一次）
  let mergedAnd = true;
  while (mergedAnd) {
    mergedAnd = false;
    const andList = [...nodes.values()].filter((n) => n.kind === "AND");
    outerAnd: for (let i = 0; i < andList.length; i++) {
      const a = andList[i];
      if (!nodes.has(a.id)) continue;
      for (let j = i + 1; j < andList.length; j++) {
        const b = andList[j];
        if (!nodes.has(b.id)) continue;
        if (a.userIds.some((u) => b.userIds.includes(u))) {
          a.userIds = uniqueStrings([...a.userIds, ...b.userIds]);
          for (const k of b.itemKeys) a.itemKeys.add(k);
          a.orderHint = Math.min(a.orderHint, b.orderHint);
          redirectNode(b.id, a.id);
          nodes.delete(b.id);
          rekeyNode(a, `and:${[...a.userIds].sort().join(",")}`);
          mergedAnd = true;
          break outerAnd;
        }
      }
    }
  }

  // 2b) 若单人节点的用户同时也出现在 AND 节点中，吸收单人节点进该 AND 节点，并校验不与串行有向边冲突
  for (const single of [...nodes.values()].filter((n) => n.kind === "SINGLE")) {
    if (!nodes.has(single.id)) continue;
    const uid = single.userIds[0];
    const andNode = [...nodes.values()].find((n) => n.kind === "AND" && n.userIds.includes(uid));
    if (!andNode) continue;
    for (const k of single.itemKeys) andNode.itemKeys.add(k);
    andNode.orderHint = Math.min(andNode.orderHint, single.orderHint);
    redirectNode(single.id, andNode.id);
    nodes.delete(single.id);
  }
  assertNoSerialInsideAnd();

  // 2c) 同人去重合并：若某人已在必签节点（SINGLE/AND），吸收包含该人的 OR 节点
  const findRequiredNodeForUser = (uid: string): FirmNode | null => {
    for (const node of nodes.values()) {
      if ((node.kind === "SINGLE" || node.kind === "AND") && node.userIds.includes(uid)) {
        return node;
      }
    }
    return null;
  };

  const absorbOrIntoRequired = () => {
    for (const node of [...nodes.values()]) {
      if (node.kind !== "OR" || !nodes.has(node.id)) continue;
      const target = node.userIds.map(findRequiredNodeForUser).find((n): n is FirmNode => n !== null);
      if (target) {
        for (const k of node.itemKeys) target.itemKeys.add(k);
        nodes.delete(node.id);
      }
    }
  };

  absorbOrIntoRequired();

  // 2d) 若两 OR 节点部分重叠，合并到其交集；缩并为单人时同步 rekey 为 u:<uid> 并继续吸收其他含该人的 OR 节点
  let mergedOr = true;
  while (mergedOr) {
    mergedOr = false;
    const orNodes = [...nodes.values()].filter((n) => n.kind === "OR");
    outerOr: for (let i = 0; i < orNodes.length; i++) {
      const a = orNodes[i];
      if (!nodes.has(a.id)) continue;
      for (let j = i + 1; j < orNodes.length; j++) {
        const b = orNodes[j];
        if (!nodes.has(b.id)) continue;
        const overlap = a.userIds.filter((u) => b.userIds.includes(u));
        if (overlap.length > 0) {
          for (const k of b.itemKeys) a.itemKeys.add(k);
          a.orderHint = Math.min(a.orderHint, b.orderHint);
          a.userIds = overlap;
          nodes.delete(b.id);
          if (overlap.length === 1) {
            a.kind = "SINGLE";
            a.signMode = "SERIAL";
            rekeyNode(a, `u:${overlap[0]}`);
            absorbOrIntoRequired();
          } else {
            rekeyNode(a, `or:${[...overlap].sort().join(",")}`);
          }
          mergedOr = true;
          break outerOr;
        }
      }
    }
  }

  // 3) 团队负责人步判定与同人合并（合并前必须确认所级节点无前驱，杜绝「先所级后团队」）
  const hasPredecessor = (targetId: string): boolean => {
    for (const [from, targets] of edges.entries()) {
      if (from !== targetId && nodes.has(from) && targets.has(targetId)) return true;
    }
    return false;
  };

  const allItemKeys = input.items.map((i) => i.key);
  let dedicatedTeamStep: CompiledStep | null = null;
  let skippedTeamStep: CompiledStep | null = null;

  if (input.team.isTeamAffair && input.team.leaderId) {
    if (input.team.skippedBecauseSelf || input.team.leaderId === input.requesterId) {
      skippedTeamStep = {
        stepOrder: 1,
        stage: "TEAM_LEADER",
        signMode: "SERIAL",
        userIds: [input.team.leaderId],
        itemKeys: allItemKeys,
        status: "SKIPPED",
        skipReason: "申请人即团队负责人，跳过团队审批",
        mergedTeamLeader: false
      };
    } else {
      const leaderId = input.team.leaderId;
      const requiredMatch = findRequiredNodeForUser(leaderId);
      const orMatch = !requiredMatch
        ? [...nodes.values()].find((n) => n.kind === "OR" && n.userIds.includes(leaderId))
        : null;

      if (requiredMatch) {
        if (hasPredecessor(requiredMatch.id)) {
          throw new ActionError("审批链顺序冲突：团队事务须先过团队负责人，但所级路由中团队负责人排在其他审批人之后，请调整审批路由顺序后再提交");
        }
        requiredMatch.mergedTeamLeader = true;
        requiredMatch.orderHint = -1;
        for (const k of allItemKeys) requiredMatch.itemKeys.add(k);
      } else if (orMatch) {
        // 团队负责人必须签核，且同时满足该 OR 节点，收口为负责人单人一步覆盖
        orMatch.kind = "SINGLE";
        orMatch.signMode = "SERIAL";
        orMatch.userIds = [leaderId];
        orMatch.mergedTeamLeader = true;
        orMatch.orderHint = -1;
        for (const k of allItemKeys) orMatch.itemKeys.add(k);
        rekeyNode(orMatch, `u:${leaderId}`);
        absorbOrIntoRequired();
      } else {
        dedicatedTeamStep = {
          stepOrder: 1,
          stage: "TEAM_LEADER",
          signMode: "SERIAL",
          userIds: [leaderId],
          itemKeys: allItemKeys,
          status: "ACTIVE",
          skipReason: null,
          mergedTeamLeader: false
        };
      }
    }
  }

  // 4) 对所级节点执行 Kahn 拓扑排序并检测串行顺序冲突（环路）
  const inDegree = new Map<string, number>();
  for (const id of nodes.keys()) inDegree.set(id, 0);
  for (const [from, targets] of edges.entries()) {
    if (!nodes.has(from)) continue;
    for (const to of targets) {
      if (!nodes.has(to)) continue;
      inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
    }
  }

  const ready: FirmNode[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(nodes.get(id)!);
  }
  ready.sort((a, b) => a.orderHint - b.orderHint);

  const orderedFirm: FirmNode[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    orderedFirm.push(current);
    const nexts = edges.get(current.id);
    if (nexts) {
      for (const nextId of nexts) {
        if (!inDegree.has(nextId)) continue;
        const nextDeg = inDegree.get(nextId)! - 1;
        inDegree.set(nextId, nextDeg);
        if (nextDeg === 0) {
          ready.push(nodes.get(nextId)!);
          ready.sort((a, b) => a.orderHint - b.orderHint);
        }
      }
    }
  }

  if (orderedFirm.length !== nodes.size) {
    throw new ActionError("多事项审批链存在串行顺序冲突，请调整审批路由顺序后再提交");
  }

  // 5) 组装最终步骤序列并激活首个可执行步骤
  const steps: CompiledStep[] = [];
  let order = 1;
  let activated = false;

  if (skippedTeamStep) {
    steps.push({ ...skippedTeamStep, stepOrder: order++ });
  } else if (dedicatedTeamStep) {
    steps.push({ ...dedicatedTeamStep, stepOrder: order++, status: "ACTIVE" });
    activated = true;
  }

  for (const node of orderedFirm) {
    const status = activated ? "WAITING" : "ACTIVE";
    activated = true;
    steps.push({
      stepOrder: order++,
      stage: "FIRM",
      signMode: node.signMode,
      userIds: node.userIds,
      itemKeys: [...node.itemKeys],
      status,
      skipReason: null,
      mergedTeamLeader: node.mergedTeamLeader
    });
  }

  if (!activated) {
    throw new ActionError("未生成可执行审批步骤，请检查审批路由配置");
  }
  return steps;
}
