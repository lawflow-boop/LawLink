import { PDFDocument } from "pdf-lib";
import { sha256 } from "@/lib/storage/crypto";
import { shDayKey } from "@/lib/ui/sh-time";
import { ActionError } from "@/lib/action-error";
import { archiveCategory, orderedSelection, type CatalogEntry, type ArchiveSelection } from "@/lib/archive/catalog";
import { submissionChecklist } from "@/lib/archive/checklists";
import { createArchiveDocumentSnapshots } from "./verification";
import type { MatterCategory } from "@prisma/client";

export async function archivePages(bytes: Buffer, mime: string | null) {
  if (mime !== "application/pdf") return null;
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    return pdf.getPageCount() || null;
  } catch {
    return null; // 加密、受损或无法解析的 PDF 不推算页数
  }
}

export async function buildArchiveCatalog(input: {
  matterId: string; category: MatterCategory; userId: string; assignments: ArchiveSelection;
  facts?:unknown; supplement?: import("./schemas").SupplementInput; order: string[]; policyHash: string; policyVersion: string;
}) {
  const checklist = submissionChecklist(input.category,!!input.supplement);
  const { ids, itemIds } = orderedSelection(checklist, input.assignments, input.order);
  const documents = await createArchiveDocumentSnapshots({
    matterId: input.matterId, orderedDocumentIds: ids, itemIdsByDocumentId: itemIds,
    catalog: { actorId: input.userId, countPages: archivePages }
  });
  const seen = new Set<string>();
  const rows: CatalogEntry[] = documents.map(doc => {
    if (seen.has(doc.sha256)) throw new ActionError("所选材料含内容相同的副本，请保留一份。一个文件可关联多个清单项。");
    seen.add(doc.sha256);
    const categoryCN = archiveCategory(doc.checklistItemIds[0]);
    doc.archiveCategory = categoryCN;
    const remarks = doc.checklistItemIds.slice(1).map(archiveCategory);
    if (!doc.isLatest) remarks.push("历史版本");
    return { id: doc.id, seq: doc.order, name: doc.name, categoryCN,
      uploadDate: shDayKey(new Date(doc.uploadedAt!)), pages: doc.pages ? String(doc.pages) : "待核",
      remark: remarks.join("、"), version: doc.version };
  });
  const fingerprint = sha256(Buffer.from(JSON.stringify({
    matterId: input.matterId, userId: input.userId, category: input.category,
    facts:input.facts,supplement: input.supplement, policy: [input.policyHash, input.policyVersion], documents, rows
  })));
  return { documents, rows, fingerprint };
}
