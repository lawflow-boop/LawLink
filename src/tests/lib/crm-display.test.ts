import { describe, expect, it } from "vitest";
import {
  canReadFullLeadRecord,
  shanghaiDayBounds,
} from "@/lib/crm/display";

describe("CRM 移动端展示规则", () => {
  it("未领取公海客户不能通过详情页绕过手机号掩码", () => {
    expect(
      canReadFullLeadRecord("OWN", {
        ownerId: null,
        poolStatus: "POOL",
      }),
    ).toBe(false);
    expect(
      canReadFullLeadRecord("OWN", {
        ownerId: "cmcrmuser0000000000000001",
        poolStatus: "OWNED",
      }),
    ).toBe(true);
    expect(
      canReadFullLeadRecord("ALL", {
        ownerId: null,
        poolStatus: "POOL",
      }),
    ).toBe(true);
  });

  it("今日范围按上海时区生成 UTC 边界", () => {
    const bounds = shanghaiDayBounds(
      new Date("2026-12-20T10:00:00+08:00"),
    );

    expect(bounds.start.toISOString()).toBe("2026-12-19T16:00:00.000Z");
    expect(bounds.end.toISOString()).toBe("2026-12-20T15:59:59.999Z");
  });
});
