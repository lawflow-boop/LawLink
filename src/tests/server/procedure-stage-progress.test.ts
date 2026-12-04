// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, guards, audit, timeline } = vi.hoisted(() => {
  const db = {
    matterStage: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    task: {
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  return {
    db,
    guards: {
      canHandle: vi.fn(),
      writable: vi.fn(),
      revalidate: vi.fn(),
    },
    audit: vi.fn(),
    timeline: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(async () => ({
    user: { id: "user-1", role: "LAWYER", rolePermissions: [] },
  })),
}));
vi.mock("@/lib/roles/service", () => ({
  roleMutation: vi.fn(
    async (
      _user: unknown,
      _permission: string,
      fn: (tx: typeof db) => Promise<unknown>,
    ) => fn(db),
  ),
}));
vi.mock("@/lib/permissions", () => ({
  assertCanHandleMatter: guards.canHandle,
}));
vi.mock("@/lib/archive/guard", () => ({
  assertMatterWritable: guards.writable,
}));
vi.mock("@/server/matters/route", () => ({
  revalidateMatter: guards.revalidate,
}));
vi.mock("@/server/audit", () => ({ audit }));
vi.mock("@/server/timeline/record", () => ({
  recordTimelineEvent: timeline,
}));

import { setProcedureStageProgress } from "@/server/procedures/stage-progress";

const PROCEDURE_ID = "cprocedure0000000000000001";
const STAGE_ID = "cstage0000000000000000001";
const MATTER_ID = "cmatter000000000000000001";

const completedInput = {
  procedureId: PROCEDURE_ID,
  stageId: STAGE_ID,
  stageName: "起诉立案",
  status: "COMPLETED" as const,
  startedAt: "2026-12-04",
  completedAt: "2026-12-05",
  note: "已提交法院立案材料",
};

describe("人工设置环节进度", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.matterStage.findUnique.mockResolvedValue({
      id: STAGE_ID,
      name: "起诉立案",
      startedAt: null,
      completedAt: null,
      procedure: { id: PROCEDURE_ID, matterId: MATTER_ID },
    });
    db.matterStage.update.mockResolvedValue({ id: STAGE_ID });
    guards.canHandle.mockResolvedValue(undefined);
    guards.writable.mockResolvedValue(undefined);
    guards.revalidate.mockResolvedValue(undefined);
    timeline.mockResolvedValue(undefined);
    audit.mockResolvedValue(undefined);
  });

  it("完成环节只更新环节时间，不触碰待办", async () => {
    await setProcedureStageProgress(completedInput);

    expect(db.matterStage.update).toHaveBeenCalledWith({
      where: { id: STAGE_ID },
      data: {
        startedAt: new Date(2026, 11, 4, 12),
        completedAt: new Date(2026, 11, 5, 12),
      },
    });
    expect(db.task.update).not.toHaveBeenCalled();
    expect(db.task.updateMany).not.toHaveBeenCalled();
    expect(timeline).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        matterId: MATTER_ID,
        eventType: "MATTER_STAGE_PROGRESS",
        content: "已提交法院立案材料",
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "MATTER_STAGE_PROGRESS",
        targetId: STAGE_ID,
      }),
    );
  });

  it("归档案件拒绝修改且零写入", async () => {
    guards.writable.mockRejectedValue(new Error("案件已归档"));

    await expect(setProcedureStageProgress(completedInput)).rejects.toThrow(
      "归档",
    );
    expect(db.matterStage.update).not.toHaveBeenCalled();
  });

  it("环节不属于当前程序时拒绝写入", async () => {
    await expect(
      setProcedureStageProgress({
        ...completedInput,
        procedureId: "cprocedure0000000000000002",
      }),
    ).rejects.toThrow("不属于当前程序");
    expect(db.matterStage.update).not.toHaveBeenCalled();
  });
});
