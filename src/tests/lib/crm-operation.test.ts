import { beforeEach, describe, expect, it, vi } from "vitest";
import { stableCrmPayloadHash } from "@/lib/crm/operation";

const tx = vi.hoisted(() => ({
  crmOperationReceipt: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
}));

import {
  finishOperation,
  replayOrReserveOperation,
} from "@/server/crm/operation-receipt";
import { ActionError } from "@/lib/action-error";

describe("CRM 操作幂等", () => {
  it("字段顺序不影响 hash", () => {
    expect(stableCrmPayloadHash({ a: 1, b: 2 })).toBe(
      stableCrmPayloadHash({ b: 2, a: 1 }),
    );
  });

  it("内容不同则 hash 不同", () => {
    expect(stableCrmPayloadHash({ a: 1 })).not.toBe(
      stableCrmPayloadHash({ a: 2 }),
    );
  });

  it("嵌套字段和日期仍可稳定比较", () => {
    const left = {
      lead: { intent: "A", note: "已联系" },
      at: new Date("2026-12-03T12:00:00.000Z"),
    };
    const right = {
      at: new Date("2026-12-03T12:00:00.000Z"),
      lead: { note: "已联系", intent: "A" },
    };
    expect(stableCrmPayloadHash(left)).toBe(stableCrmPayloadHash(right));
    expect(stableCrmPayloadHash(left)).not.toBe(
      stableCrmPayloadHash({
        ...right,
        at: new Date("2026-12-03T12:00:01.000Z"),
      }),
    );
  });
});

describe("CRM 操作收据", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("相同请求返回第一次成功结果", async () => {
    tx.crmOperationReceipt.findUnique.mockResolvedValue({
      action: "claim",
      targetId: "lead-1",
      payloadHash: stableCrmPayloadHash({ leadId: "lead-1" }),
      status: "SUCCESS",
      resultJson: { id: "lead-1", ownerId: "u1" },
    });

    await expect(
      replayOrReserveOperation(tx as never, {
        operationId: "11111111-1111-4111-8111-111111111111",
        actorId: "u1",
        action: "claim",
        targetId: "lead-1",
        payload: { leadId: "lead-1" },
      }),
    ).resolves.toEqual({
      replay: true,
      result: { id: "lead-1", ownerId: "u1" },
    });
  });

  it("同一编号更换动作或目标时拒绝重放", async () => {
    tx.crmOperationReceipt.findUnique.mockResolvedValue({
      action: "claim",
      targetId: "lead-1",
      payloadHash: stableCrmPayloadHash({ leadId: "lead-1" }),
      status: "SUCCESS",
      resultJson: { id: "lead-1" },
    });

    await expect(
      replayOrReserveOperation(tx as never, {
        operationId: "11111111-1111-4111-8111-111111111111",
        actorId: "u1",
        action: "claim",
        targetId: "lead-2",
        payload: { leadId: "lead-1" },
      }),
    ).rejects.toThrow(ActionError);
  });

  it("首次请求创建 RUNNING 收据，完成时写回结果", async () => {
    tx.crmOperationReceipt.findUnique.mockResolvedValue(null);
    tx.crmOperationReceipt.create.mockResolvedValue({});
    tx.crmOperationReceipt.update.mockResolvedValue({});

    await expect(
      replayOrReserveOperation(tx as never, {
        operationId: "22222222-2222-4222-8222-222222222222",
        actorId: "u1",
        action: "activity.create",
        targetId: "lead-1",
        payload: { summary: "已联系" },
      }),
    ).resolves.toEqual({ replay: false, result: null });
    expect(tx.crmOperationReceipt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: "RUNNING",
        operationId: "22222222-2222-4222-8222-222222222222",
      }),
    });

    await finishOperation(tx as never, "u1", "22222222-2222-4222-8222-222222222222", {
      id: "activity-1",
    });
    expect(tx.crmOperationReceipt.update).toHaveBeenCalledWith({
      where: {
        actorId_operationId: {
          actorId: "u1",
          operationId: "22222222-2222-4222-8222-222222222222",
        },
      },
      data: {
        status: "SUCCESS",
        resultJson: { id: "activity-1" },
      },
    });
  });
});
