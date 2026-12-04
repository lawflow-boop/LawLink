// @vitest-environment node
import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { ActionError } from "@/lib/action-error";
import type { RoleGrant } from "@/lib/roles/catalog";
import {
  enterpriseArchiveRevealLockQuery,
  enterpriseEmailInitialLookupQuery,
  enterpriseEmailRevealValueLockQuery,
  enterprisePhoneInitialLookupQuery,
  enterprisePhoneRevealValueLockQuery,
  getEnterpriseSession,
  isEnterpriseAccessDenied,
  requireEnterpriseImportAdmin,
  requireEnterpriseSession,
  revealEnterpriseEmail,
  revealEnterprisePhone,
  type EnterpriseEmailRevealAuditParams,
  type EnterpriseEmailRevealDeps,
  type EnterpriseOwnRevealDecision,
  type EnterprisePhoneRevealAuditParams,
  type EnterprisePhoneRevealDatabase,
  type EnterprisePhoneRevealDeps,
} from "@/server/enterprise/access";

const PII_PHONE = "13800000000";
const PII_EMAIL = "contact@example.test";
const CIPHERTEXT = "v1.encrypted-phone-ciphertext";
const EMAIL_CIPHERTEXT = "v1.encrypted-email-ciphertext";
const PHONE_ID = "phone-1";
const ENTERPRISE_ID = "enterprise-1";
const SALES_LEAD_ID = "lead-1";
const DENIED_MESSAGE = "当前角色无权查看该企业联系方式";

type EnterprisePhoneRow = {
  enterpriseId: string;
  encryptedValue: string;
  deletedAt: Date | null;
};

type OwnInput = Parameters<
  NonNullable<EnterprisePhoneRevealDeps["canRevealOwn"]>
>[0];
type EmailOwnInput = Parameters<
  NonNullable<EnterpriseEmailRevealDeps["canRevealOwn"]>
>[0];

function session(
  role: string,
  options: {
    id?: string;
    managerAuthorized?: boolean;
    rolePermissions?: RoleGrant[];
  } = {},
) {
  return {
    user: {
      id: options.id ?? "user-1",
      role,
      managerAuthorized: options.managerAuthorized,
      rolePermissions: options.rolePermissions,
    },
  };
}

function phoneRow(options: { deletedAt?: Date | null } = {}): EnterprisePhoneRow {
  return {
    enterpriseId: ENTERPRISE_ID,
    encryptedValue: CIPHERTEXT,
    deletedAt: options.deletedAt ?? null,
  };
}

function createRevealDeps(input: {
  session?: ReturnType<typeof session>;
  missing?: "phone-initial" | "enterprise" | "phone-lock";
  deletedAt?: Date | null;
  canRevealOwn?: EnterprisePhoneRevealDeps["canRevealOwn"];
  auditFailure?: boolean;
} = {}) {
  const events: string[] = [];
  const ownInputs: OwnInput[] = [];
  let queryIndex = 0;
  const tx = {
    $queryRaw: vi.fn(async () => {
      const index = queryIndex++;
      if (index === 0) {
        events.push("query:phone-id");
        return input.missing === "phone-initial"
          ? []
          : [{ enterpriseId: ENTERPRISE_ID }];
      }
      if (index === 1) {
        events.push("query:enterprise-lock");
        return input.missing === "enterprise"
          ? []
          : [
              {
                id: ENTERPRISE_ID,
                deletedAt: input.deletedAt ?? null,
              },
            ];
      }
      if (index === 2) {
        events.push("query:phone-lock");
        return input.missing === "phone-lock"
          ? []
          : [phoneRow({ deletedAt: input.deletedAt })];
      }
      throw new Error("意外查询次数");
    }),
  } as unknown as Prisma.TransactionClient;
  const transaction = vi.fn(
    async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) => {
      events.push("tx:start");
      try {
        const result = await callback(tx);
        events.push("tx:commit");
        return result;
      } catch (error) {
        events.push("tx:rollback");
        throw error;
      }
    },
  );
  const db = {
    $transaction: transaction,
  } as unknown as EnterprisePhoneRevealDatabase;
  const reader = vi.fn(
    async () => input.session ?? session("PRINCIPAL_LAWYER"),
  );
  const decrypt = vi.fn(() => {
    events.push("decrypt");
    return PII_PHONE;
  });
  const auditTx = vi.fn(
    async (
      tx: Prisma.TransactionClient,
      params: EnterprisePhoneRevealAuditParams,
    ) => {
      void tx;
      void params;
      events.push("audit");
      if (input.auditFailure) throw new Error("审计写入失败");
    },
  );
  const canRevealOwn = input.canRevealOwn
    ? vi.fn(async (ownInput: OwnInput) => {
        events.push("own");
        ownInputs.push(ownInput);
        return input.canRevealOwn!(ownInput);
      })
    : undefined;
  const deps: EnterprisePhoneRevealDeps = {
    requireEnterpriseSession: reader,
    db,
    decrypt,
    auditTx,
    canRevealOwn,
  };
  return {
    auditTx,
    canRevealOwn,
    decrypt,
    deps,
    events,
    ownInputs,
    queryRaw: tx.$queryRaw as ReturnType<typeof vi.fn>,
    reader,
    transaction,
    tx,
    get queryCount() {
      return queryIndex;
    },
  };
}

