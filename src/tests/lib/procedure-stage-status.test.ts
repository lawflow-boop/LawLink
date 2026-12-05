import { describe, expect, it } from "vitest";
import {
  manualProcedureStageStatus,
  resolveCurrentStageIndex,
  resolveMatterListCurrentStageIndex,
  stageProgressDates,
} from "@/lib/procedure-stage-status";
import { procedureStageProgressSchema } from "@/server/procedures/schemas";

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

describe("案件列表当前环节", () => {
  it("起诉立案已完成后，不被前面未物化的空环节拉回代理授权", () => {
    const stages = [
      { name: "代理授权", completedAt: null, startedAt: null, tasks: [] },
      { name: "案情研判", completedAt: null, startedAt: null, tasks: [] },
      {
        name: "起诉立案",
        completedAt: new Date("2026-12-04T12:00:00+08:00"),
        startedAt: new Date("2026-12-04T12:00:00+08:00"),
        tasks: [{ completed: true }],
      },
      { name: "举证质证", completedAt: null, startedAt: null, tasks: [] },
      {
        name: "开庭审理",
        completedAt: null,
        startedAt: null,
        tasks: [{ completed: false }],
      },
      { name: "裁判签收", completedAt: null, startedAt: null, tasks: [] },
    ];

    expect(resolveMatterListCurrentStageIndex(stages)).toBe(4);
  });
});

describe("环节进度日期", () => {
  it("完成日期不能早于开始日期", () => {
    expect(() =>
      stageProgressDates({
        status: "COMPLETED",
        startedAt: "2026-12-04",
        completedAt: "2026-12-03",
      }),
    ).toThrow("完成日期不能早于开始日期");
  });

  it("切回未开始会清空两个日期", () => {
    expect(
      stageProgressDates({
        status: "PENDING",
        startedAt: "2026-12-04",
        completedAt: "2026-12-05",
      }),
    ).toEqual({ startedAt: null, completedAt: null });
  });

  it("输入契约接受物化前的预设环节", () => {
    const parsed = procedureStageProgressSchema.parse({
      procedureId: "cprocedure000000000000001",
      stageId: "",
      stageName: "起诉立案",
      status: "COMPLETED",
      startedAt: "2026-12-04",
      completedAt: "2026-12-05",
      note: "已提交法院",
    });
    expect(parsed.stageId).toBe("");
    expect(parsed.stageName).toBe("起诉立案");
  });
});
