"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSystemAdmin } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { getWorkflowToggles, saveWorkflowToggles } from "./workflow-toggles";
// ZodError 的 digest 透出靠 action-error 的原型注入（见该模块说明）。本文件用 zod
// 校验但不抛 ActionError，显式副作用导入以免依赖「其他模块碰巧先加载」。
import "@/lib/action-error";

const saveSchema = z.object({
  externalContactReview: z.boolean()
});

export async function saveWorkflowTogglesAction(input: z.infer<typeof saveSchema>) {
  const session = await requireSystemAdmin();
  const data = saveSchema.parse(input);
  await saveWorkflowToggles(data);
  await audit({
    userId: session.user.id,
    action: "WORKFLOW_TOGGLES_SAVE",
    targetType: "SystemSetting",
    targetId: "workflowToggles",
    detail: data
  });
  revalidatePath("/admin/firm-profile");
  revalidatePath("/admin/firm-profile");
  return { ok: true };
}

export async function getWorkflowTogglesAction() {
  await requireSystemAdmin();
  return getWorkflowToggles();
}
