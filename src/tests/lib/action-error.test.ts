import { describe, expect, it } from "vitest";
import { z } from "zod/v3";
import {
  ActionError,
  actionErrorMessage,
  userFacingActionErrorMessage,
} from "@/lib/action-error";

describe("action-error 业务错误通道", () => {
  it("ActionError 的 digest 携带业务消息，actionErrorMessage 优先读取", () => {
    const e = new ActionError("此事项尚无可审批人员");
    expect((e as Error & { digest?: string }).digest).toBe("ACTION_ERROR:此事项尚无可审批人员");
    expect(actionErrorMessage(e)).toBe("此事项尚无可审批人员");
  });

  it("ZodError 的 digest 透出首条中文校验消息（生产脱敏下的用户可见通道）", () => {
    const schema = z.object({ sourceFileId: z.string().cuid("请选择制度原文") });
    let thrown: unknown;
    try { schema.parse({ sourceFileId: "" }); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(z.ZodError);
    expect((thrown as Error & { digest?: string }).digest).toBe("ACTION_ERROR:请选择制度原文");
    expect(actionErrorMessage(thrown)).toBe("请选择制度原文");
  });

  it("普通 Error 不带前缀 digest，actionErrorMessage 回退 message（内部错误保持脱敏语义）", () => {
    const e = new Error("internal detail");
    expect((e as Error & { digest?: string }).digest).toBeUndefined();
    expect(actionErrorMessage(e)).toBe("internal detail");
    expect(actionErrorMessage("str")).toBe("str");
    expect(actionErrorMessage(null)).toBe("");
  });

  it("严格映射优先使用 ACTION_ERROR digest 中的中文", () => {
    const error = Object.assign(
      new Error("Minified React error #441"),
      {
        digest: "ACTION_ERROR:客户资料校验失败，请检查后重试",
      },
    );

    expect(
      userFacingActionErrorMessage(
        error,
        "新增客户失败，请稍后重试",
      ),
    ).toBe("客户资料校验失败，请检查后重试");
  });

  it("严格映射保留中文 ActionError 消息", () => {
    expect(
      userFacingActionErrorMessage(
        new ActionError("客户资料校验失败"),
        "新增客户失败，请稍后重试",
      ),
    ).toBe("客户资料校验失败");
  });

  it.each([
    new Error("Minified React error #441"),
    new Error("An unexpected response was received from the server."),
    new TypeError("Failed to fetch"),
    new Error("Error: internal stack\n    at handler"),
  ])("严格映射隐藏英文内部错误：%s", (error) => {
    expect(
      userFacingActionErrorMessage(
        error,
        "新增客户失败，请稍后重试",
      ),
    ).toBe("新增客户失败，请稍后重试");
  });
});
