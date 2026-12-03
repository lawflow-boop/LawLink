// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearCrmOutbox,
  inspectCrmOutbox,
  listCrmOutbox,
  queueCrmActivity,
  removeCrmOutboxItem,
} from "@/lib/crm/outbox";

const now = new Date("2026-12-20T10:00:00+08:00");

describe("CRM 断网队列", () => {
  beforeEach(async () => {
    await clearCrmOutbox();
  });

  it("只保存最小活动字段", async () => {
    await queueCrmActivity({
      operationId: "11111111-1111-4111-8111-111111111111",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "CONNECTED",
        summary: "客户考虑中",
        intentLevel: "B",
        occurredAt: "2026-12-20T10:00:00+08:00",
        nextAction: "发送报价",
        nextFollowUpAt: "2026-12-21T10:00:00+08:00",
        client: "不应保存",
        phone: "13800000000",
      } as never,
      createdAt: now,
    });

    const rows = await listCrmOutbox(now);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).not.toHaveProperty("client");
    expect(rows[0].payload).not.toHaveProperty("phone");
  });

  it("同步成功后可以删除单项", async () => {
    await queueCrmActivity({
      operationId: "22222222-2222-4222-8222-222222222222",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "NO_ANSWER",
        summary: "未接",
        occurredAt: "2026-12-20T10:00:00+08:00",
      },
      createdAt: now,
    });

    await removeCrmOutboxItem("22222222-2222-4222-8222-222222222222");
    expect(await listCrmOutbox(now)).toHaveLength(0);
  });

  it("相同 operationId 只保留最后一次记录", async () => {
    const base = {
      operationId: "33333333-3333-4333-8333-333333333333",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "NO_ANSWER",
        summary: "未接",
        occurredAt: "2026-12-20T10:00:00+08:00",
      },
      createdAt: now,
    };

    await queueCrmActivity(base);
    await queueCrmActivity({
      ...base,
      payload: { ...base.payload, summary: "再次未接" },
    });

    const rows = await listCrmOutbox(now);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.summary).toBe("再次未接");
  });

  it("补交时保留关联的跟进任务编号", async () => {
    await queueCrmActivity({
      operationId: "55555555-5555-4555-8555-555555555555",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "CONNECTED",
        summary: "客户确认到所",
        occurredAt: "2026-12-20T10:00:00+08:00",
        followUpId: "cmcrmfollowup000000000001",
      },
      createdAt: now,
    });

    const rows = await listCrmOutbox(now);
    expect(rows[0].payload.followUpId).toBe("cmcrmfollowup000000000001");
  });

  it("超过 7 天的记录移出待同步并明确报告失败", async () => {
    await queueCrmActivity({
      operationId: "44444444-4444-4444-8444-444444444444",
      salesLeadId: "lead1",
      payload: {
        channel: "PHONE",
        direction: "OUTBOUND",
        outcome: "NO_ANSWER",
        summary: "未接",
        occurredAt: "2026-12-10T10:00:00+08:00",
      },
      createdAt: new Date("2026-12-11T10:00:00+08:00"),
    });

    const snapshot = await inspectCrmOutbox(now);
    expect(snapshot.pending).toHaveLength(0);
    expect(snapshot.expired).toEqual([
      expect.objectContaining({
        reason: "EXPIRED",
        item: expect.objectContaining({
          operationId: "44444444-4444-4444-8444-444444444444",
        }),
      }),
    ]);
    expect(await listCrmOutbox(now)).toHaveLength(0);
  });
});
