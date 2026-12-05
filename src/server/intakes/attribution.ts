import { ActionError } from "@/lib/action-error";

type AttributionDatabase = {
  user: {
    findMany: (args: {
      where: { id: { in: string[] }; active: true };
      select: { id: true; role: true };
    }) => Promise<Array<{ id: string; role: string }>>;
  };
};

function normalized(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

/**
 * 业绩归属只接受当前有效的销售岗位，且不加入 MatterMember。
 * 接案顾问可为客户顾问或谈案助理；谈案助理只能由谈案助理岗位承担。
 */
export async function assertIntakeAttributionAssignees(
  db: AttributionDatabase,
  intakeAdvisorId: string | null | undefined,
  caseConsultantId: string | null | undefined,
) {
  const advisorId = normalized(intakeAdvisorId);
  const consultantId = normalized(caseConsultantId);
  const ids = [...new Set([advisorId, consultantId].filter(Boolean))];
  if (ids.length === 0) return;

  const users = await db.user.findMany({
    where: { id: { in: ids }, active: true },
    select: { id: true, role: true },
  });
  const roleById = new Map(users.map((user) => [user.id, user.role]));

  if (advisorId) {
    const role = roleById.get(advisorId);
    if (!role) {
      throw new ActionError("接案顾问已停用或不存在，请重新指定");
    }
    if (role !== "CLIENT_ADVISOR" && role !== "CASE_CONSULTANT") {
      throw new ActionError("接案顾问只能选择客户顾问或谈案助理");
    }
  }

  if (consultantId) {
    const role = roleById.get(consultantId);
    if (!role) {
      throw new ActionError("谈案助理已停用或不存在，请重新指定");
    }
    if (role !== "CASE_CONSULTANT") {
      throw new ActionError("谈案助理只能选择谈案助理岗位人员");
    }
  }
}
