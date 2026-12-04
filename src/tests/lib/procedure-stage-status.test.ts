import { describe, expect, it } from "vitest";
import {
  manualProcedureStageStatus,
  resolveCurrentStageIndex,
} from "@/lib/procedure-stage-status";

describe("人工环节状态", () => {
  it("完成时间优先于未完成待办", () => {
    expect(
      manualProcedureStageStatus({
        completedAt: new Date("2026-12-04T12:00:00+08:00"),
      }),
    ).toBe("done");
  });

  it("开始时间使空待办环节成为进行中", () => {
    expect(
      manualProcedureStageStatus({
        startedAt: new Date("2026-12-04T12:00:00+08:00"),
      }),
    ).toBe("active");
  });

  it("没有人工时间时不覆盖现有推导", () => {
    expect(manualProcedureStageStatus({})).toBeNull();
  });
});

describe("当前环节定位", () => {
  it("完成后推进到最近完成环节之后的下一环节", () => {
    expect(
      resolveCurrentStageIndex(["todo", "todo", "done", "todo", "todo"]),
    ).toBe(3);
  });

  it("有进行中环节时优先选择进行中", () => {
    expect(
      resolveCurrentStageIndex(["done", "done", "todo", "active", "todo"]),
    ).toBe(3);
  });

  it("没有任何完成环节时优先选择进行中", () => {
    expect(
      resolveCurrentStageIndex(["todo", "risk", "todo", "active"]),
    ).toBe(1);
  });

  it("全部完成后停留在最后环节", () => {
    expect(resolveCurrentStageIndex(["done", "done", "done"])).toBe(2);
  });
});
