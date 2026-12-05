import { describe, expect, it } from "vitest";
import {
  parseShanghaiDateTimeLocal,
} from "@/lib/ui/sh-time";

describe("上海 datetime-local 解析", () => {
  it("把上海墙上时间显式解析为 +08:00 时刻", () => {
    const parsed = parseShanghaiDateTimeLocal(
      "2026-12-05T09:00",
    );

    expect(parsed?.toISOString()).toBe(
      "2026-12-05T01:00:00.000Z",
    );
  });

  it.each([
    "",
    "2026-02-30T09:00",
    "2026-12-05T24:00",
    "2026-12-05T09:60",
    "2026-12-05",
    "2026-12-05T09:00Z",
  ])("拒绝无效或非本地格式：%s", (value) => {
    expect(parseShanghaiDateTimeLocal(value)).toBeNull();
  });
});
