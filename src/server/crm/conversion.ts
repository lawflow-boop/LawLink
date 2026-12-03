import { ActionError } from "@/lib/action-error";
import { isManager } from "@/lib/permissions";

const LAWYER_ROLES = new Set(["PRINCIPAL_LAWYER", "INDEPENDENT_LAWYER", "LAWYER"]);

export function assertCanCreateIntakeFromSalesLead(user: {
  role: string;
  managerAuthorized?: boolean;
}) {
  if (!LAWYER_ROLES.has(user.role) && !isManager(user)) {
    throw new ActionError("仅律师或业务管理员可将销售机会转为收案");
  }
}

export function assertSalesLeadReadyForIntake(lead: {
  stage: string;
  closedAt: Date | null;
  intakeId: string | null;
}) {
  if (lead.closedAt) throw new ActionError("销售机会已关闭");
  if (lead.intakeId) throw new ActionError("该销售机会已创建收案");
  if (lead.stage !== "HANDED_TO_LAWYER") {
    throw new ActionError("销售机会尚未移交律师");
  }
}

export function assertCanHandOffSalesLead(lead: {
  stage: string;
  closedAt: Date | null;
}) {
  if (lead.closedAt) throw new ActionError("销售机会已关闭");
  if (lead.stage === "LOST" || lead.stage === "CONVERTED") {
    throw new ActionError("当前阶段不能移交律师");
  }
}
