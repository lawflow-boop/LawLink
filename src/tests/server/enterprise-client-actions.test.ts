// @vitest-environment node
import { describe, expect, it } from "vitest";

describe("企业档案 Server Action 模块", () => {
  it("只导出 async 包装函数", async () => {
    const actions = await import("@/server/enterprise/client-actions");

    expect(Object.keys(actions).sort()).toEqual([
      "revealEnterpriseEmailAction",
      "revealEnterprisePhoneAction",
      "searchEnterpriseArchiveAction",
    ]);
    for (const action of Object.values(actions)) {
      expect(action.constructor.name).toBe("AsyncFunction");
    }
  });
});
