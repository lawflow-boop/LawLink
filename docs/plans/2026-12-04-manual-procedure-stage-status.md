# Manual Procedure Stage Status Implementation Plan

> **For implementer:** Use TDD throughout. Write the failing test first. Watch it fail. Then implement. Do not change task completion or responsibility semantics.

**Goal:** Let users directly set a procedure stage to not started, in progress, or completed, with dates and an audit note, while keeping existing tasks untouched.

**Architecture:** Reuse `MatterStage.startedAt` and `MatterStage.completedAt`; manual dates take precedence over task-derived state. Add one server action and one focused settings dialog. Hearing times remain `Hearing` records so calendar and reminder behavior stays intact.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Zod, Prisma 5/PostgreSQL, Vitest, Testing Library.

---

## Execution Rules

- Work from `D:\CODEX数据库\AI法律\.tmp\lawlink-upstream`.
- Add the failing test first and run it before production code.
- Commit after each green task.
- Do not stage `.tmp/`.
- Do not add a Prisma migration.
- Do not auto-complete, cancel, or reassign tasks.
- Do not deploy until the user explicitly asks.

## Task 1: Add Manual Stage Status Resolution

**Files:**

- Create: `src/lib/procedure-stage-status.ts`
- Create: `src/tests/lib/procedure-stage-status.test.ts`

**Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import {
  manualProcedureStageStatus,
  resolveCurrentStageIndex,
} from "@/lib/procedure-stage-status";

describe("人工环节状态", () => {
  it("完成时间优先于未完成待办", () => {
    expect(manualProcedureStageStatus({
      completedAt: new Date("2026-12-04T12:00:00+08:00"),
    })).toBe("done");
  });

  it("开始时间使空待办环节成为进行中", () => {
    expect(manualProcedureStageStatus({
      startedAt: new Date("2026-12-04T12:00:00+08:00"),
    })).toBe("active");
  });

  it("没有人工时间时不覆盖现有推导", () => {
    expect(manualProcedureStageStatus({})).toBeNull();
  });
});

describe("当前环节定位", () => {
  it("完成后推进到最近完成环节之后的下一环节", () => {
    expect(resolveCurrentStageIndex([
      "todo",
      "todo",
      "done",
      "todo",
      "todo",
    ])).toBe(3);
  });

  it("有进行中环节时优先选择进行中", () => {
    expect(resolveCurrentStageIndex([
      "done",
      "done",
      "todo",
      "active",
      "todo",
    ])).toBe(3);
  });
});
```

**Step 2: Run test — confirm it fails**

```powershell
npx vitest run src/tests/lib/procedure-stage-status.test.ts
```

Expected: FAIL because `@/lib/procedure-stage-status` does not exist.

**Step 3: Write minimal implementation**

```ts
export type WorkflowStageDisplayStatus =
  | "done"
  | "active"
  | "risk"
  | "todo"
  | "not_applicable";

export function manualProcedureStageStatus(stage: {
  completedAt?: Date | null;
  startedAt?: Date | null;
} | null | undefined): "done" | "active" | null {
  if (stage?.completedAt) return "done";
  if (stage?.startedAt) return "active";
  return null;
}

export function resolveCurrentStageIndex(
  statuses: WorkflowStageDisplayStatus[]
): number {
  if (statuses.length === 0) return -1;
  const lastDone = statuses.reduce(
    (found, status, index) => status === "done" ? index : found,
    -1
  );
  const start = lastDone >= 0 ? lastDone + 1 : 0;
  const active = statuses.findIndex(
    (status, index) =>
      index >= start && (status === "active" || status === "risk")
  );
  if (active >= 0) return active;
  const todo = statuses.findIndex(
    (status, index) => index >= start && status === "todo"
  );
  if (todo >= 0) return todo;
  return Math.max(0, statuses.length - 1);
}
```

**Step 4: Run test — confirm it passes**

```powershell
npx vitest run src/tests/lib/procedure-stage-status.test.ts
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add src/lib/procedure-stage-status.ts src/tests/lib/procedure-stage-status.test.ts
git commit -m "feat: define manual procedure stage status"
```

## Task 2: Add Input Contract and Date Normalization

**Files:**

- Modify: `src/server/procedures/schemas.ts`
- Modify: `src/lib/procedure-stage-status.ts`
- Modify: `src/tests/lib/procedure-stage-status.test.ts`

**Step 1: Add failing date tests**

```ts
import { procedureStageProgressSchema } from "@/server/procedures/schemas";
import { stageProgressDates } from "@/lib/procedure-stage-status";

