import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { stableCrmPayloadHash } from "@/lib/crm/operation";

export async function replayOrReserveOperation(
  tx: Prisma.TransactionClient,
  input: {
    operationId: string;
    actorId: string;
    action: string;
    targetId: string;
    payload: unknown;
  },
) {
  const payloadHash = stableCrmPayloadHash(input.payload);
  const existing = await tx.crmOperationReceipt.findUnique({
    where: {
      actorId_operationId: {
        actorId: input.actorId,
        operationId: input.operationId,
      },
    },
  });
  if (existing) {
    if (
      existing.action !== input.action ||
      existing.targetId !== input.targetId ||
      existing.payloadHash !== payloadHash
    ) {
      throw new ActionError("操作编号已用于不同内容，请刷新后重试");
    }
    if (existing.status === "RUNNING") {
      throw new ActionError("该操作正在处理中，请稍后重试");
    }
    if (existing.status !== "SUCCESS") {
      throw new ActionError("该操作上次未成功，请使用新的操作编号重试");
    }
    return { replay: true as const, result: existing.resultJson };
  }

  await tx.crmOperationReceipt.create({
    data: {
      operationId: input.operationId,
      actorId: input.actorId,
      action: input.action,
      targetId: input.targetId,
      payloadHash,
      status: "RUNNING",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
    },
  });
  return { replay: false as const, result: null };
}

export async function finishOperation(
  tx: Prisma.TransactionClient,
  actorId: string,
  operationId: string,
  result: Prisma.InputJsonValue,
) {
  await tx.crmOperationReceipt.update({
    where: { actorId_operationId: { actorId, operationId } },
    data: { status: "SUCCESS", resultJson: result },
  });
}