function createEmailRevealDeps(input: {
  session?: ReturnType<typeof session>;
  missing?: "email-initial" | "enterprise" | "email-lock";
  deletedAt?: Date | null;
  canRevealOwn?: EnterpriseEmailRevealDeps["canRevealOwn"];
  auditFailure?: boolean;
} = {}) {
  const events: string[] = [];
  let queryIndex = 0;
  const tx = {
    $queryRaw: vi.fn(async () => {
      const index = queryIndex++;
      if (index === 0) {
        events.push("query:email-id");
        return input.missing === "email-initial"
          ? []
          : [{ enterpriseId: ENTERPRISE_ID }];
      }
      if (index === 1) {
        events.push("query:enterprise-lock");
        return input.missing === "enterprise"
          ? []
          : [{ id: ENTERPRISE_ID, deletedAt: input.deletedAt ?? null }];
      }
      if (index === 2) {
        events.push("query:email-lock");
        return input.missing === "email-lock"
          ? []
          : [
              {
                enterpriseId: ENTERPRISE_ID,
                encryptedValue: EMAIL_CIPHERTEXT,
                deletedAt: input.deletedAt ?? null,
              },
            ];
      }
      throw new Error("意外查询次数");
    }),
  } as unknown as Prisma.TransactionClient;
  const transaction = vi.fn(
    async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) => {
      events.push("tx:start");
      try {
        const result = await callback(tx);
        events.push("tx:commit");
        return result;
      } catch (error) {
        events.push("tx:rollback");
        throw error;
      }
    },
  );
  const decrypt = vi.fn(() => {
    events.push("decrypt");
    return PII_EMAIL;
  });
  const auditTx = vi.fn(
    async (
      auditTxClient: Prisma.TransactionClient,
      params: EnterpriseEmailRevealAuditParams,
    ) => {
      void auditTxClient;
      void params;
      events.push("audit");
      if (input.auditFailure) throw new Error("审计写入失败");
    },
  );
  const canRevealOwn = input.canRevealOwn
    ? vi.fn(async (ownInput: EmailOwnInput) => {
        events.push("own");
        return input.canRevealOwn!(ownInput);
      })
    : undefined;
  const deps: EnterpriseEmailRevealDeps = {
    requireEnterpriseSession: vi.fn(
      async () => input.session ?? session("PRINCIPAL_LAWYER"),
    ),
    db: { $transaction: transaction } as unknown as EnterpriseEmailRevealDeps["db"],
    decrypt,
    auditTx,
    canRevealOwn,
  };
  return {
    auditTx,
    canRevealOwn,
    decrypt,
    deps,
    events,
    queryRaw: tx.$queryRaw as ReturnType<typeof vi.fn>,
    queryCount: () => queryIndex,
    transaction,
    tx,
  };
}

function renderSql(query: Prisma.Sql) {
  const sql = query as unknown as {
    strings: readonly string[];
    values: readonly unknown[];
  };
  return {
    text: sql.strings.join("?").replace(/\s+/g, " ").trim(),
    values: sql.values,
  };
}

