"use server";
import { flagCompanions,syncCompanionDates } from "@/server/tasks/companion-dates";
import { roleMutation, checkRoleMutation } from "@/lib/roles/service";
import { isManager } from "@/lib/permissions";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { audit } from "@/server/audit";
import { assertMatterWritable } from "@/lib/archive/guard";
import { serializeDecimals } from "@/lib/decimal";
import { assertCanAssociateMatter, matterReadVisibilityFilter } from "@/lib/permissions";
import {
  caseCreateSchema,
  caseUpdateSchema,
  caseListFilterSchema,
  targetCreateSchema,
  targetUpdateSchema,
  propertyCreateSchema,
  propertyUpdateSchema,
  propertyRenewSchema,
  deleteSchema,
} from "./schemas-v2";
import { revalidateMatter } from "@/server/matters/route";
import { voidPendingPreservation } from "@/server/reminders/delivery";
import { ActionError } from "@/lib/action-error";

// ━━━━ Read ━━━━

export async function listPreservationCases(input?: z.input<typeof caseListFilterSchema>) {
  const session = await requireSession("matters.read");
  const filter = caseListFilterSchema.parse(input ?? {});

  const accessWhere: Prisma.PreservationCaseWhereInput = {
    OR: [
      { matter: { deletedAt: null, ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) } },
      { matterId: null, ownerId: session.user.id }
    ]
  };
  const where: Prisma.PreservationCaseWhereInput = { AND: [accessWhere] };
  if (filter.status !== "ALL") where.status = filter.status;
  if (filter.matterId) where.matterId = filter.matterId;
  if (filter.search) {
    where.AND = [
      accessWhere,
      {
        OR: [
          { court: { contains: filter.search, mode: "insensitive" } },
          { rulingNumber: { contains: filter.search, mode: "insensitive" } },
          { matter: { title: { contains: filter.search, mode: "insensitive" } } },
          { targets: { some: { name: { contains: filter.search, mode: "insensitive" } } } },
        ]
      }
    ];
  }

  const rows = await prisma.preservationCase.findMany({
    where,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    include: {
      matter: { select: { id: true, internalCode: true, title: true } },
      owner: { select: { id: true, name: true } },
      targets: {
        include: {
          properties: {
            orderBy: { expiryDate: "asc" },
            include: {
              renewals: { orderBy: { renewedAt: "desc" }, take: 3 }
            }
          }
        },
        orderBy: { createdAt: "asc" }
      }
    }
  });
  return serializeDecimals(rows);
}

type PreservationCaseAccess = {
  id: string;
  matterId: string | null;
  ownerId: string | null;
};

async function assertCanAccessPreservationCaseRecord(
  userId: string,
  record: PreservationCaseAccess
) {
  if (record.matterId) {
    await assertCanAssociateMatter(userId, record.matterId);
    return;
  }
  if (record.ownerId !== userId) throw new ActionError("无权操作此保全记录");
}

async function assertCanAccessPreservationCase(userId: string, id: string) {
  const record = await prisma.preservationCase.findUnique({
    where: { id },
    select: { id: true, matterId: true, ownerId: true }
  });
  if (!record) throw new ActionError("保全案件不存在");
  await assertCanAccessPreservationCaseRecord(userId, record);
  return record;
}

// ━━━━ Case CRUD ━━━━

export async function createPreservationCase(input: z.infer<typeof caseCreateSchema>) {
  const session = await requireSession("matters.write");
  const data = caseCreateSchema.parse(input);

  if (data.matterId) {
    const m = await prisma.matter.findUnique({ where: { id: data.matterId } });
    if (!m) throw new ActionError("关联案件不存在");
    await assertCanAssociateMatter(session.user.id, data.matterId);
    await assertMatterWritable(data.matterId);
  }

  const created = await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationCase.create({
    data: {
      matterId: data.matterId ?? null,
      type: data.type,
      court: data.court?.trim() || null,
      rulingNumber: data.rulingNumber?.trim() || null,
      guaranteeType: data.guaranteeType ?? null,
      appliedAt: data.appliedAt ?? null,
      note: data.note?.trim() || null,
      ownerId: data.ownerId ?? null,
      remindDays: data.remindDays,
      status: "ACTIVE",
      // Create first target + property inline if provided
      targets: data.firstTarget?.trim() ? {
        create: {
          name: data.firstTarget.trim(),
          properties: data.firstPropertyType ? {
            create: {
              propertyType: data.firstPropertyType,
              propertyDetail: data.firstPropertyDetail?.trim() || null,
              amount: data.firstAmount != null ? new Prisma.Decimal(data.firstAmount) : null,
              startDate: data.firstStartDate ?? new Date(),
              duration: data.firstDuration ?? 365,
              expiryDate: data.firstExpiryDate ?? new Date(Date.now() + 365 * 86400000),
              status: "ACTIVE"
            }
          } : undefined
        }
      } : undefined
    },
    select: { id: true, matterId: true }
  }));

  await audit({
    userId: session.user.id,
    action: "PRESERVATION_CASE_CREATE",
    targetType: "PreservationCase",
    targetId: created.id,
    detail: { type: data.type }
  });

  revalidatePath("/preservation");
  if (created.matterId) await revalidateMatter(created.matterId);
  return { ok: true, id: created.id };
}