it("完成环节要求完成日期不早于开始日期", () => {
  const parsed = procedureStageProgressSchema.parse({
    procedureId: "cprocedure000000000000001",
    stageName: "起诉立案",
    status: "COMPLETED",
    startedAt: "2026-12-04",
    completedAt: "2026-12-03",
    note: "",
  });
  expect(() => stageProgressDates(parsed)).toThrow("完成日期不能早于开始日期");
});

it("切回未开始会清空两个日期", () => {
  expect(stageProgressDates({
    status: "PENDING",
    startedAt: "2026-12-04",
    completedAt: "2026-12-05",
  })).toEqual({ startedAt: null, completedAt: null });
});
```

**Step 2: Run test — confirm it fails**

```powershell
npx vitest run src/tests/lib/procedure-stage-status.test.ts
```

Expected: FAIL because the schema and date helper are missing.

**Step 3: Add schema**

```ts
const stageProgressDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式无效")
  .optional()
  .or(z.literal(""));

export const procedureStageProgressSchema = z.object({
  procedureId: z.string().cuid(),
  stageId: z.string().cuid().optional().or(z.literal("")),
  stageName: z.string().trim().min(1).max(40),
  status: z.enum(["PENDING", "IN_PROGRESS", "COMPLETED"]),
  startedAt: stageProgressDateSchema,
  completedAt: stageProgressDateSchema,
  note: z.string().trim().max(500).optional().or(z.literal("")),
});

export type ProcedureStageProgressInput =
  z.infer<typeof procedureStageProgressSchema>;
```

**Step 4: Add explicit date normalization**

```ts
import { civilFromKey } from "@/lib/ui/sh-time";
import { ActionError } from "@/lib/action-error";