describe("企业档案服务端授权", () => {
  it("企业导入统一守卫只接受系统超级管理员", async () => {
    const adminSource = vi.fn(async () => ({
      user: {
        id: "admin-1",
        role: "CUSTOM",
        systemRole: "SUPER_ADMIN",
      },
    }));

    await expect(
      requireEnterpriseImportAdmin({
        requireSystemAdmin: adminSource,
      }),
    ).resolves.toMatchObject({
      user: { id: "admin-1", systemRole: "SUPER_ADMIN" },
    });
    expect(adminSource).toHaveBeenCalledOnce();
  });

  it("企业导入统一守卫对非超级管理员 fail-closed", async () => {
    const stalePermissionSource = vi.fn(async () => ({
      user: {
        id: "user-1",
        role: "CUSTOM",
        rolePermissions: [
          {
            permissionKey: "enterprise.import",
            scope: "ALL",
          } as RoleGrant,
        ],
        systemRole: null,
      },
    }));

    await expect(
      requireEnterpriseImportAdmin({
        requireSystemAdmin: stalePermissionSource,
      }),
    ).rejects.toThrow("仅系统超级管理员可导入企业档案");
  });

  it("API-safe helper 未登录返回 null，不触发 redirect", async () => {
    const lookup = vi.fn(async () => null);

    await expect(
      getEnterpriseSession("enterprise.read", {
        getSession: lookup,
      }),
    ).resolves.toBeNull();
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("API-safe helper 对无企业权限的已登录角色抛 ActionError", async () => {
    const lookup = vi.fn(async () => session("LAWYER"));

    await expect(
      getEnterpriseSession("enterprise.read", {
        getSession: lookup,
      }),
    ).rejects.toThrow("无权访问企业档案");
  });

  it("页面权限状态只识别企业访问拒绝错误", () => {
    expect(
      isEnterpriseAccessDenied(
        new ActionError("当前角色无权访问企业档案功能"),
      ),
    ).toBe(true);
    expect(isEnterpriseAccessDenied(new ActionError("企业档案不存在"))).toBe(
      false,
    );
    expect(isEnterpriseAccessDenied(new Error("当前角色无权访问企业档案功能")))
      .toBe(false);
  });

  it("API-safe helper 对客户顾问读取权限返回会话", async () => {
    const lookup = vi.fn(async () => session("CLIENT_ADVISOR"));

    await expect(
      getEnterpriseSession("enterprise.read", {
        getSession: lookup,
      }),
    ).resolves.toMatchObject({
      user: { id: "user-1", role: "CLIENT_ADVISOR" },
    });
  });

  it("会话 helper 先用 personal 建立登录态，再按企业矩阵判权", async () => {
    const reader = vi.fn(async () => session("PRINCIPAL_LAWYER"));

    await expect(
      requireEnterpriseSession("enterprise.write", {
        requireSession: reader,
      }),
    ).resolves.toMatchObject({
      user: { id: "user-1", role: "PRINCIPAL_LAWYER" },
    });
    expect(reader).toHaveBeenCalledWith("personal");
  });

  it("业务管理权不会让普通内置角色通过企业写权限", async () => {
    const reader = vi.fn(async () =>
      session("LAWYER", {
        managerAuthorized: true,
        rolePermissions: [
          { permissionKey: "enterprise.write", scope: "ALL" },
        ],
      }),
    );

    await expect(
      requireEnterpriseSession("enterprise.write", {
        requireSession: reader,
      }),
    ).rejects.toThrow("无权");
  });

  it("CUSTOM 未配置企业权限时 fail-closed", async () => {
    const reader = vi.fn(async () =>
      session("CUSTOM", {
        rolePermissions: [
          { permissionKey: "enterprise.read", scope: "ALL" },
        ],
      }),
    );

    await expect(
      requireEnterpriseSession("enterprise.export", {
        requireSession: reader,
      }),
    ).rejects.toThrow("无权");
  });

  it("客户顾问可按配置读取企业档案", async () => {
    const reader = vi.fn(async () => session("CLIENT_ADVISOR"));

    await expect(
      requireEnterpriseSession("enterprise.read", {
        requireSession: reader,
      }),
    ).resolves.toMatchObject({
      user: { role: "CLIENT_ADVISOR" },
    });
  });
});

describe("企业电话揭明文事务契约", () => {
  it("phoneId 在校验前 NFKC trim，空值和超长值不进入事务", async () => {
    const normalized = createRevealDeps();
    await expect(
      revealEnterprisePhone("　phone-1　", normalized.deps),
    ).resolves.toBe(PII_PHONE);
    expect(renderSql(normalized.queryRaw.mock.calls[0]?.[0] as Prisma.Sql).values)
      .toEqual([PHONE_ID]);

    for (const invalid of ["", "   ", "　", "x".repeat(101)]) {
      const setup = createRevealDeps();
      const failure = await revealEnterprisePhone(invalid, setup.deps).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ActionError);
      expect((failure as Error).message).toBe("企业联系方式编号无效");
      expect(setup.transaction).not.toHaveBeenCalled();
    }
  });

  it("初查只按参数化 phoneId 读取 enterpriseId", () => {
    const initial = renderSql(enterprisePhoneInitialLookupQuery(PHONE_ID));

    expect(initial.values).toEqual([PHONE_ID]);
    expect(initial.text).not.toContain(PHONE_ID);
    expect(initial.text).toContain(
      'SELECT "enterpriseId" FROM "EnterprisePhone"',
    );
    expect(initial.text).not.toContain("FOR SHARE");
    expect(initial.text).not.toContain('"encryptedValue"');
    expect(initial.text).not.toContain('"deletedAt"');
  });

  it("企业行先按参数化 enterpriseId FOR SHARE，仅取 id/deletedAt", () => {
    const lock = renderSql(enterpriseArchiveRevealLockQuery(ENTERPRISE_ID));

    expect(lock.values).toEqual([ENTERPRISE_ID]);
    expect(lock.text).not.toContain(ENTERPRISE_ID);
    expect(lock.text).toContain(
      'SELECT "id", "deletedAt" FROM "EnterpriseArchive"',
    );
    expect(lock.text).toContain("FOR SHARE");
    expect(lock.text).not.toContain('"name"');
  });

  it("电话行随后按 phoneId/enterpriseId FOR SHARE，只取三列并重读归属", () => {
    const lock = renderSql(
      enterprisePhoneRevealValueLockQuery(PHONE_ID, ENTERPRISE_ID),
    );

    expect(lock.values).toEqual([PHONE_ID, ENTERPRISE_ID]);
    expect(lock.text).not.toContain(PHONE_ID);
    expect(lock.text).not.toContain(ENTERPRISE_ID);
    expect(lock.text).toContain(
      'SELECT p."enterpriseId", p."encryptedValue", e."deletedAt"',
    );
    expect(lock.text).toContain(
      'WHERE p."id" = ? AND p."enterpriseId" = ?',
    );
    expect(lock.text).toContain("FOR SHARE OF p");
    expect(lock.text).not.toContain("FOR SHARE OF p, e");
    expect(lock.text).not.toContain('"name"');
  });

  it("OWN 未提供本人授权谓词时 fail-closed，且不查询电话", async () => {
    const setup = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
    });

    await expect(revealEnterprisePhone(PHONE_ID, setup.deps)).rejects.toThrow(
      DENIED_MESSAGE,
    );
    expect(setup.transaction).toHaveBeenCalledOnce();
    expect(setup.queryRaw).not.toHaveBeenCalled();
    expect(setup.decrypt).not.toHaveBeenCalled();
    expect(setup.auditTx).not.toHaveBeenCalled();
  });

  it("OWN 成功时授权、解密和 auditTx 全部在同一事务内完成", async () => {
    const decision: EnterpriseOwnRevealDecision = {
      allowed: true,
      salesLeadId: SALES_LEAD_ID,
    };
    const canRevealOwn = vi.fn(async () => decision);
    const setup = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn,
    });

    await expect(revealEnterprisePhone(PHONE_ID, setup.deps)).resolves.toBe(
      PII_PHONE,
    );

    expect(setup.events).toEqual([
      "tx:start",
      "query:phone-id",
      "query:enterprise-lock",
      "query:phone-lock",
      "own",
      "decrypt",
      "audit",
      "tx:commit",
    ]);
    expect(setup.queryRaw).toHaveBeenCalledTimes(3);
    expect(setup.queryCount).toBe(3);
    expect(canRevealOwn).toHaveBeenCalledOnce();
    expect(setup.ownInputs[0]).toMatchObject({
      userId: "user-1",
      enterpriseId: ENTERPRISE_ID,
      tx: setup.tx,
      deps: setup.deps,
    });
    expect(setup.decrypt).toHaveBeenCalledWith("PHONE", CIPHERTEXT);
    expect(setup.auditTx).toHaveBeenCalledWith(setup.tx, {
      userId: "user-1",
      action: "ENTERPRISE_PHONE_REVEAL",
      targetType: "EnterprisePhone",
      targetId: PHONE_ID,
      detail: {
        enterpriseId: ENTERPRISE_ID,
        salesLeadId: SALES_LEAD_ID,
      },
    });

    const auditPayload = JSON.stringify(
      (setup.auditTx.mock.calls as unknown as Array<[unknown, unknown]>)[0]?.[1],
    );
    expect(auditPayload).not.toContain(PII_PHONE);
    expect(auditPayload).not.toContain(CIPHERTEXT);
  });

  it("OWN 返回 allowed=true 但没有非空 salesLeadId 时拒绝", async () => {
    const setup = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn: vi.fn(async () => ({
        allowed: true as const,
        salesLeadId: "   ",
      })),
    });

    await expect(revealEnterprisePhone(PHONE_ID, setup.deps)).rejects.toThrow(
      DENIED_MESSAGE,
    );
    expect(setup.decrypt).not.toHaveBeenCalled();
    expect(setup.auditTx).not.toHaveBeenCalled();
  });

  it("OWN 的电话不存在、企业软删、谓词拒绝使用完全相同的错误", async () => {
    const collectError = async (setup: ReturnType<typeof createRevealDeps>) => {
      const error = await revealEnterprisePhone(PHONE_ID, setup.deps).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      return (error as Error).message;
    };

    const missing = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      missing: "phone-initial",
      canRevealOwn: vi.fn(async () => ({
        allowed: true as const,
        salesLeadId: SALES_LEAD_ID,
      })),
    });
    const deleted = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      deletedAt: new Date("2026-12-03T00:00:00.000Z"),
      canRevealOwn: vi.fn(async () => ({
        allowed: true as const,
        salesLeadId: SALES_LEAD_ID,
      })),
    });
    const rejected = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn: vi.fn(async () => ({ allowed: false as const })),
    });

    expect(
      await Promise.all([
        collectError(missing),
        collectError(deleted),
        collectError(rejected),
      ]),
    ).toEqual([DENIED_MESSAGE, DENIED_MESSAGE, DENIED_MESSAGE]);
  });

  it("ALL 成功时 detail 只含 enterpriseId，且不调用 OWN 谓词", async () => {
    const canRevealOwn = vi.fn(async () => ({
      allowed: false as const,
    }));
    const setup = createRevealDeps({
      session: session("PRINCIPAL_LAWYER"),
      canRevealOwn,
    });

    await expect(revealEnterprisePhone(PHONE_ID, setup.deps)).resolves.toBe(
      PII_PHONE,
    );

    expect(setup.events).toEqual([
      "tx:start",
      "query:phone-id",
      "query:enterprise-lock",
      "query:phone-lock",
      "decrypt",
      "audit",
      "tx:commit",
    ]);
    expect(canRevealOwn).not.toHaveBeenCalled();
    expect(setup.auditTx).toHaveBeenCalledWith(setup.tx, {
      userId: "user-1",
      action: "ENTERPRISE_PHONE_REVEAL",
      targetType: "EnterprisePhone",
      targetId: PHONE_ID,
      detail: { enterpriseId: ENTERPRISE_ID },
    });
  });

  it("auditTx 失败时事务回滚且不返回明文", async () => {
    const setup = createRevealDeps({ auditFailure: true });

    const failure = await revealEnterprisePhone(PHONE_ID, setup.deps).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业联系方式读取失败");
    expect(setup.events).toEqual([
      "tx:start",
      "query:phone-id",
      "query:enterprise-lock",
      "query:phone-lock",
      "decrypt",
      "audit",
      "tx:rollback",
    ]);
    expect(setup.decrypt).toHaveBeenCalledOnce();
    expect((failure as Error).message).not.toContain(PII_PHONE);
    expect((failure as Error).message).not.toContain(CIPHERTEXT);
    const auditPayload = JSON.stringify(
      (setup.auditTx.mock.calls as unknown as Array<[unknown, unknown]>)[0]?.[1],
    );
    expect(auditPayload).not.toContain(PII_PHONE);
    expect(auditPayload).not.toContain(CIPHERTEXT);
  });

  it("Prisma 原始查询错误统一转换为稳定 ActionError", async () => {
    const setup = createRevealDeps();
    setup.queryRaw.mockRejectedValueOnce(
      new Error("Prisma raw SELECT EnterprisePhone encryptedValue"),
    );

    const failure = await revealEnterprisePhone(PHONE_ID, setup.deps).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业联系方式读取失败");
    expect((failure as Error).message).not.toContain("Prisma");
    expect((failure as Error).message).not.toContain("encryptedValue");
  });

  it("ALL 对电话/企业不存在及企业软删保留具体错误", async () => {
    const missing = createRevealDeps({ missing: "phone-initial" });
    const missingEnterprise = createRevealDeps({
      missing: "enterprise",
    });
    const deleted = createRevealDeps({
      deletedAt: new Date("2026-12-03T00:00:00.000Z"),
    });

    await expect(revealEnterprisePhone(PHONE_ID, missing.deps)).rejects.toThrow(
      "企业联系方式不存在",
    );
    await expect(
      revealEnterprisePhone(PHONE_ID, missingEnterprise.deps),
    ).rejects.toThrow("企业档案不存在");
    await expect(revealEnterprisePhone(PHONE_ID, deleted.deps)).rejects.toThrow(
      "企业档案已删除，不能查看联系方式",
    );
    expect(missing.decrypt).not.toHaveBeenCalled();
    expect(missingEnterprise.decrypt).not.toHaveBeenCalled();
    expect(deleted.decrypt).not.toHaveBeenCalled();
    expect(missing.auditTx).not.toHaveBeenCalled();
    expect(missingEnterprise.auditTx).not.toHaveBeenCalled();
    expect(deleted.auditTx).not.toHaveBeenCalled();
  });
});

