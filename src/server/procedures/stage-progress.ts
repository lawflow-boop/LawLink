"use server";

import { ActionError } from "@/lib/action-error";
import { assertMatterWritable } from "@/lib/archive/guard";
import { requireSession } from "@/lib/auth/session";
import { assertCanHandleMatter } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { stageProgressDates } from "@/lib/procedure-stage-status";
import { roleMutation } from "@/lib/roles/service";
import { audit } from "@/server/audit";
import { revalidateMatter } from "@/server/matters/route";
import { recordTimelineEvent } from "@/server/timeline/record";
import {
  procedureStageProgressSchema,
  type ProcedureStageProgressInput,
} from "./schemas";

const statusLabel = {
  PENDING: "未开始",
  IN_PROGRESS: "进行中",
  COMPLETED: "已完成",
} as const;

export async function setProcedureStageProgress(
  input: ProcedureStageProgressInput,
) {
  const session = await requireSession("schedule.write");
  const data = procedureStageProgressSchema.parse(input);
  if (!data.stageId) throw new ActionError("请先将环节写入流程");
  const stage = await prisma.matterStage.findUnique({
    where: { id: data.stageId },
    select: {
      id: true,
      name: true,
      startedAt: true,
      completedAt: true,
      procedure: { select: { id: true, matterId: true } },
    },
  });
  if (!stage) throw new ActionError("环节不存在或已被移除");
  if (stage.procedure.id !== data.procedureId) {
    throw new ActionError("环节不属于当前程序，请刷新后重试");
  }

  await assertCanHandleMatter(session.user, stage.procedure.matterId);
  await assertMatterWritable(stage.procedure.matterId);
  const dates = stageProgressDates(data);

  await roleMutation(session.user, "schedule.write", async (db) => {
    await db.matterStage.update({
      where: { id: stage.id },
      data: dates,
    });
    await recordTimelineEvent(db, {
      matterId: stage.procedure.matterId,
      eventType: "MATTER_STAGE_PROGRESS",
      title: `环节进度：${stage.name} → ${statusLabel[data.status]}`,
      content: data.note || undefined,
      occurredAt: new Date(),
      refType: "MatterStage",
      refId: stage.id,
    });
  });

  await audit({
    userId: session.user.id,
    action: "MATTER_STAGE_PROGRESS",
    targetType: "MatterStage",
    targetId: stage.id,
    detail: {
      matterId: stage.procedure.matterId,
      status: data.status,
      startedAt: data.startedAt,
      completedAt: data.completedAt,
      note: data.note,
      previousStartedAt: stage.startedAt,
      previousCompletedAt: stage.completedAt,
    },
  });

  await revalidateMatter(stage.procedure.matterId);
  return { ok: true, stageId: stage.id };
}