export function stageProgressDates(input: {
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  startedAt?: string;
  completedAt?: string;
}) {
  if (input.status === "PENDING") {
    return { startedAt: null, completedAt: null };
  }
  const startedAt = input.startedAt
    ? civilFromKey(input.startedAt)
    : null;
  const completedAt = input.status === "COMPLETED"
    ? input.completedAt
      ? civilFromKey(input.completedAt)
      : null
    : null;
  if (!startedAt) throw new ActionError("请填写开始日期");
  if (input.status === "COMPLETED" && !completedAt) {
    throw new ActionError("请填写完成日期");
  }
  if (completedAt && completedAt < startedAt) {
    throw new ActionError("完成日期不能早于开始日期");
  }
  return { startedAt, completedAt };
}
```

**Step 5: Run test — confirm it passes**

```powershell
npx vitest run src/tests/lib/procedure-stage-status.test.ts
```

Expected: PASS.

**Step 6: Commit**

```powershell
git add src/server/procedures/schemas.ts src/lib/procedure-stage-status.ts src/tests/lib/procedure-stage-status.test.ts
git commit -m "feat: validate manual stage progress dates"
```

## Task 3: Implement the Server Action

**Files:**

- Modify: `src/server/procedures/actions.ts`
- Create: `src/tests/server/procedure-stage-progress.test.ts`

**Step 1: Write the failing server test**

```ts
it("完成环节只更新环节时间，不触碰待办", async () => {
  db.matterStage.findUnique.mockResolvedValue({
    id: STAGE_ID,
    name: "起诉立案",
    procedure: { matterId: MATTER_ID },
  });
  db.matterStage.update.mockResolvedValue({ id: STAGE_ID });

  await setProcedureStageProgress({
    procedureId: PROCEDURE_ID,
    stageId: STAGE_ID,
    stageName: "起诉立案",
    status: "COMPLETED",
    startedAt: "2026-12-04",
    completedAt: "2026-12-05",
    note: "已提交法院立案材料",
  });

  expect(db.matterStage.update).toHaveBeenCalledWith({
    where: { id: STAGE_ID },
    data: {
      startedAt: new Date(2026, 11, 4, 12),
      completedAt: new Date(2026, 11, 5, 12),
    },
  });
  expect(db.task.update).not.toHaveBeenCalled();
  expect(db.task.updateMany).not.toHaveBeenCalled();
});
```

**Step 2: Run test — confirm it fails**

```powershell
npx vitest run src/tests/server/procedure-stage-progress.test.ts
```

Expected: FAIL because `setProcedureStageProgress` is not exported.

**Step 3: Implement the action**

```ts
export async function setProcedureStageProgress(
  input: ProcedureStageProgressInput
) {
  const session = await requireSession("schedule.write");
  const data = procedureStageProgressSchema.parse(input);
  let stageId = data.stageId || "";

  if (!stageId) {
    const ensured = await ensureProcedureStage({
      procedureId: data.procedureId,
      name: data.stageName,
      insertPosition: "END",
    });
    stageId = ensured.id;
  }

  const stage = await prisma.matterStage.findUnique({
    where: { id: stageId },
    select: {
      id: true,
      name: true,
      startedAt: true,
      completedAt: true,
      procedure: { select: { matterId: true } },
    },
  });
  if (!stage) throw new ActionError("环节不存在或已被移除");

  await assertCanHandleMatter(session.user, stage.procedure.matterId);
  await assertMatterWritable(stage.procedure.matterId);
  const dates = stageProgressDates(data);

  await roleMutation(session.user, "schedule.write", async (db) =>
    db.matterStage.update({
      where: { id: stage.id },
      data: dates,
    })
  );

  await roleMutation(session.user, "schedule.write", async (db) =>
    recordTimelineEvent(db, {
      matterId: stage.procedure.matterId,
      eventType: "MATTER_STAGE_PROGRESS",
      title: `环节进度：${stage.name} → ${{
        PENDING: "未开始",
        IN_PROGRESS: "进行中",
        COMPLETED: "已完成",
      }[data.status]}`,
      content: data.note || undefined,
      occurredAt: new Date(),
      refType: "MatterStage",
      refId: stage.id,
    })
  );

  await audit({
    userId: session.user.id,
    action: "MATTER_STAGE_PROGRESS",
    targetType: "MatterStage",
    targetId: stage.id,
    detail: {
      matterId: stage.procedure.matterId,
      status: data.status,
      startedAt: data.startedAt,
      completedAt: data.completedAt,
      note: data.note,
      previousStartedAt: stage.startedAt,
      previousCompletedAt: stage.completedAt,
    },
  });

  await revalidateMatter(stage.procedure.matterId);
  return { ok: true, stageId: stage.id };
}
```

**Step 4: Add authorization and invalid-date tests**

```ts
it("案件归档后拒绝修改环节", async () => {
  db.matterStage.findUnique.mockResolvedValue({
    id: STAGE_ID,
    procedure: { matterId: MATTER_ID },
  });
  db.matter.findUnique.mockResolvedValue({
    id: MATTER_ID,
    status: "ARCHIVED",
  });
  await expect(setProcedureStageProgress(completedInput))
    .rejects.toThrow("归档");
});

it("完成日期早于开始日期时不写库", async () => {
  await expect(setProcedureStageProgress({
    ...completedInput,
    startedAt: "2026-12-05",
    completedAt: "2026-12-04",
  })).rejects.toThrow("完成日期不能早于开始日期");
  expect(db.matterStage.update).not.toHaveBeenCalled();
});
```

**Step 5: Run test — confirm it passes**

```powershell
npx vitest run src/tests/server/procedure-stage-progress.test.ts
```

Expected: PASS.

**Step 6: Commit**

```powershell
git add src/server/procedures/actions.ts src/tests/server/procedure-stage-progress.test.ts
git commit -m "feat: save manual procedure stage progress"
```

## Task 4: Wire Manual Status Into the Workflow

**Files:**

- Modify: `src/app/(app)/matters/[id]/_components/procedure-workflow-panel.tsx`
- Modify: `src/tests/lib/procedure-stage-status.test.ts`

**Step 1: Add a failing precedence test**

```ts
it("人工完成状态优先于仍存在的未完成待办", () => {
  const status = manualProcedureStageStatus({
    completedAt: new Date("2026-12-05T12:00:00+08:00"),
  });
  expect(status).toBe("done");
});
```

**Step 2: Modify status resolution and current-stage selection**

```ts
function statusForStage(
  name: string,
  stage: WorkflowStageSource | null,
  procedure: WorkflowProcedure,
  preservationCases: WorkflowPreservationCase[]
): WorkflowStageStatus {
  const manual = manualProcedureStageStatus(stage);
  if (manual) return manual;
  // Existing task, preservation, hearing, acceptedAt, and concluded rules follow.
}

