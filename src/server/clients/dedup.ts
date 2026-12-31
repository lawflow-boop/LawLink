"use server";

/**
 * 客户查重与合并服务动作（报告 P0-1）。
 *
 * - checkClientDuplicate：三入口（建档/编辑/导入）统一查重——证件精确命中
 *   （含软删，身份持续唯一）+ 同名未删提示疑似；
 * - mergeClients：存量重复档案合并——只调整当前主体关联（联系人、收案、
 *   案件客户关联、主办客户指向），不改写历史冲突核查/审批/委托/正式成果
 *   中的身份快照；被合并档案软删并在审计中保留映射与依据。
 */
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/auth/session";
import { clientVisibilityFilter, isManager } from "@/lib/permissions";
import { checkRoleMutation } from "@/lib/roles/service";
import { scopeFor } from "@/lib/roles/catalog";
import { auditTx } from "@/server/audit";
import {
  normalizeIdNumber,
  duplicateWhereInput,
  nameWhereInput,
  type ClientDuplicateCheck
} from "@/lib/clients/identity";
import type { ClientIdType } from "@prisma/client";
import { clientIdTypeSchema } from "./schemas";
import { z } from "zod";
import { ActionError } from "@/lib/action-error";

const candidateSelect = {
  id: true,
  name: true,
  type: true,
  internalCode: true,
  deletedAt: true
} as const;

export async function checkClientDuplicate(input: {
  idType?: ClientIdType | string | null;
  idNumber?: string | null;
  name?: string;
  excludeId?: string;
}): Promise<ClientDuplicateCheck> {
  const {user} = await requireSession("clients.write");
  const idType = input.idType ? clientIdTypeSchema.parse(input.idType) : null;
  const idNumber = normalizeIdNumber(input.idNumber);
  const visible = clientVisibilityFilter(user.id,user.role,user.rolePermissions,isManager(user));
  const [exact, names] = await Promise.all([
    idType && idNumber ? prisma.client.findFirst({
      where: duplicateWhereInput({idType, idNumber, excludeId:input.excludeId}),
      select: {id:true, deletedAt:true}
    }) : null,
    input.name?.trim() ? prisma.client.findMany({
      where:{AND:[visible,nameWhereInput({name:input.name,excludeId:input.excludeId})]},
      select:candidateSelect, orderBy:[{updatedAt:"desc"},{id:"asc"}], take:5
    }) : []
  ]);
  const match = exact && !exact.deletedAt ? await prisma.client.findFirst({
    where: { id:exact.id, deletedAt:null, AND:[visible] }, select:candidateSelect
  }) : null;
  return {idNumberDuplicate:match, unavailable:!!exact && !match, nameDuplicates:names};
}

async function requireMergeAccess() {
  const session = await requireSession("clients.write");
  if (session.user.role !== "CUSTOM" && !isManager(session.user)) {
    throw new ActionError("仅具备行政职务或获授权岗位可合并客户档案");
  }
  return session;
}

const mergeSchema = z.object({
  keepId: z.string().cuid(),
  mergeId: z.string().cuid(),
  basis: z.string().trim().min(1, "请填写合并依据").max(200)
}).refine(v => v.keepId !== v.mergeId, { message: "不能与自身合并" });

/** 按客户编号（KH-…）发起合并（页面入口用；编号解析后走 mergeClients 同一事务） */
export async function mergeClientsByCode(input: {
  keepId: string;
  mergeCode: string;
  basis: string;
}) {
  const {user} = await requireMergeAccess();
  const code = input.mergeCode.trim();
  const target = await prisma.client.findFirst({
    where: { internalCode: code, deletedAt: null, AND:[clientVisibilityFilter(user.id,user.role,user.rolePermissions,isManager(user))] },
    select: { id: true, name: true }
  });
  if (!target) throw new ActionError(`未找到编号为 ${code} 的有效客户`);
  if (target.id === input.keepId) throw new ActionError("不能与自身合并");
  return mergeClients({ keepId: input.keepId, mergeId: target.id, basis: input.basis });
}