export async function updatePreservationCase(input: z.infer<typeof caseUpdateSchema>) {
  const session = await requireSession("matters.write");
  const data = caseUpdateSchema.parse(input);
  const { id, matterId, court, rulingNumber, note, ownerId, guaranteeType, ...rest } = data;

  const existing = await assertCanAccessPreservationCase(session.user.id, id);
  if (existing.matterId) await assertMatterWritable(existing.matterId);
  if (matterId) {
    await assertCanAssociateMatter(session.user.id, matterId);
    await assertMatterWritable(matterId);
  }

  const patch: Prisma.PreservationCaseUpdateInput = { ...rest };
  if (matterId !== undefined) patch.matter = matterId ? { connect: { id: matterId } } : { disconnect: true };
  if (ownerId !== undefined) patch.owner = ownerId ? { connect: { id: ownerId } } : { disconnect: true };
  if (court !== undefined) patch.court = court?.trim() || null;
  if (rulingNumber !== undefined) patch.rulingNumber = rulingNumber?.trim() || null;
  if (note !== undefined) patch.note = note?.trim() || null;
  if (guaranteeType !== undefined) patch.guaranteeType = guaranteeType ?? null;

  await roleMutation(session.user, "matters.write", async roleDb => {
    await roleDb.preservationCase.update({ where: { id }, data: patch });
    // F-1 阶段一：档位（remindDays）、保全负责人或关联案件变化会改变提醒集合——
    // 作废该保全下全部 PENDING 档位登记，下次扫描按当前事实重新登记
    if (data.remindDays !== undefined || ownerId !== undefined || matterId !== undefined) {
      const props = await roleDb.preservationProperty.findMany({
        where: { target: { caseId: id } },
        select: { id: true }
      });
      await voidPendingPreservation(props.map((p) => p.id), "SUPERSEDED", "CASE_MUTATED", roleDb);
    }
  });

  await audit({
    userId: session.user.id,
    action: "PRESERVATION_CASE_UPDATE",
    targetType: "PreservationCase",
    targetId: id
  });

  revalidatePath("/preservation");
  if (existing.matterId) await revalidateMatter(existing.matterId);
  return { ok: true };
}

export async function deletePreservationCase(input: z.infer<typeof deleteSchema>) {
  const session = await requireSession("matters.write");
  const data = deleteSchema.parse(input);
  if (!isManager(session.user)) {
    throw new ActionError("仅具备行政职务人员可删除保全记录");
  }

  const cs = await assertCanAccessPreservationCase(session.user.id, data.id);
  if (cs.matterId) await assertMatterWritable(cs.matterId);

  await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationCase.delete({ where: { id: data.id } }));

  await audit({
    userId: session.user.id,
    action: "PRESERVATION_CASE_DELETE",
    targetType: "PreservationCase",
    targetId: data.id
  });

  revalidatePath("/preservation");
  if (cs.matterId) await revalidateMatter(cs.matterId);
  return { ok: true };
}

// ━━━━ Target CRUD ━━━━

export async function addTarget(input: z.infer<typeof targetCreateSchema>) {
  const session = await requireSession("matters.write");
  const data = targetCreateSchema.parse(input);

  const cs = await assertCanAccessPreservationCase(session.user.id, data.caseId);
  if (cs.matterId) await assertMatterWritable(cs.matterId);

  const created = await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationTarget.create({
    data: { caseId: data.caseId, name: data.name.trim(), note: data.note?.trim() || null }
  }));

  revalidatePath("/preservation");
  if (cs.matterId) await revalidateMatter(cs.matterId);
  return { ok: true, id: created.id };
}

