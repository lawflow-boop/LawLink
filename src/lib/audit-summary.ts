import { userRoleLabel } from "./enums";

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : "—";
}

function role(value: unknown) {
  return typeof value === "string" && Object.hasOwn(userRoleLabel, value)
    ? userRoleLabel[value as keyof typeof userRoleLabel] : "未知岗位";
}

// 仅返回已知枚举、开关与计数。不得把历史审计原文、自由文本或证件字段发给客户端。
export function auditSummary(action: string, targetType: string | null, detail: unknown, teams?: ReadonlyMap<string, string>): string | null {
  const d = fields(detail);
  if (targetType === "User") {
    switch (action) {
      case "USER_TEAM_UPDATE": {
        const label = (value: unknown) => value === "LEADER" ? "负责人" : value === "MEMBER" ? "成员" : value === "NONE" ? "无有效归属" : "未知";
        const team = typeof d.teamId === "string" ? teams?.get(d.teamId) : null;
        return `${team ?? "团队"} · ${label(d.before)} → ${label(d.after)}`;
      }
      case "USER_ROLE_UPDATE": return `${role(d.before)} → ${role(d.after)}`;
      case "USER_SYSTEM_ROLE_UPDATE":
        return d.after === "SUPER_ADMIN" ? "授予系统管理资格" : d.after === "NONE" ? "撤销系统管理资格" : null;
      case "USER_MANAGER_AUTHORIZATION_UPDATE":
      case "USER_CONFLICT_REVIEWER_UPDATE":
        return typeof d.after === "boolean" ? d.before === d.after ? "更新职务信息" : d.after ? "授予" : "撤销" : null;
      case "USER_TOTP_ENFORCE":
        return typeof d.enforced === "boolean" ? d.enforced ? "要求双步验证" : "解除强制要求" : null;
      case "RESPONSIBILITY_HANDOVER_REQUIRED":
        return `待交接 ${count(d.openResponsibilityCount)} 项 · 主办 ${count(d.matters)} · 收案 ${count(d.intakes)} · 事项 ${count(d.work)} · 待审 ${count(d.approvals)} · 团队 ${count(d.teams)}`;
    }
  }
  const before = fields(d.before), after = fields(d.after);
  if (targetType === "Team" && ["TEAM_CREATE", "TEAM_UPDATE"].includes(action) && Array.isArray(after.members)) {
    const changed = before.leaderId && before.leaderId !== after.leaderId;
    return [after.active === false ? "停用" : after.active === true ? "启用中" : null,
      changed ? "更换负责人" : null,
      `成员 ${Array.isArray(before.members) ? before.members.length : 0} → ${after.members.length} 人`
    ].filter(Boolean).join(" · ");
  }
  if (targetType === "RoleDefinition" && action === "ROLE_DEFINITION_SAVE") {
    return `${after.active === false ? "停用岗位" : "保存岗位"} · 影响 ${count(d.affectedUsers)} 个账号`;
  }
  return null;
}
