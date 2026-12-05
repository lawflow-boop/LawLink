import { Prisma } from "@prisma/client";
import { z } from "zod/v3";
import { ActionError } from "@/lib/action-error";
import {
  getSession,
  requireSession,
  requireSystemAdmin,
} from "@/lib/auth/session";
import { isSystemAdmin } from "@/lib/auth/system-role";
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
  user: RoleUser & { id: string; systemRole?: string | null };
};

export type EnterpriseImportAdminDeps = {
  requireSystemAdmin?: () => Promise<EnterpriseSession>;
};

export type EnterpriseSessionSource = (
  permission?: Parameters<typeof requireSession>[0],
) => Promise<EnterpriseSession>;

export type EnterpriseAccessDeps = {
  requireSession?: EnterpriseSessionSource;
  getSession?: () => Promise<EnterpriseSession | null>;
};

export type EnterprisePhoneIdentityRow = {
  enterpriseId: string;
};

export type EnterpriseArchiveLockRow = {
  id: string;
  deletedAt: Date | null;
};

export type EnterprisePhoneLockRow = {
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

export type EnterpriseEmailRevealAuditParams = {
  userId: string;
  action: "ENTERPRISE_EMAIL_REVEAL";
  targetType: "EnterpriseEmail";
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

export type EnterpriseEmailRevealDeps = {
  requireEnterpriseSession?: (
    permission: EnterprisePermissionKey,
  ) => Promise<EnterpriseSession>;
  db?: EnterprisePhoneRevealDatabase;
  decrypt?: typeof decryptEnterpriseContact;
  auditTx?: (
    tx: Prisma.TransactionClient,
    params: EnterpriseEmailRevealAuditParams,
  ) => Promise<void>;
  canRevealOwn?: (input: {
    userId: string;
    enterpriseId: string;
    tx: Prisma.TransactionClient;
    deps: EnterpriseEmailRevealDeps;
  }) =>
    | EnterpriseOwnRevealDecision
    | Promise<EnterpriseOwnRevealDecision>;
};

const ENTERPRISE_ACCESS_DENIED = "当前角色无权访问企业档案功能";
const ENTERPRISE_IMPORT_ADMIN_REQUIRED = "仅系统超级管理员可导入企业档案";
const ENTERPRISE_REVEAL_DENIED = "当前角色无权查看该企业联系方式";
const ENTERPRISE_CONTACT_ID_INVALID = "企业联系方式编号无效";
const ENTERPRISE_CONTACT_READ_FAILED = "企业联系方式读取失败";
const enterpriseContactIdSchema = z
  .string()
  .transform((value) => value.normalize("NFKC").trim())
  .pipe(z.string().min(1).max(100));

export function isEnterpriseAccessDenied(error: unknown): boolean {
  return (
    error instanceof ActionError &&
    error.message === ENTERPRISE_ACCESS_DENIED
  );
}

function parseEnterpriseContactId(id: string): string {
  const parsed = enterpriseContactIdSchema.safeParse(id);
  if (!parsed.success) {
    throw new ActionError(ENTERPRISE_CONTACT_ID_INVALID);
  }
  return parsed.data;
}

async function runEnterpriseContactReveal<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ActionError) throw error;
    throw new ActionError(ENTERPRISE_CONTACT_READ_FAILED);
  }
}

function enterpriseSessionFor(
  session: EnterpriseSession | null,
  permission: EnterprisePermissionKey,
): EnterpriseSession {
  if (!session?.user?.id || !enterpriseScopeFor(session.user, permission)) {
    throw new ActionError(ENTERPRISE_ACCESS_DENIED);
  }
  return { user: session.user };
}

export async function requireEnterpriseImportAdmin(
  deps: EnterpriseImportAdminDeps = {},
): Promise<EnterpriseSession> {
  let session: EnterpriseSession;
  try {
    session = await (deps.requireSystemAdmin ?? requireSystemAdmin)();
  } catch (error) {
    if (error instanceof ActionError) {
      throw new ActionError(ENTERPRISE_IMPORT_ADMIN_REQUIRED);
    }
    throw error;
  }
  if (!isSystemAdmin(session.user)) {
    throw new ActionError(ENTERPRISE_IMPORT_ADMIN_REQUIRED);
  }
  return { user: session.user };
}

