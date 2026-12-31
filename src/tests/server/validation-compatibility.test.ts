// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { actionErrorMessage } from "@/lib/action-error";
import { archiveSubmitSchema } from "@/server/archive/schemas";
import { procedureCreateSchema, procedureUpdateSchema, deadlineCreateSchema } from "@/server/procedures/schemas";
import { updateCustomFieldDef } from "@/server/custom-fields/actions";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { customFieldDef: { update } } }));
vi.mock("@/lib/auth/session", () => ({ requireSystemAdmin: vi.fn() }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const id = "ckx1a2b3c4d5e6f7g8h9j0k1";

describe("表单校验兼容性", () => {
  it("程序受理日经表单与服务端两次校验后保持原值，也能区分空值与无效日期", () => {
    const input = { matterId: id, type: "FIRST_INSTANCE", acceptedAt: "2026-12-31" };
    const first = procedureCreateSchema.parse(input);
    expect(procedureCreateSchema.parse(first).acceptedAt?.toISOString().slice(0, 10)).toBe(input.acceptedAt);
    expect(procedureUpdateSchema.parse({ id, acceptedAt: first.acceptedAt }).acceptedAt).toEqual(first.acceptedAt);
    expect(procedureUpdateSchema.parse({ id, acceptedAt: "" }).acceptedAt).toBeUndefined();
    expect(procedureCreateSchema.safeParse({ ...input, acceptedAt: "2026-02-30" }).success).toBe(false);
  });

  it("到期日留空时，parse 和 safeParse 都保留中文提示", () => {
    const input = { title: "答复", procedureId: id, dueAt: "" };
    const result = deadlineCreateSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(actionErrorMessage(result.error)).toBe("请选择到期日");
    const error = vi.fn();
    try {
      deadlineCreateSchema.parse(input);
    } catch (err) {
      error(actionErrorMessage(err));
    }
    expect(error).toHaveBeenCalledWith("请选择到期日");
  });

  it("归档动态清单逐项验证状态、文件及人工确认", () => {
    const input = {
      matterId: id, summary: "已履行", closedReason: "JUDGMENT", completedAt: "2026-12-31",
      checklistItems: { proof: { status: "ATTACHED", documentIds: [id] } },
      manualChecks: { checked: { confirmed: false } }
    };
    expect(archiveSubmitSchema.parse(input).checklistItems.proof.documentIds).toEqual([id]);
    expect(archiveSubmitSchema.safeParse({ ...input, manualChecks: { checked: {} } }).success).toBe(false);
    expect(archiveSubmitSchema.safeParse({ ...input, checklistItems: { proof: {} } }).success).toBe(false);
  });

  it("仅更名时不重置自定义字段的类型、选项及必填标记", async () => {
    await updateCustomFieldDef({ id, label: "费用归属" });
    expect(update).toHaveBeenCalledWith({ where: { id }, data: { label: "费用归属" } });
  });
});
