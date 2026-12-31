// @vitest-environment node
// B1 来件处理状态机（docs/SMS-B1-DESIGN-20260920.md §2.3）纯规则回归。
import { describe, expect, it } from "vitest";
import { deriveProcessingState } from "@/lib/sms/processing-state";

import { dispositionReasons } from "@/lib/sms/disposition";

describe("收件人办理法院短信", () => {
  const base = {
    smsType: "OTHER", needsManualAction: false, processingState: "READY_FOR_REVIEW",
    generatedDeadlineId: null, generatedHearingId: null, inboundFiles: [], suggestions: []
  };
  it("部分取件、未核文件和未办建议分别提示，展示类建议除外", () => {
    expect(dispositionReasons({
      ...base, processingState: "PARTIAL", inboundFiles: [{ state: "PENDING_REVIEW" }],
      suggestions: [{ status: "PENDING", kind: "HEARING" }]
    })).toEqual(["需人工核对取件", "有文件待确认", "有建议待处理"]);
    expect(dispositionReasons({ ...base, suggestions: [{ status: "PENDING", kind: "DOC_TYPE" }] })).toEqual([]);
  });
  it("关联开庭不能代替缴费期限，反之亦然", () => {
    expect(dispositionReasons({ ...base, smsType: "FEE_NOTICE", generatedHearingId: "h" })).toHaveLength(1);
    expect(dispositionReasons({ ...base, smsType: "HEARING_NOTICE", generatedDeadlineId: "d" })).toHaveLength(1);
    expect(dispositionReasons({ ...base, smsType: "FEE_NOTICE", generatedDeadlineId: "d" })).toEqual([]);
  });
});

const r = (status: string) => ({ status });

describe("deriveProcessingState（B1 状态机）", () => {
  it("无链接无结果的来件直接待处理", () => {
    expect(deriveProcessingState([], false)).toBe("READY_FOR_REVIEW");
    expect(deriveProcessingState([], true)).toBe("READY_FOR_REVIEW");
  });

  it("登录/验证码平台 → 待人工取件（优先级最高，即使有部分成功）", () => {
    expect(deriveProcessingState([r("LOGIN_REQUIRED")], false)).toBe("NEEDS_MANUAL_FETCH");
    expect(deriveProcessingState([r("DOWNLOADED"), r("LOGIN_REQUIRED")], true)).toBe("NEEDS_MANUAL_FETCH");
  });

  it("全部链接访问失败 → 待人工取件（2026-09-20 P3：全失败标 PARTIAL 会误导「有文件落袋」）", () => {
    expect(deriveProcessingState([r("FAILED"), r("FAILED")], true)).toBe("NEEDS_MANUAL_FETCH");
    // 非失败非成功混合（含一条失败）仍归部分完成
    expect(deriveProcessingState([r("FAILED"), r("NO_FILE_FOUND")], true)).toBe("PARTIAL");
  });

  it("部分成功部分失败 → 部分完成", () => {
    expect(deriveProcessingState([r("DOWNLOADED"), r("FAILED")], true)).toBe("PARTIAL");
  });

  it("全部成功：已匹配案件 → 待处理；未匹配 → 待匹配（先取件后匹配）", () => {
    expect(deriveProcessingState([r("DOWNLOADED"), r("ALREADY_DOWNLOADED")], true)).toBe("READY_FOR_REVIEW");
    expect(deriveProcessingState([r("DOWNLOADED")], false)).toBe("NEEDS_MATCH");
  });

  it("NO_FILE_FOUND / UNSUPPORTED_TYPE 不算成功也不算登录墙——全为此类时归部分完成", () => {
    expect(deriveProcessingState([r("NO_FILE_FOUND"), r("UNSUPPORTED_TYPE")], true)).toBe("PARTIAL");
  });
});