describe("企业邮箱揭明文事务契约", () => {
  it("emailId 经 NFKC trim，空值和超长值不进入事务", async () => {
    const normalized = createEmailRevealDeps();
    await expect(
      revealEnterpriseEmail("　email-1　", normalized.deps),
    ).resolves.toBe(PII_EMAIL);
    const initial = renderSql(
      normalized.queryRaw.mock.calls[0]?.[0] as Prisma.Sql,
    );
    expect(initial.values).toEqual(["email-1"]);

    for (const invalid of ["", "   ", "　", "x".repeat(101)]) {
      const setup = createEmailRevealDeps();
      const failure = await revealEnterpriseEmail(invalid, setup.deps).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ActionError);
      expect((failure as Error).message).toBe("企业联系方式编号无效");
      expect(setup.transaction).not.toHaveBeenCalled();
    }
  });

  it("初查只读 enterpriseId，随后企业锁、email 锁参数化且只取三列", () => {
    const initial = renderSql(enterpriseEmailInitialLookupQuery("email-1"));
    const email = renderSql(
      enterpriseEmailRevealValueLockQuery("email-1", ENTERPRISE_ID),
    );

    expect(initial.values).toEqual(["email-1"]);
    expect(initial.text).toContain(
      'SELECT "enterpriseId" FROM "EnterpriseEmail"',
    );
    expect(initial.text).not.toContain("FOR SHARE");
    expect(email.values).toEqual(["email-1", ENTERPRISE_ID]);
    expect(email.text).toContain(
      'SELECT p."enterpriseId", p."encryptedValue", e."deletedAt"',
    );
    expect(email.text).toContain(
      'WHERE p."id" = ? AND p."enterpriseId" = ?',
    );
    expect(email.text).toContain("FOR SHARE OF p");
    expect(email.text).not.toContain("FOR SHARE OF p, e");
  });

  it("OWN 成功时在同一事务内授权、解密并写 email 审计", async () => {
    const canRevealOwn = vi.fn(async () => ({
      allowed: true as const,
      salesLeadId: SALES_LEAD_ID,
    }));
    const setup = createEmailRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn,
    });

    await expect(revealEnterpriseEmail("email-1", setup.deps)).resolves.toBe(
      PII_EMAIL,
    );

    expect(setup.events).toEqual([
      "tx:start",
      "query:email-id",
      "query:enterprise-lock",
      "query:email-lock",
      "own",
      "decrypt",
      "audit",
      "tx:commit",
    ]);
    expect(setup.auditTx).toHaveBeenCalledWith(setup.tx, {
      userId: "user-1",
      action: "ENTERPRISE_EMAIL_REVEAL",
      targetType: "EnterpriseEmail",
      targetId: "email-1",
      detail: {
        enterpriseId: ENTERPRISE_ID,
        salesLeadId: SALES_LEAD_ID,
      },
    });
    expect(setup.decrypt).toHaveBeenCalledWith(
      "EMAIL",
      EMAIL_CIPHERTEXT,
    );
    const auditPayload = JSON.stringify(
      (setup.auditTx.mock.calls as unknown as Array<[unknown, unknown]>)[0]?.[1],
    );
    expect(auditPayload).not.toContain(PII_EMAIL);
    expect(auditPayload).not.toContain(EMAIL_CIPHERTEXT);
  });

  it("OWN 缺失、软删、拒绝统一为同一条错误", async () => {
    const collectError = async (
      setup: ReturnType<typeof createEmailRevealDeps>,
    ) => {
      const error = await revealEnterpriseEmail("email-1", setup.deps).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      return (error as Error).message;
    };

    const missing = createEmailRevealDeps({
      session: session("CLIENT_ADVISOR"),
      missing: "email-initial",
      canRevealOwn: vi.fn(async () => ({
        allowed: true as const,
        salesLeadId: SALES_LEAD_ID,
      })),
    });
    const deleted = createEmailRevealDeps({
      session: session("CLIENT_ADVISOR"),
      deletedAt: new Date("2026-12-03T00:00:00.000Z"),
      canRevealOwn: vi.fn(async () => ({
        allowed: true as const,
        salesLeadId: SALES_LEAD_ID,
      })),
    });
    const rejected = createEmailRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn: vi.fn(async () => ({ allowed: false as const })),
    });

    expect(
      await Promise.all([
        collectError(missing),
        collectError(deleted),
        collectError(rejected),
      ]),
    ).toEqual([
      DENIED_MESSAGE,
      DENIED_MESSAGE,
      DENIED_MESSAGE,
    ]);
  });

  it("ALL 审计仅含 enterpriseId，auditTx 失败不返回明文", async () => {
    const allowed = createEmailRevealDeps();
    await expect(
      revealEnterpriseEmail("email-1", allowed.deps),
    ).resolves.toBe(PII_EMAIL);
    expect(allowed.auditTx).toHaveBeenCalledWith(allowed.tx, {
      userId: "user-1",
      action: "ENTERPRISE_EMAIL_REVEAL",
      targetType: "EnterpriseEmail",
      targetId: "email-1",
      detail: { enterpriseId: ENTERPRISE_ID },
    });

    const failed = createEmailRevealDeps({ auditFailure: true });
    const failure = await revealEnterpriseEmail(
      "email-1",
      failed.deps,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ActionError);
    expect((failure as Error).message).toBe("企业联系方式读取失败");
    expect(failed.events.at(-1)).toBe("tx:rollback");
    expect((failure as Error).message).not.toContain(PII_EMAIL);
    expect((failure as Error).message).not.toContain(EMAIL_CIPHERTEXT);
  });
});