export async function mergeClients(input: z.infer<typeof mergeSchema>) {
  const session = await requireMergeAccess();
  const {user} = session;
  const visible = clientVisibilityFilter(user.id,user.role,user.rolePermissions,isManager(user));
  const data = mergeSchema.parse(input);

  const writable = user.role === "CUSTOM"
    ? clientVisibilityFilter(user.id, user.role, [{ permissionKey: "clients.read", scope: scopeFor(user, "clients.write")! }])
    : visible;
  const select = { ...candidateSelect, idType: true, idNumberBlind: true, formerNames: true } as const;
  const result = await prisma.$transaction(async tx => {
    await checkRoleMutation(tx, user, "clients.write");
    const [keep, merge] = await Promise.all([
      tx.client.findFirst({ where: { id: data.keepId, AND:[visible, writable] }, select }),
      tx.client.findFirst({ where: { id: data.mergeId, AND:[visible, writable] }, select })
    ]);
    if (!keep || keep.deletedAt) throw new ActionError("保留的客户不存在或已删除");
    if (!merge || merge.deletedAt) throw new ActionError("被合并的客户不存在或已删除");

    if ((keep.type === "INDIVIDUAL") !== (merge.type === "INDIVIDUAL"))
      throw new ActionError("自然人与机构不能合并，请核对客户类型");
    if (merge.idNumberBlind && !keep.idNumberBlind)
      throw new ActionError("请从已登记证件的客户档案发起合并，保留证件信息");
    if (keep.idNumberBlind && merge.idNumberBlind && keep.idType === merge.idType && keep.idNumberBlind !== merge.idNumberBlind)
      throw new ActionError("两份档案的同类证件号码不同，请先核对并更正资料");

    // 1. 联系人迁移
    await tx.contact.updateMany({ where: { clientId: merge.id }, data: { clientId: keep.id } });

    // 2. 收案归属迁移
    await tx.intake.updateMany({ where: { clientId: merge.id }, data: { clientId: keep.id } });

    // 3. 同案已有关联时合并重复关联，保留主客户标记，避免在案卷中继续展示停用档案。
    const links = await tx.matterClient.findMany({ where: { clientId: merge.id }, select: { matterId: true, isPrimary: true } });
    for (const link of links) {
      const exists = await tx.matterClient.findUnique({
        where: { matterId_clientId: { matterId: link.matterId, clientId: keep.id } }
      });
      if (!exists) {
        await tx.matterClient.update({
          where: { matterId_clientId: { matterId: link.matterId, clientId: merge.id } },
          data: { clientId: keep.id }
        });
      } else {
        if (link.isPrimary && !exists.isPrimary) {
          await tx.matterClient.update({
            where: { matterId_clientId: { matterId: link.matterId, clientId: keep.id } },
            data: { isPrimary: true }
          });
        }
        await tx.matterClient.delete({
          where: { matterId_clientId: { matterId: link.matterId, clientId: merge.id } }
        });
      }
    }

    // 4. 主办客户指向迁移
    await tx.matter.updateMany({ where: { primaryClientId: merge.id }, data: { primaryClientId: keep.id } });

    // 4b. 机构合并时把被合并档案的名称与曾用名沉淀入保留档案曾用名，防止软删后历史曾用名冲突漏检
    if (keep.type !== "INDIVIDUAL") {
      const nextFormer = [
        ...new Set(
          [...(keep.formerNames ?? []), merge.name.trim(), ...(merge.formerNames ?? [])]
            .map((s) => s.trim())
            .filter((s) => s.length > 0 && s !== keep.name.trim())
        )
      ];
      if (nextFormer.length !== (keep.formerNames ?? []).length) {
        await tx.client.update({
          where: { id: keep.id },
          data: { formerNames: nextFormer }
        });
      }
    }

    // 5. 被合并档案软删 + 名称标注（保留可读的合并痕迹；身份仍被占用）
    await tx.client.update({
      where: { id: merge.id },
      data: {
        deletedAt: new Date(),
        name: `${merge.name}（已并入 ${keep.name}）`
      }
    });

    // 6. 关键动作审计：同事务记录映射与依据（P0-7）
    await auditTx(tx, {
      userId: session.user.id,
      action: "CLIENT_MERGE",
      targetType: "Client",
      targetId: keep.id,
      detail: {
        keptId: keep.id,
        mergedId: merge.id,
        mergedInternalCode: merge.internalCode,
        basis: data.basis
      }
    });

    return { keptId: keep.id, mergedId: merge.id };
  }, { isolationLevel: "Serializable" });

  const { revalidatePath } = await import("next/cache");
  revalidatePath("/clients");
  return { ok: true, ...result };
}