/**
 * API-safe 企业会话查询：未登录返回 null，由 Route Handler 映射 401；
 * 已登录但无权限抛 ActionError，由 Route Handler 映射 403。不会 redirect。
 */
export async function getEnterpriseSession(
  permission: EnterprisePermissionKey,
  deps: EnterpriseAccessDeps = {},
): Promise<EnterpriseSession | null> {
  const session = await (deps.getSession ?? getSession)();
  if (!session?.user?.id) return null;
  return enterpriseSessionFor(session, permission);
}

/**
 * 企业档案必须使用独立角色矩阵判权。
 * requireSession("personal") 只建立登录态；内建角色也在此按 enterpriseScopeFor fail-closed。
 */
export async function requireEnterpriseSession(
  permission: EnterprisePermissionKey,
  deps: EnterpriseAccessDeps = {},
): Promise<EnterpriseSession> {
  const session = await (deps.requireSession ?? requireSession)("personal");
  return enterpriseSessionFor(session, permission);
}

/**
 * 初查只读取 phone 的 enterpriseId，不在此阶段加锁。
 *
 * 后续锁顺序固定为 EnterpriseArchive -> EnterprisePhone，与联系方式写入一致。
 * phoneId 始终通过 Prisma 参数绑定。
 */
export function enterprisePhoneInitialLookupQuery(
  phoneId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT "enterpriseId"
    FROM "EnterprisePhone"
    WHERE "id" = ${phoneId}
  `;
}

export function enterpriseArchiveRevealLockQuery(
  enterpriseId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT "id", "deletedAt"
    FROM "EnterpriseArchive"
    WHERE "id" = ${enterpriseId}
    FOR SHARE
  `;
}

/**
 * 企业行已先锁；这里通过对 p 再取 FOR SHARE 重读电话，并核对归属。
 * join 只用于读取已锁定企业的 deletedAt，不再请求企业行锁。
 */
export function enterprisePhoneRevealValueLockQuery(
  phoneId: string,
  enterpriseId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT p."enterpriseId", p."encryptedValue", e."deletedAt"
    FROM "EnterprisePhone" p
    JOIN "EnterpriseArchive" e ON e."id" = p."enterpriseId"
    WHERE p."id" = ${phoneId}
      AND p."enterpriseId" = ${enterpriseId}
    FOR SHARE OF p
  `;
}

export function enterpriseEmailInitialLookupQuery(
  emailId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT "enterpriseId"
    FROM "EnterpriseEmail"
    WHERE "id" = ${emailId}
  `;
}

export function enterpriseEmailRevealValueLockQuery(
  emailId: string,
  enterpriseId: string,
): Prisma.Sql {
  return Prisma.sql`
    SELECT p."enterpriseId", p."encryptedValue", e."deletedAt"
    FROM "EnterpriseEmail" p
    JOIN "EnterpriseArchive" e ON e."id" = p."enterpriseId"
    WHERE p."id" = ${emailId}
      AND p."enterpriseId" = ${enterpriseId}
    FOR SHARE OF p
  `;
}

