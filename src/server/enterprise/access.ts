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
import { auditStrict } from "@/server/audit";

export type EnterpriseSession = {
  user: RoleUser & { id: string };
};

export type EnterpriseSessionSource = (
  permission?: Parameters<typeof requireSession>[0],
) => Promise<EnterpriseSession>;

export type EnterpriseAccessDeps = {
  requireSession?: EnterpriseSessionSource;
};

export type EnterprisePhoneRecord = {
  enterpriseId: string;
  encryptedValue: string;
  enterprise: {
    deletedAt: Date | null;
  };
};

export type EnterprisePhoneRevealDatabase = {
  enterprisePhone: {
    findUnique: (args: {
      where: { id: string };
      select: {
        enterpriseId: true;
        encryptedValue: true;
        enterprise: {
          select: {
            deletedAt: true;
          };
        };
      };
    }) => Promise<EnterprisePhoneRecord | null>;
  };
};

export type EnterprisePhoneRevealDeps = {
  requireEnterpriseSession?: (
    permission: EnterprisePermissionKey,
  ) => Promise<EnterpriseSession>;
  db?: EnterprisePhoneRevealDatabase;
  decrypt?: typeof decryptEnterpriseContact;
  auditStrict?: typeof auditStrict;
  canRevealOwn?: (input: {
    userId: string;
    enterpriseId: string;
    deps: EnterprisePhoneRevealDeps;
  }) => boolean | Promise<boolean>;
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
 * 查询并揭开单条企业电话。
 *
 * OWN 目前没有 SalesLead 归属模型，默认拒绝；后续接入时可注入 canRevealOwn。
 * ALL 不进入 OWN 谓词。明文只在严格审计成功提交后返回。
 */
export async function revealEnterprisePhone(
  phoneId: string,
  deps: EnterprisePhoneRevealDeps = {},
): Promise<string> {
  const session = await (
    deps.requireEnterpriseSession ?? requireEnterpriseSession
  )("enterprise.sensitive.reveal");
  const scope = enterpriseScopeFor(
    session.user,
    "enterprise.sensitive.reveal",
  );

  if (!scope) {
    throw new ActionError(ENTERPRISE_REVEAL_DENIED);
  }
  if (scope === "OWN" && !deps.canRevealOwn) {
    throw new ActionError(ENTERPRISE_REVEAL_DENIED);
  }

  const db =
    deps.db ?? (prisma as unknown as EnterprisePhoneRevealDatabase);
  const phone = await db.enterprisePhone.findUnique({
    where: { id: phoneId },
    select: {
      enterpriseId: true,
      encryptedValue: true,
      enterprise: { select: { deletedAt: true } },
    },
  });
  if (!phone) {
    throw new ActionError("企业联系方式不存在");
  }
  if (phone.enterprise.deletedAt !== null) {
    throw new ActionError("企业档案已删除，不能查看联系方式");
  }

  if (scope === "OWN") {
    const allowed = await deps.canRevealOwn!({
      userId: session.user.id,
      enterpriseId: phone.enterpriseId,
      deps,
    });
    if (!allowed) {
      throw new ActionError(ENTERPRISE_REVEAL_DENIED);
    }
  } else if (scope !== "ALL") {
    throw new ActionError(ENTERPRISE_REVEAL_DENIED);
  }

  const decrypt = deps.decrypt ?? decryptEnterpriseContact;
  const plaintext = decrypt("PHONE", phone.encryptedValue);
  const writeAudit = deps.auditStrict ?? auditStrict;

  await writeAudit({
    userId: session.user.id,
    action: "ENTERPRISE_PHONE_REVEAL",
    targetType: "EnterprisePhone",
    targetId: phoneId,
    detail: { enterpriseId: phone.enterpriseId },
  });
  return plaintext;
}