export async function updateTarget(input: z.infer<typeof targetUpdateSchema>) {
  const session = await requireSession("matters.write");
  const data = targetUpdateSchema.parse(input);
  const target = await prisma.preservationTarget.findUnique({
    where: { id: data.id },
    include: { case: { select: { id: true, matterId: true, ownerId: true } } }
  });
  if (!target) throw new ActionError("被保全人不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, target.case);
  if (target.case.matterId) await assertMatterWritable(target.case.matterId);

  const patch: Prisma.PreservationTargetUpdateInput = {};
  if (data.name !== undefined) patch.name = data.name.trim();
  if (data.note !== undefined) patch.note = data.note?.trim() || null;
  await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationTarget.update({ where: { id: data.id }, data: patch }));
  revalidatePath("/preservation");
  return { ok: true };
}

export async function deleteTarget(id: string) {
  const session = await requireSession("matters.write");
  const target = await prisma.preservationTarget.findUnique({
    where: { id },
    include: { case: { select: { id: true, matterId: true, ownerId: true } } }
  });
  if (!target) throw new ActionError("被保全人不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, target.case);
  if (target.case.matterId) await assertMatterWritable(target.case.matterId);

  await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationTarget.delete({ where: { id } }));
  revalidatePath("/preservation");
  return { ok: true };
}

// ━━━━ Property CRUD ━━━━

export async function addProperty(input: z.infer<typeof propertyCreateSchema>) {
  const session = await requireSession("matters.write");
  const data = propertyCreateSchema.parse(input);
  if (data.expiryDate <= data.startDate) throw new ActionError("到期日期必须晚于生效日期");

  const target = await prisma.preservationTarget.findUnique({
    where: { id: data.targetId },
    include: { case: { select: { id: true, matterId: true, ownerId: true } } }
  });
  if (!target) throw new ActionError("被保全人不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, target.case);
  if (target.case.matterId) await assertMatterWritable(target.case.matterId);

  const created = await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationProperty.create({
    data: {
      targetId: data.targetId,
      propertyType: data.propertyType,
      propertyDetail: data.propertyDetail?.trim() || null,
      amount: data.amount != null ? new Prisma.Decimal(data.amount) : null,
      startDate: data.startDate,
      duration: data.duration,
      expiryDate: data.expiryDate,
      status: "ACTIVE"
    }
  }));

  await audit({
    userId: session.user.id,
    action: "PRESERVATION_PROPERTY_CREATE",
    targetType: "PreservationProperty",
    targetId: created.id,
    detail: { propertyType: data.propertyType }
  });

  revalidatePath("/preservation");
  if (target.case.matterId) await revalidateMatter(target.case.matterId);
  return { ok: true, id: created.id };
}