const currentIndex = resolveCurrentStageIndex(
  stages.map((stage) => stage.status)
);
const currentStage = currentIndex >= 0 ? stages[currentIndex] : null;
```

**Step 3: Run focused regressions**

```powershell
npx vitest run src/tests/lib/procedure-stage-status.test.ts src/tests/server/procedure-gate-transaction.test.ts src/tests/server/procedure-conclude-linkage.test.ts
```

Expected: PASS.

**Step 4: Commit**

```powershell
git add "src/app/(app)/matters/[id]/_components/procedure-workflow-panel.tsx" src/tests/lib/procedure-stage-status.test.ts
git commit -m "feat: prefer manual procedure stage status"
```

## Task 5: Build the Stage Settings Dialog

**Files:**

- Create: `src/app/(app)/matters/[id]/_components/procedure-stage-progress-dialog.tsx`
- Create: `src/tests/app/procedure-stage-progress-dialog.test.tsx`

**Step 1: Write the failing UI test**

```tsx
it("选择已完成后显示开始日期和完成日期", async () => {
  render(
    <ProcedureStageProgressDialog
      open
      onOpenChange={() => {}}
      matterId="cmatter000000000000000001"
      procedureId="cprocedure000000000000001"
      stage={{
        id: "cstage0000000000000000001",
        name: "起诉立案",
        status: "todo",
        startedAt: null,
        completedAt: null,
      }}
    />
  );
  await userEvent.selectOptions(screen.getByLabelText("环节状态"), "COMPLETED");
  expect(screen.getByLabelText("开始日期")).toBeVisible();
  expect(screen.getByLabelText("完成日期")).toBeVisible();
});
```

**Step 2: Run test — confirm it fails**

```powershell
npx vitest run src/tests/app/procedure-stage-progress-dialog.test.tsx
```

Expected: FAIL because the component does not exist.

**Step 3: Implement the dialog**

```tsx
"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  setProcedureStageProgress,
} from "@/server/procedures/actions";

const STATUS_OPTIONS = [
  ["PENDING", "未开始"],
  ["IN_PROGRESS", "进行中"],
  ["COMPLETED", "已完成"],
] as const;

