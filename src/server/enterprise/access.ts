import { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import { requireSession } from "@/lib/auth/session";
import {
  decryptEnterpriseContact,
} from "@/lib/enterprise/contact-crypto";
import { prisma } from "@/lib/prisma";
import {
  enterpriseScopeFor,
  type EnterprisePermissionKey,
  type RoleUser,
} from "@/lib/roles/catalog";
import { auditTx } from "@/server/audit";

export type EnterpriseSession = {
  user: RoleUser & { id: string };
};

export type EnterpriseSessionSource = (
  permission?: Parameters<typeof requireSession>[0],
) => Promise<EnterpriseSession>;

export type EnterpriseAccessDeps = {
  requireSession?: EnterpriseSessionSource;
};

export type EnterprisePhoneRow = {
  enterpriseId: string;
  encryptedValue: string;
  deletedAt: Date | null;
};

export type EnterprisePhoneRevealDatabase = {
  $transaction: <T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
};

export type EnterpriseOwnRevealDecision =
  | { allowed: false }
  | { allowed: true; salesLeadId: string };

export type EnterprisePhoneRevealAuditParams = {
  userId: string;
  action: "ENTERPRISE_PHONE_REVEAL";
  targetType: "EnterprisePhone";
  targetId: string;
  detail:
    | { enterpriseId: string; salesLeadId: string }
    | { enterpriseId: string; salesLeadId?: never };
};

export type EnterprisePhoneRevealDeps = {
  requireEnterpriseSession?: (
    permission: EnterprisePermissionKey,
  ) => Promise<EnterpriseSession>;
  db?: EnterprisePhoneRevealDatabase;
  decrypt?: typeof decryptEnterpriseContact;
  auditTx?: (
    tx: Prisma.TransactionClient,
    params: EnterprisePhoneRevealAuditParams,
  ) => Promise<void>;
  canRevealOwn?: (input: {
    userId: string;
    enterpriseId: string;
    tx: Prisma.TransactionClient;
    deps: EnterprisePhoneRevealDeps;
  }) =>
    | EnterpriseOwnRevealDecision
    | Promise<EnterpriseOwnRevealDecision>;
};

const ENTERPRISE_ACCESS_DENIED = "当前角色无权访问企业档案功能";
const ENTERPRISE_REVEAL_DENIED = "当前角色无权查看该企业联系方式";

/**
 * 企业档案必须使用独立角色矩阵判权。
 * requireSession("personal") 只建立登录态；内建角色也在此按 enterpriseScopeFor fail-closed。
 */
export async function requireEnterpriseSession(
  permission: EnterprisePermissionKey,
  deps: EnterpriseAccessDeps = {},
): Promise<EnterpriseSession> {
  const session = await (deps.requireSession ?? requireSession)("personal");
  if (!session?.user?.id || !enterpriseScopeFor(session.user, permission)) {
    throw new ActionError(ENTERPRISE_ACCESS_DENIED);
  }
  return { user: session.user };
}

/**
 * 锁定单条企业电话及其企业档案。
 *
 * 只读取揭明文所需的三列。FOR SHARE OF p, e 阻止并发软删除在
 * 权限判断、解密和审计之间提交；phoneId 始终通过 Prisma 参数绑定。
 */
export function enterprisePhoneRevealLockQuery(
  phoneId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT p."enterpriseId", p."encryptedValue", e."deletedAt"
    FROM "EnterprisePhone" p
    JOIN "EnterpriseArchive" e ON e."id" = p."enterpriseId"
    WHERE p."id" = ${phoneId}
    FOR SHARE OF p, e
  `;
}

/**
 * 在单一 interactive transaction 中揭开单条企业电话。
 *
 * OWN 当前没有 SalesLead 模型，默认 fail-closed。未来生产谓词必须在
 * 同一事务客户端中验证：销售机会关联的 enterpriseId 正确、ownerId=userId、
 * 机会仍由本人持有且未退回公海，并返回该 salesLeadId。
 *
 * 权限范围、OWN 谓词、单条解密和 auditTx 必须共享同一 tx。审计失败会抛错，
 * 整笔事务回滚；明文只在事务提交成功后由函数返回。
 */
export async function revealEnterprisePhone(
  phoneId: string,
  deps: EnterprisePhoneRevealDeps = {},
): Promise<string> {
  const session = await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.sensitive.reveal");
  const db =
    deps.db ?? (prisma as unknown as EnterprisePhoneRevealDatabase);
  const decrypt = deps.decrypt ?? decryptEnterpriseContact;
  const writeAudit = deps.auditTx ?? auditTx;

  return db.$transaction(async (tx) => {
    const scope = enterpriseScopeFor(
      session.user,
      "enterprise.sensitive.reveal",
    );
    if (scope !== "OWN" && scope !== "ALL") {
      throw new ActionError(ENTERPRISE_REVEAL_DENIED);
    }
    if (scope === "OWN" && !deps.canRevealOwn) {
      throw new ActionError(ENTERPRISE_REVEAL_DENIED);
    }

    const rows = await tx.$queryRaw<EnterprisePhoneRow[]>(
      enterprisePhoneRevealLockQuery(phoneId),
    );
    const phone = rows[0];
    if (!phone) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业联系方式不存在");
    }
    if (phone.deletedAt !== null) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业档案已删除，不能查看联系方式");
    }

    let salesLeadId: string | undefined;
    if (scope === "OWN") {
      const decision = await deps.canRevealOwn!({
        userId: session.user.id,
        enterpriseId: phone.enterpriseId,
        tx,
        deps,
      });
      if (!decision.allowed || !decision.salesLeadId.trim()) {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      salesLeadId = decision.salesLeadId.trim();
    }

    const plaintext = decrypt("PHONE", phone.encryptedValue);
    await writeAudit(tx, {
      userId: session.user.id,
      action: "ENTERPRISE_PHONE_REVEAL",
      targetType: "EnterprisePhone",
      targetId: phoneId,
      detail:
        scope === "OWN"
          ? { enterpriseId: phone.enterpriseId, salesLeadId: salesLeadId! }
          : { enterpriseId: phone.enterpriseId },
    });
    return plaintext;
  });
}
