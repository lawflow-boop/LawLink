import type { Prisma } from "@prisma/client";

// 作为待复核来源的草稿仍可办理，但只有已正式提交且仍待审的收案能成为别案的冲突目标。
export const PENDING_INTAKE = "PENDING_CONFIRMATION" as const;
export const REVIEWABLE_INTAKES = ["INTAKE", PENDING_INTAKE, "NEEDS_REVISION"] as const;
type Db = Prisma.TransactionClient;

export function pendingIntakeWhere(self?: string, later: string[] = []): Prisma.IntakeWhereInput {
  return { status: PENDING_INTAKE, ...(self ? {id:{not:self,...(later.length ? {notIn:later} : {})}} : {}) };
}

// 仅排除后提交且本轮已经以本单为冲突目标的待审批记录，不根据草稿创建时间推断先后。
export async function laterReviewedIntakes(db: Db, intakeId: string) {
  const rows = await db.$queryRaw<{id:string}[]>`
    WITH current_round AS (
      SELECT "submittedAt" FROM "IntakeRevision" WHERE "intakeId"=${intakeId} ORDER BY round DESC LIMIT 1
    )
    SELECT DISTINCT r."intakeId" AS id
    FROM "ConflictHit" h JOIN "IntakeRevision" r ON r."checkId"=h."checkId"
    JOIN "Intake" i ON i.id=r."intakeId" CROSS JOIN current_round c
    WHERE h."targetType"='Intake' AND h."targetId"=${intakeId}
      AND i.status='PENDING_CONFIRMATION' AND r."submittedAt">=c."submittedAt"
      AND NOT EXISTS (SELECT 1 FROM "IntakeRevision" newer WHERE newer."intakeId"=i.id AND newer.round>r.round)`;
  return rows.map(r=>r.id);
}

/** 历史快照保持原样。目标已离开待审状态或已换轮次时，不再按旧命中要求复核。 */
export async function currentHits<T extends {targetType:string;targetId:string}>(db:Db,hits:T[],checkedAt?:Date) {
  const ids=[...new Set(hits.filter(h=>h.targetType==="Intake").map(h=>h.targetId))];
  if(!ids.length) return hits;
  const pending=await db.intake.findMany({
    where:{id:{in:ids},status:PENDING_INTAKE,
      ...(checkedAt ? {revisions:{none:{submittedAt:{gt:checkedAt}}}} : {})},
    select:{id:true}
  });
  const active=new Set(pending.map(i=>i.id));
  return hits.filter(h=>h.targetType!=="Intake" || active.has(h.targetId));
}