export function ProcedureStageProgressDialog(props: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState(initialStatus(props.stage));
  const [startedAt, setStartedAt] = useState(props.stage.startedAt ?? "");
  const [completedAt, setCompletedAt] = useState(props.stage.completedAt ?? "");
  const [note, setNote] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      await setProcedureStageProgress({
        procedureId: props.procedureId,
        stageId: props.stage.id ?? "",
        stageName: props.stage.name,
        status,
        startedAt: status === "PENDING" ? "" : startedAt,
        completedAt: status === "COMPLETED" ? completedAt : "",
        note,
      });
      toast.success("环节状态已更新");
      props.onOpenChange(false);
      startTransition(() => router.refresh());
    } catch (error) {
      toast.error("更新失败", {
        description: error instanceof Error ? error.message : "请稍后重试",
      });
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <form onSubmit={submit}>
        <Select value={status} onValueChange={(value) => setStatus(value as Status)}>
          <SelectTrigger aria-label="环节状态"><SelectValue /></SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map(([value, label]) => (
              <SelectItem key={value} value={value}>{label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {status !== "PENDING" && (
          <Input
            aria-label="开始日期"
            type="date"
            value={startedAt}
            onChange={(event) => setStartedAt(event.target.value)}
            required
          />
        )}
        {status === "COMPLETED" && (
          <Input
            aria-label="完成日期"
            type="date"
            value={completedAt}
            onChange={(event) => setCompletedAt(event.target.value)}
            required
          />
        )}
        <Textarea
          aria-label="状态备注"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={500}
          placeholder="例如：已向法院提交起诉材料，等待受理"
        />
        <p>修改状态不会办结或删除本环节已有待办。</p>
        <Button type="submit" disabled={pending}>
          {pending ? "保存中…" : "保存"}
        </Button>
      </form>
    </Dialog>
  );
}
```

**Step 4: Run test — confirm it passes**

```powershell
npx vitest run src/tests/app/procedure-stage-progress-dialog.test.tsx
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add "src/app/(app)/matters/[id]/_components/procedure-stage-progress-dialog.tsx" src/tests/app/procedure-stage-progress-dialog.test.tsx
git commit -m "feat: add procedure stage progress dialog"
```

## Task 6: Add the Stage Settings Entry and Preserve Tasks

**Files:**

- Modify: `src/app/(app)/matters/[id]/_components/procedure-workflow-panel.tsx`
- Modify: `src/tests/app/procedure-stage-progress-dialog.test.tsx`

**Step 1: Add a failing interaction test**

```tsx
it("对话框提示待办会保留", () => {
  render(<ProcedureStageProgressDialog {...props} />);
  expect(screen.getByText("修改状态不会办结或删除本环节已有待办。"))
    .toBeVisible();
});
```

**Step 2: Add stage settings state and entry**

```tsx
const [progressStage, setProgressStage] =
  useState<WorkflowStage | null>(null);

// In StageBar:
<button
  type="button"
  className="btn btn-ghost btn-sm"
  onClick={() => onOpenProgress(stage)}
>
  环节设置
</button>

// At the panel root:
{procedure && progressStage ? (
  <ProcedureStageProgressDialog
    open
    onOpenChange={(open) => {
      if (!open) setProgressStage(null);
    }}
    matterId={matter.id}
    procedureId={procedure.id}
    stage={{
      id: progressStage.id,
      name: progressStage.name,
      status: progressStage.status,
      startedAt:
        procedure.stages.find((item) => item.id === progressStage.id)
          ?.startedAt ?? null,
      completedAt:
        procedure.stages.find((item) => item.id === progressStage.id)
          ?.completedAt ?? null,
    }}
  />
) : null}
```

**Step 3: Display retained tasks on completed stages**

```tsx
<span className="t-xs t-mute">
  {stage.status === "done" && openTasks > 0
    ? `已完成 · 保留 ${openTasks} 项待办`
    : null}
</span>
```

**Step 4: Run UI tests**

```powershell
npx vitest run src/tests/app/procedure-stage-progress-dialog.test.tsx src/tests/app/bugfix-workflows.test.tsx
```

Expected: PASS.

**Step 5: Commit**

```powershell
git add "src/app/(app)/matters/[id]/_components/procedure-workflow-panel.tsx" src/tests/app/procedure-stage-progress-dialog.test.tsx
git commit -m "feat: expose stage settings in procedure workflow"
```

## Task 7: Regression and Static Verification

**Files:**

- Update only if tests expose regressions.

**Step 1: Run focused suites**

```powershell
npx vitest run src/tests/lib/procedure-stage-status.test.ts src/tests/server/procedure-stage-progress.test.ts src/tests/app/procedure-stage-progress-dialog.test.tsx src/tests/server/procedure-gate-transaction.test.ts src/tests/server/procedure-conclude-linkage.test.ts src/tests/lib/procedure-stage-defaults.test.ts
```

**Step 2: Run full tests**

```powershell
$env:STORAGE_ENCRYPTION_KEY='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
npm run test:run
```

**Step 3: Run typecheck**

```powershell
$env:NEXT_DIST_DIR='.next-dev'
npx next typegen
npx tsc --noEmit
```

**Step 4: Run lint and build**

```powershell
npm run lint
$env:NEXT_TELEMETRY_DISABLED='1'
$env:NEXT_DIST_DIR='.next-build'
npx next build --webpack
```

**Step 5: Commit fixes if required**

```powershell
git add <only-changed-files>
git commit -m "fix: address procedure stage regression"
```

## Task 8: Production Browser Verification

**Files:**

- Create: `docs/verification/2026-12-04-manual-procedure-stage-status.md`

**Step 1: Verify with GEO browser**

On the formal matter:

1. Open `办案进程`.
2. Select `代理授权`, set it to `已完成`.
3. Select `案情研判`, set it to `已完成`.
4. Select `起诉立案`, set it to `已完成`, keep its existing tasks.
5. Confirm `开庭审理` becomes current.
6. Register a test hearing, then remove only the test record through the approved cancellation path.
7. Confirm the timeline and audit entries.
8. Confirm an archived matter is read-only.

**Step 2: Record evidence**

Record viewport, account role, actions, screenshots, retained task count, and timeline result.

**Step 3: Commit**

```powershell
git add docs/verification/2026-12-04-manual-procedure-stage-status.md
git commit -m "docs: verify manual procedure stage status"
```

## Deployment Handoff

Do not deploy in this plan. After verification, report the image candidate and ask for explicit deployment authorization.
