"use server";

import { z } from "zod/v3";
import { ActionError } from "@/lib/action-error";
import {
  ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE,
  MAX_ENTERPRISE_IMPORT_BYTES,
} from "@/lib/enterprise/import-policy";
import {
  getEnterpriseImportBatchStatus,
} from "@/server/enterprise/actions";
import {
  toPublicEnterpriseImportSummary,
  type PublicEnterpriseImportSummary,
} from "@/server/enterprise/import-public";
import {
  applyEnterpriseImport,
  previewEnterpriseImport,
} from "@/server/enterprise/importer";
import { requireEnterpriseImportAdmin } from "@/server/enterprise/access";

async function requireEnterpriseImporter() {
  return requireEnterpriseImportAdmin();
}

const pollEnterpriseImportSchema = z
  .object({
    batchId: z
      .string()
      .transform((value) => value.normalize("NFKC").trim())
      .pipe(z.string().min(1).max(100)),
  })
  .strict();

export async function previewEnterpriseImportAction(formData: FormData) {
  const session = await requireEnterpriseImporter();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new ActionError("请选择爱企查企业导出文件");
  }
  if (file.size > MAX_ENTERPRISE_IMPORT_BYTES) {
    throw new ActionError(ENTERPRISE_IMPORT_FILE_TOO_LARGE_MESSAGE);
  }

  const summary = await previewEnterpriseImport({
    bytes: Buffer.from(await file.arrayBuffer()),
    fileName: file.name,
    mimeType: file.type,
    importedById: session.user.id,
  });
  return toPublicEnterpriseImportSummary(summary);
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
  const summary = await applyEnterpriseImport({ batchId: parsed.batchId });
  return toPublicEnterpriseImportSummary(summary);
}

export async function pollEnterpriseImportBatchAction(input: {
  batchId: string;
}): Promise<PublicEnterpriseImportSummary | null> {
  const session = await requireEnterpriseImporter();
  const parsed = pollEnterpriseImportSchema.safeParse(input);
  if (!parsed.success) {
    throw new ActionError("企业导入批次参数无效");
  }
  const status = await getEnterpriseImportBatchStatus({
    batchId: parsed.data.batchId,
  }, {
    requireEnterpriseImportAdmin: async () => session,
  });
  return status ? toPublicEnterpriseImportSummary(status) : null;
}
