import { prisma } from "@/lib/prisma";
import { parseArchiveSnapshot } from "./snapshot";
import { officePreviewKind, isInlinePreviewable } from "@/lib/storage/mime-ext";

export function borrowOptions(value: unknown) {
  // 旧记录仅含 ID 数组，始终按只读预览处理。
  const data = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const ids = Array.isArray(value) ? value : data.ids;
  return { ids: Array.isArray(ids) ? ids.filter((v): v is string => typeof v === "string") : [], download: data.download === true };
}

export function borrowedFiles(row: { scope: string; documentIds: unknown; archiveRecord: { checklistJson: unknown } }) {
  const snapshot = parseArchiveSnapshot(row.archiveRecord.checklistJson);
  if (!snapshot) return [];
  const { ids } = borrowOptions(row.documentIds);
  return snapshot.documents.filter(d => snapshot.documentIds.includes(d.id) &&
    (row.scope === "WHOLE_VOLUME" || (row.scope === "LISTED" && ids.includes(d.id))));
}

export function activeBorrow(userId: string) {
  return { applicantId: userId, status: "APPROVED", returnedAt: null, accessUntil: { gt: new Date() },
    archiveRecord: { status: "APPROVED" as const, matter: { deletedAt: null, teamAccessRestricted: false } } };
}

export async function mayBorrowDocument(userId: string, doc: { id: string; matterId: string | null; sha256?: string | null }, download: boolean) {
  if (!doc.matterId || !doc.sha256) return false;
  const where = activeBorrow(userId);
  const rows = await prisma.archiveBorrowRequest.findMany({
    where: { ...where, archiveRecord: { ...where.archiveRecord, matterId: doc.matterId } },
    select: { scope: true, documentIds: true, archiveRecord: { select: { checklistJson: true } } }
  });
  return rows.some(row => (!download || borrowOptions(row.documentIds).download) &&
    borrowedFiles(row).some(d => d.id === doc.id && d.sha256 === doc.sha256));
}

export function borrowLinks(row: Parameters<typeof borrowedFiles>[0]) {
  return borrowedFiles(row).map(d => ({
    id: d.id, name: d.name, download: borrowOptions(row.documentIds).download,
    preview: officePreviewKind(d.mimeType, d.name) ? "preview" : isInlinePreviewable(d.mimeType) ? "download?inline=1" : null
  }));
}
