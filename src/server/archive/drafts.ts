import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { hasCustomPermission, scopeFor, type RoleUser } from "@/lib/roles/catalog";
import { resolveRoleUser } from "@/lib/roles/service";
import { formLabels, draftSchema, type ArchiveDraftInput } from "./schemas";
import type { ArchiveFile } from "@/lib/archive/matching";

export async function draftAccess(
  db: Prisma.TransactionClient,
  user: RoleUser & { id: string },
  matterId: string,
) {
  const actor = await resolveRoleUser(user.id, user.role, db);
  const matter = await db.matter.findFirst({
    where: { id: matterId, deletedAt: null },
    select: { status: true, ownerId: true, members: { where: { userId: user.id }, select: { role: true } } },
  });
  if (!actor.enabled || !matter || !hasCustomPermission(actor, "matters.read"))
    throw new ActionError("无法访问本案");
  const owner = matter.ownerId === user.id;
  const lead = owner || matter.members.some((m) => m.role === "LEAD" || m.role === "CO_LEAD");
  const submit = lead && hasCustomPermission(actor, "archive.submit");
  if (
    !submit &&
    (!(owner || matter.members.length) ||
      scopeFor(actor, "archive.prepare") !== "OWN" ||
      !hasCustomPermission(actor, "documents.read"))
  )
    throw new ActionError("仅经授权的本案成员可整理归档材料");
  if (matter.status === "ARCHIVED" && (!submit || scopeFor(actor, "archive.supplement") !== "OWN"))
    throw new ActionError("补充归档须单独授权");
  return {
    submit,
    status: matter.status,
    upload: hasCustomPermission(actor, "documents.write"),
    read: hasCustomPermission(actor, "documents.read"),
    download: hasCustomPermission(actor, "documents.download"),
  };
}

export function restoreDraft(
  payload: unknown,
  files: ArchiveFile[],
  sameActor: boolean,
  submit: boolean,
  status: string,
) {
  const parsed = draftSchema.safeParse(payload);
  if (!parsed.success) return null;
  const data = parsed.data;
  const available = new Map(files.map((d) => [d.id, d]));
  const invalid = new Set<string>();
  const assignments = Object.fromEntries(
    Object.entries(data.assignments).map(([key, ids]) => [
      key,
      ids.filter((id) => {
        const file = available.get(id);
        if (file?.isLatest && file.sha256 && data.versions[id] === file.version + "-" + file.sha256) return true;
        invalid.add(id);
        return false;
      }),
    ]),
  );
  if (data.details)
    for (const key of Object.keys(formLabels)) {
      if (data.assignments[key]?.some((id) => invalid.has(id))) delete data.details.itemNotes[key];
    }
  const stable = sameActor && submit && !invalid.size && data.status === status;
  return {
    assignments,
    order: data.order.filter((id) => !invalid.has(id) && available.has(id)),
    skipped: invalid.size,
    details: submit ? data.details : undefined,
    verification: stable ? data.verification : undefined,
    statusChanged: data.status !== status,
  };
}

export async function writeDraft(
  db: Prisma.TransactionClient,
  user: RoleUser & { id: string },
  matterId: string,
  revision: number,
  input: ArchiveDraftInput | null,
) {
  const access = await draftAccess(db, user, matterId);
  if (input && input.status !== access.status) throw new ActionError("案件状态已变化，请重新打开归档");
  if (await db.archiveRecord.findFirst({ where: { matterId, status: "PENDING_REVIEW" }, select: { id: true } }))
    throw new ActionError("归档已送审，草稿不可修改");
  const old = await db.archiveDraft.findUnique({ where: { matterId } });
  const conflict = new ActionError("草稿已更新，请重新打开后核对，未覆盖他人的改动");
  if ((old?.revision ?? 0) !== revision) throw conflict;
  if (!input && !access.submit) throw new ActionError("无权提交归档");
  if (input && !access.submit) {
    // 协助整理只写材料和排序。保留承办律师的文字，清空所有人工确认。
    const previous = draftSchema.safeParse(old?.payload);
    input.details = previous.success ? previous.data.details : undefined;
    if (previous.success && input.details) {
      for (const key of Object.keys(formLabels)) {
        if (JSON.stringify(previous.data.assignments[key]) !== JSON.stringify(input.assignments[key]))
          delete input.details.itemNotes[key];
      }
    }
    input.verification = undefined;
  }
  if (input) {
    const ids = [...new Set(Object.values(input.assignments).flat())];
    const docs = await db.document.findMany({
      where: { matterId, id: { in: ids }, deletedAt: null },
      select: { id: true, version: true, sha256: true },
    });
    if (docs.length !== ids.length || docs.some((d) => input.versions[d.id] !== d.version + "-" + d.sha256))
      throw new ActionError("材料已变更，请重新打开后选择");
  }
  const data = { updatedById: user.id, payload: input ?? { submitted: true } };
  if (!old) {
    const created = await db.archiveDraft.createMany({ data: [{ matterId, ...data }], skipDuplicates: true });
    if (!created.count) throw conflict;
  } else {
    const saved = await db.archiveDraft.updateMany({
      where: { matterId, revision },
      data: { ...data, revision: { increment: 1 } },
    });
    if (!saved.count) throw conflict;
  }
  return revision + 1;
}