/**
 * 在单一 interactive transaction 中揭开单条企业电话。
 *
 * OWN 当前没有 SalesLead 模型，默认 fail-closed。未来生产谓词必须在
 * 同一事务客户端中验证：销售机会关联的 enterpriseId 正确、ownerId=userId、
 * 机会仍由本人持有且未退回公海，并返回该 salesLeadId。
 *
 * 固定锁定顺序为 EnterpriseArchive FOR SHARE -> EnterprisePhone FOR SHARE，
 * 与 contact-storage 的 EnterpriseArchive FOR UPDATE -> phone write 一致。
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
  const normalizedPhoneId = parseEnterpriseContactId(phoneId);
  const db =
    deps.db ?? (prisma as unknown as EnterprisePhoneRevealDatabase);
  const decrypt = deps.decrypt ?? decryptEnterpriseContact;
  const writeAudit = deps.auditTx ?? auditTx;

  return runEnterpriseContactReveal(() => db.$transaction(async (tx) => {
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

    const initialRows = await tx.$queryRaw<EnterprisePhoneIdentityRow[]>(
      enterprisePhoneInitialLookupQuery(normalizedPhoneId),
    );
    const initial = initialRows[0];
    if (!initial) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业联系方式不存在");
    }

    const enterpriseRows = await tx.$queryRaw<EnterpriseArchiveLockRow[]>(
      enterpriseArchiveRevealLockQuery(initial.enterpriseId),
    );
    const enterprise = enterpriseRows[0];
    if (!enterprise) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业档案不存在");
    }

    const phoneRows = await tx.$queryRaw<EnterprisePhoneLockRow[]>(
      enterprisePhoneRevealValueLockQuery(
        normalizedPhoneId,
        initial.enterpriseId,
      ),
    );
    const phone = phoneRows[0];
    if (!phone || phone.enterpriseId !== initial.enterpriseId) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业联系方式不存在");
    }
    if (enterprise.deletedAt !== null || phone.deletedAt !== null) {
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
      targetId: normalizedPhoneId,
      detail:
        scope === "OWN"
          ? { enterpriseId: phone.enterpriseId, salesLeadId: salesLeadId! }
          : { enterpriseId: phone.enterpriseId },
    });
    return plaintext;
  }));
}

/**
 * 企业邮箱揭明文使用与电话相同的固定锁序和 OWN/ALL 规则。
 */
export async function revealEnterpriseEmail(
  emailId: string,
  deps: EnterpriseEmailRevealDeps = {},
): Promise<string> {
  const session = await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.sensitive.reveal");
  const normalizedEmailId = parseEnterpriseContactId(emailId);
  const db =
    deps.db ?? (prisma as unknown as EnterprisePhoneRevealDatabase);
  const decrypt = deps.decrypt ?? decryptEnterpriseContact;
  const writeAudit = deps.auditTx ?? auditTx;

  return runEnterpriseContactReveal(() => db.$transaction(async (tx) => {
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

    const initialRows = await tx.$queryRaw<EnterprisePhoneIdentityRow[]>(
      enterpriseEmailInitialLookupQuery(normalizedEmailId),
    );
    const initial = initialRows[0];
    if (!initial) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业邮箱不存在");
    }

    const enterpriseRows = await tx.$queryRaw<EnterpriseArchiveLockRow[]>(
      enterpriseArchiveRevealLockQuery(initial.enterpriseId),
    );
    const enterprise = enterpriseRows[0];
    if (!enterprise) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业档案不存在");
    }

    const emailRows = await tx.$queryRaw<EnterprisePhoneLockRow[]>(
      enterpriseEmailRevealValueLockQuery(
        normalizedEmailId,
        initial.enterpriseId,
      ),
    );
    const email = emailRows[0];
    if (!email || email.enterpriseId !== initial.enterpriseId) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业邮箱不存在");
    }
    if (enterprise.deletedAt !== null || email.deletedAt !== null) {
      if (scope === "OWN") {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      throw new ActionError("企业档案已删除，不能查看联系方式");
    }

    let salesLeadId: string | undefined;
    if (scope === "OWN") {
      const decision = await deps.canRevealOwn!({
        userId: session.user.id,
        enterpriseId: email.enterpriseId,
        tx,
        deps,
      });
      if (!decision.allowed || !decision.salesLeadId.trim()) {
        throw new ActionError(ENTERPRISE_REVEAL_DENIED);
      }
      salesLeadId = decision.salesLeadId.trim();
    }

    const plaintext = decrypt("EMAIL", email.encryptedValue);
    await writeAudit(tx, {
      userId: session.user.id,
      action: "ENTERPRISE_EMAIL_REVEAL",
      targetType: "EnterpriseEmail",
      targetId: normalizedEmailId,
      detail:
        scope === "OWN"
          ? { enterpriseId: email.enterpriseId, salesLeadId: salesLeadId! }
          : { enterpriseId: email.enterpriseId },
    });
    return plaintext;
  }));
}
