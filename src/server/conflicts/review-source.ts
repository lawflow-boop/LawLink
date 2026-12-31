import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { intakeState } from "@/server/intakes/workflow";
import { matterReviewState } from "./matter-review";
import { REVIEWABLE_INTAKES } from "./submitted-intakes";

type Source = { intakeId: string | null; matterId: string | null; subjectFingerprint: string | null; conclusion: string };
export async function currentReviewSource(db: Prisma.TransactionClient, check: Source) {
  if (!check.subjectFingerprint || check.conclusion === "SAME_SUBJECT") return null;
  if (check.intakeId) {
    const { intake, subjectFingerprint } = await intakeState(db, check.intakeId);
    if (!REVIEWABLE_INTAKES.some(s => s === intake.status) || check.subjectFingerprint !== subjectFingerprint) return null;
    return { kind: "INTAKE" as const, id: check.intakeId, title: intake.title, status: intake.status,
      restricted: false, code: null, ownerId: intake.ownerUserId ?? intake.createdById };
  }
  if (!check.matterId) return null;
  const { m, subjectFingerprint } = await matterReviewState(db, check.matterId);
  if (m.deletedAt || m.status === "ARCHIVED" || m.status === "CLOSED" || check.subjectFingerprint !== subjectFingerprint) return null;
  return { kind: "MATTER" as const, id: check.matterId, title: m.teamAccessRestricted ? "【受限】" + m.title : m.title,
    status: m.status, restricted: !!m.teamAccessRestricted, code: m.internalCode, ownerId: m.ownerId };
}

// 必须在签核事务中重读。即使指纹一致，重检后的旧轮次也不能再操作。
export async function getCurrentReview(db: Prisma.TransactionClient, checkId: string) {
  const check = await db.conflictCheck.findUnique({ where: { id: checkId },
    select: { id: true, intakeId: true, matterId: true, subjectFingerprint: true, conclusion: true } });
  if (!check) throw new ActionError("检索记录不存在");
  if (!check.intakeId && !check.matterId) throw new ActionError("冲突预检不出结论，无须豁免；请在收案或案件中签核");
  const latest = await db.conflictCheck.findFirst({
    where: check.intakeId ? { intakeId: check.intakeId } : { matterId: check.matterId },
    orderBy: [{ checkedAt: "desc" }, { id: "desc" }], select: { id: true }
  });
  if (latest?.id !== check.id || !await currentReviewSource(db, check))
    return null;
  return check;
}
