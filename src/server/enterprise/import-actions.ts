"use server";

import { z } from "zod";
import { ActionError } from "@/lib/action-error";
import {
  listEnterpriseImportBatches,
  type EnterpriseImportBatchSummary,
} from "@/server/enterprise/actions";
import {
  applyEnterpriseImport,
  previewEnterpriseImport,
} from "@/server/enterprise/importer";
import { requireEnterpriseSession } from "@/server/enterprise/access";

async function requireEnterpriseImporter() {
  return requireEnterpriseSession("enterprise.import");
}

const pollEnterpriseImportSchema = z
  .object({
    batchId: z
      .string()
      .transform((value) => value.normalize("NFKC").trim())
      .pipe(z.string().min(1).max(100)),
    take: z.number().int().min(1).max(20).default(20),
  })
  .strict();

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

export async function pollEnterpriseImportBatchAction(input: {
  batchId: string;
  take?: number;
}): Promise<EnterpriseImportBatchSummary | null> {
  const parsed = pollEnterpriseImportSchema.safeParse(input);
  if (!parsed.success) {
    throw new ActionError("企业导入批次参数无效");
  }
  const batches = await listEnterpriseImportBatches({
    take: parsed.data.take,
  });
  return batches.find((batch) => batch.id === parsed.data.batchId) ?? null;
}
