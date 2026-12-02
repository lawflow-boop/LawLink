"use server";

import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import {
  applyEnterpriseImport,
  previewEnterpriseImport,
} from "@/server/enterprise/importer";
import { requireEnterpriseSession } from "@/server/enterprise/access";

async function requireEnterpriseImporter() {
  return requireEnterpriseSession("enterprise.import");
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
