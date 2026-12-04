import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { ensureStage, saveProgress, refresh, success, error } = vi.hoisted(() => ({
  ensureStage: vi.fn(),
  saveProgress: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success, error } }));
vi.mock("@/server/procedures/actions", () => ({
  ensureProcedureStage: ensureStage,
}));
vi.mock("@/server/procedures/stage-progress", () => ({
  setProcedureStageProgress: saveProgress,
}));

import { ProcedureStageProgressDialog } from "@/app/(app)/matters/[id]/_components/procedure-stage-progress-dialog";

const PROCEDURE_ID = "cprocedure0000000000000001";
const STAGE_ID = "cstage0000000000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDialog(
  overrides: Partial<React.ComponentProps<typeof ProcedureStageProgressDialog>> = {},
) {
  return render(
    <ProcedureStageProgressDialog
      open
      onOpenChange={vi.fn()}
      procedureId={PROCEDURE_ID}
      stage={{
        id: STAGE_ID,
        name: "起诉立案",
        status: "todo",
        startedAt: null,
        completedAt: null,
      }}
      {...overrides}
    />,
  );
}

describe("环节进度设置弹窗", () => {
  it("选择已完成后显示开始日期和完成日期", () => {
    renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: "已完成" }));

    expect(screen.getByLabelText("开始日期")).toBeVisible();
    expect(screen.getByLabelText("完成日期")).toBeVisible();
    expect(
      screen.getByText("修改状态不会办结、删除或改派本环节已有待办。"),
    ).toBeVisible();
  });

  it("预设环节提交前先物化，再保存人工状态", async () => {
    ensureStage.mockResolvedValue({ ok: true, id: STAGE_ID, created: true });
    saveProgress.mockResolvedValue({ ok: true, stageId: STAGE_ID });

    renderDialog({
      stage: {
        id: null,
        name: "起诉立案",
        status: "todo",
        startedAt: null,
        completedAt: null,
      },
    });
    fireEvent.click(screen.getByRole("radio", { name: "已完成" }));
    fireEvent.change(screen.getByLabelText("开始日期"), {
      target: { value: "2026-12-04" },
    });
    fireEvent.change(screen.getByLabelText("完成日期"), {
      target: { value: "2026-12-05" },
    });
    fireEvent.change(screen.getByLabelText("状态备注"), {
      target: { value: "已向法院提交起诉材料" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存环节状态" }));

    await waitFor(() => {
      expect(ensureStage).toHaveBeenCalledWith({
        procedureId: PROCEDURE_ID,
        name: "起诉立案",
        insertPosition: "END",
      });
      expect(saveProgress).toHaveBeenCalledWith({
        procedureId: PROCEDURE_ID,
        stageId: STAGE_ID,
        stageName: "起诉立案",
        status: "COMPLETED",
        startedAt: "2026-12-04",
        completedAt: "2026-12-05",
        note: "已向法院提交起诉材料",
      });
      expect(refresh).toHaveBeenCalled();
    });
  });
});
