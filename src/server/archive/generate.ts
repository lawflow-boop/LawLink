"use server";
import { requireSession } from "@/lib/auth/session";
import { approvalTransaction } from "@/lib/approvals/service";
import { checkRoleMutation } from "@/lib/roles/service";
import { hasCustomPermission } from "@/lib/roles/catalog";
import { matterFinanceVisibilityFilter } from "@/lib/permissions";
import { storage } from "@/lib/storage";
import { encryptBuffer, sha256 } from "@/lib/storage/crypto";
import { ActionError } from "@/lib/action-error";
import { audit } from "@/server/audit";
import { draftAccess } from "./drafts";
import { formInput } from "./schemas";
import { formSource } from "./admin-forms";
import { archiveForm } from "./forms";

export async function prepareArchiveForm(value: ReturnType<typeof formInput.parse>) {
  const { user } = await requireSession("documents.write");
  const input = formInput.parse(value);
  const { matterId, kind, confirmHash } = input;
  const result = await approvalTransaction(async (db) => {
    await checkRoleMutation(db, user, "documents.write");
    const access = await draftAccess(db, user, matterId);
    if (
      !access.submit ||
      !hasCustomPermission(user, "documents.read") ||
      access.status !== "CLOSED" ||
      (await db.archiveRecord.findFirst({ where: { matterId, status: "PENDING_REVIEW" } }))
    )
      throw new ActionError("仅结案后、送审前可由本案主办或协办生成登记材料");
    const source = await formSource(db, input);
    let finance: string | null = null;
    if (
      kind === "closing_form" &&
      hasCustomPermission(user, "finance.read") &&
      (await db.matter.findFirst({
        where: {
          id: matterId,
          ...matterFinanceVisibilityFilter(
            user.id,
            user.role,
            user.rolePermissions,
            user.managerAuthorized === true,
          ),
        },
        select: { id: true },
      }))
    ) {
      const counts = await db.feeEntry.groupBy({
        by: ["confirmState"],
        where: { matterId, type: "RECEIVED", moneyKind: "LAWYER_FEE" },
        _count: true,
      });
      const count = (state: string) => counts.find((r) => r.confirmState === state)?._count ?? 0;
      finance =
        "律师费实收登记　已确认 " +
        count("CONFIRMED") +
        " 笔，待确认 " +
        count("PENDING") +
        " 笔。仅供本页核对，退款、更正及余额请查财务台账。";
    }
    if (!confirmHash) return { ...source, finance, id: null };
    if (confirmHash !== source.hash) throw new ActionError("表单来源已经变化，请重新预览");
    const previous = await db.document.findFirst({
      where: {
        matterId,
        deletedAt: null,
        isLatest: true,
        templateContextSnapshot: { path: ["hash"], equals: source.hash },
      },
      select: { id: true, sha256: true, templateContextSnapshot: true },
    });
    if (previous && (previous.templateContextSnapshot as { digest?: string }).digest === previous.sha256)
      return { ...source, finance, id: previous.id };
    const bytes = await archiveForm(source.title, source.lines, new Date());
    const enc = encryptBuffer(bytes);
    const path = await storage.writeFile("m_" + matterId, enc.ciphertext);
    const digest = sha256(bytes);
    const doc = await db.document.create({
      data: {
        matterId,
        name: source.title + "（系统生成）.docx",
        category: "PROCEDURE",
        sourceOrigin: "TEAM_PRODUCED",
        uploadedById: user.id,
        tags: ["归档行政材料", source.title],
        size: bytes.length,
        sha256: digest,
        templateContextSnapshot: { archiveForm: true, kind, hash: source.hash, digest },
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        path,
        encrypted: true,
        algorithm: enc.algorithm,
        iv: enc.iv.toString("base64"),
        authTag: enc.authTag.toString("base64"),
      },
    });
    return { ...source, finance, id: doc.id };
  });
  if (result.id)
    await audit({
      userId: user.id,
      action: "ARCHIVE_FORM_CONFIRM",
      targetType: "Document",
      targetId: result.id,
      detail: { matterId, kind, hash: result.hash },
    });
  return result;
}