export async function updateProperty(input: z.infer<typeof propertyUpdateSchema>) {
  const session = await requireSession("matters.write");
  const data = propertyUpdateSchema.parse(input);
  const { id, amount, propertyDetail } = data;
  const property = await prisma.preservationProperty.findUnique({
    where: { id },
    include: { target: { include: { case: { select: { id: true, matterId: true, ownerId: true } } } } }
  });
  if (!property) throw new ActionError("保全财产不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, property.target.case);
  if (property.target.case.matterId) await assertMatterWritable(property.target.case.matterId);

  const patch: Prisma.PreservationPropertyUpdateInput = {};
  if (amount !== undefined) patch.amount = amount != null ? new Prisma.Decimal(amount) : null;
  if (propertyDetail !== undefined) patch.propertyDetail = propertyDetail?.trim() || null;
  if (data.propertyType !== undefined) patch.propertyType = data.propertyType;

  await roleMutation(session.user, "matters.write", async roleDb => roleDb.preservationProperty.update({ where: { id }, data: patch }));

  await audit({
    userId: session.user.id,
    action: "PRESERVATION_PROPERTY_UPDATE",
    targetType: "PreservationProperty",
    targetId: id,
    detail: { fields: Object.keys(patch) }
  });
  revalidatePath("/preservation");
  return { ok: true };
}

export async function renewProperty(input: z.infer<typeof propertyRenewSchema>) {
  const session = await requireSession("matters.write");
  const data = propertyRenewSchema.parse(input);

  const prop = await prisma.preservationProperty.findUnique({
    where: { id: data.propertyId },
    include: { target: { include: { case: { select: { id: true, matterId: true, ownerId: true } } } } }
  });
  if (!prop) throw new ActionError("保全财产不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, prop.target.case);
  if (prop.status === "LIFTED") throw new ActionError("已解除的保全不可续保");
  if (prop.target.case.matterId) await assertMatterWritable(prop.target.case.matterId);
  if (data.newExpiryDate <= prop.expiryDate) {
    throw new ActionError("新到期日必须晚于原到期日");
  }

  await prisma.$transaction(async db => {
    await checkRoleMutation(db, session.user, "matters.write");
    const updated=await db.preservationProperty.updateMany({where:{id:prop.id,expiryDate:prop.expiryDate,status:{not:"LIFTED"}},data:{expiryDate:data.newExpiryDate,status:"RENEWED"}});
    if(!updated.count)throw new ActionError("保全状态或日期已变化，请刷新后重试");
    await db.preservationPropertyRenewal.create({
      data: {
        propertyId: data.propertyId,
        renewedAt: new Date(),
        oldExpiryDate: prop.expiryDate,
        newExpiryDate: data.newExpiryDate,
        renewalDuration: data.renewalDuration,
        note: data.note?.trim() || null,
        performedById: session.user.id
      }
    });
    if (prop.target.case.matterId) await syncCompanionDates(db, session.user.id, prop.target.case.matterId, "PRESERVATION_PROPERTY", prop.id, prop.expiryDate, data.newExpiryDate);
    // F-1 阶段一：续封改期后旧档位登记全部作废（到期日变了，旧档位提醒失效）
    await voidPendingPreservation([data.propertyId], "SUPERSEDED", "RENEWED", db);
  });

  revalidatePath("/preservation");
  if (prop.target.case.matterId) await revalidateMatter(prop.target.case.matterId);
  return { ok: true };
}

export async function liftProperty(propertyId: string) {
  const session = await requireSession("matters.write");
  const prop = await prisma.preservationProperty.findUnique({
    where: { id: propertyId },
    include: { target: { include: { case: { select: { id: true, matterId: true, ownerId: true } } } } }
  });
  if (!prop) throw new ActionError("保全财产不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, prop.target.case);
  if (prop.target.case.matterId) await assertMatterWritable(prop.target.case.matterId);

  await roleMutation(session.user, "matters.write", async roleDb => {
    await roleDb.preservationProperty.update({
      where: { id: propertyId },
      data: {
        status: "LIFTED",
      }
    });
    // F-1 阶段一：解除后不再有续封提醒，残余 PENDING 登记取消
    if(prop.target.case.matterId)await flagCompanions(roleDb,session.user.id,prop.target.case.matterId,"PRESERVATION_PROPERTY",prop.id,"保全已解除");
    await voidPendingPreservation([propertyId], "CANCELLED", "LIFTED", roleDb);
  });

  revalidatePath("/preservation");
  if (prop.target.case.matterId) await revalidateMatter(prop.target.case.matterId);
  return { ok: true };
}

export async function deleteProperty(id: string) {
  const session = await requireSession("matters.write");
  const property = await prisma.preservationProperty.findUnique({
    where: { id },
    include: { target: { include: { case: { select: { id: true, matterId: true, ownerId: true } } } } }
  });
  if (!property) throw new ActionError("保全财产不存在");
  await assertCanAccessPreservationCaseRecord(session.user.id, property.target.case);
  if (property.target.case.matterId) await assertMatterWritable(property.target.case.matterId);

  await roleMutation(session.user, "matters.write", async roleDb => {
    await roleDb.preservationProperty.delete({ where: { id } });
    // F-1 阶段一：对象删除，残余 PENDING 登记取消（台账行保留作历史）
    await voidPendingPreservation([id], "CANCELLED", "OBJECT_DELETED", roleDb);
  });
  revalidatePath("/preservation");
  return { ok: true };
}

// for dashboard alerts
export async function listExpiringProperties(daysAhead = 60) {
  const session = await requireSession("matters.read");
  const end = new Date();
  end.setDate(end.getDate() + daysAhead);

  const rows = await prisma.preservationProperty.findMany({
    where: {
      status: { in: ["ACTIVE", "RENEWED"] },
      expiryDate: { lte: end },
      target: {
        case: {
          OR: [
            { matter: { deletedAt: null, ...matterReadVisibilityFilter(session.user.id, session.user.role, session.user.rolePermissions) } },
            { matterId: null, ownerId: session.user.id }
          ]
        }
      }
    },
    orderBy: { expiryDate: "asc" },
    include: {
      target: {
        include: {
          case: {
            include: { matter: { select: { id: true, internalCode: true, title: true } } }
          }
        }
      }
    }
  });
  return serializeDecimals(rows);
}
