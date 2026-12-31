"use server";

import { MatterCategory, SealType } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ActionError } from "@/lib/action-error";
import { requireSystemAdmin } from "@/lib/auth/session";
import { auditTx } from "@/server/audit";
import { approvalTransaction } from "@/lib/approvals/service";
import { SELF_CONFIRM_SETTING_KEY, loadSelfConfirmList, type SelfConfirmList } from "@/lib/approvals/self-confirm";

export async function getSelfConfirmListAdmin(): Promise<SelfConfirmList> {
  await requireSystemAdmin();
  return loadSelfConfirmList(prisma);
}

const scope = z.object({
  categories: z.array(z.nativeEnum(MatterCategory)),
  sealTypes: z.array(z.nativeEnum(SealType))
}).strict();

const edit = z.object({
  action: z.enum(["DOCUMENT_APPROVE", "SEAL_APPROVE"]),
  before: scope.nullable(),
  after: scope.nullable()
}).strict();

/** 只有被编辑的事项可以变更。未编辑的案类与章种从事务内原值继承。 */
export async function saveSelfConfirmListAdmin(input: z.input<typeof edit>) {
  const session = await requireSystemAdmin();
  const { action, before, after } = edit.parse(input);
  if (action === "DOCUMENT_APPROVE" && after?.sealTypes.length) throw new ActionError("文书送审不适用章种限制");
  const items = await approvalTransaction(async tx => {
    const current = (await loadSelfConfirmList(tx)).items;
    const matches = current.filter(item => item.action === action);
    const item = matches[0];
    const actual = item ? { categories: item.categories ?? [], sealTypes: item.sealTypes ?? [] } : null;
    if (matches.length > 1 || JSON.stringify(actual) !== JSON.stringify(before)) {
      throw new ActionError("自确认范围已变化或存在重复配置，请刷新并核对后再保存");
    }
    const updated = current.filter(entry => entry.action !== action);
    if (after) updated.push({ action, ...after });
    const value = { items: updated };
    await tx.systemSetting.upsert({
      where: { key: SELF_CONFIRM_SETTING_KEY },
      create: { key: SELF_CONFIRM_SETTING_KEY, value },
      update: { value }
    });
    await auditTx(tx, {
      userId: session.user.id,
      action: "APPROVAL_SELF_CONFIRM_LIST_SAVE",
      targetType: "SystemSetting",
      targetId: SELF_CONFIRM_SETTING_KEY,
      detail: { action, before, after }
    });
    return updated;
  });
  revalidatePath("/admin/approval-permissions");
  return items;
}
