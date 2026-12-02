"use server";

import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import { requireSession } from "@/lib/auth/session";
import { isManager } from "@/lib/permissions";
import {
  applyEnterpriseImport,
  previewEnterpriseImport,
} from "@/server/enterprise/importer";

async function requireEnterpriseImporter() {
  const session = await requireSession("enterprise.import");
  if (
    session.user.role !== "CUSTOM" &&
    !isManager(session.user)
  ) {
    throw new ActionError(
      "仅合伙人、获业务管理权人员或具企业导入权限的角色可导入企业档案",
    );
  }
  return session;
}

export async function previewEnterpriseImportAction(formData: FormData) {
  const session = await requireEnterpriseImporter();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new ActionError("请选择爱企查企业导出文件");
  }

  return previewEnterpriseImport({
    bytes: Buffer.from(await file.arrayBuffer()),
    fileName: file.name,
    mimeType: file.type,
    importedById: session.user.id,
  });
}

export async function applyEnterpriseImportAction(input: {
  batchId: string;
}) {
  await requireEnterpriseImporter();
  const parsed = z
    .object({
      batchId: z.string().trim().min(1).max(100),
    })
    .strict()
    .parse(input);
  return applyEnterpriseImport({ batchId: parsed.batchId });
}
