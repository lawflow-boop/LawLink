// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  requireEnterpriseSession,
  revealEnterprisePhone,
  type EnterprisePhoneRevealDeps,
  type EnterprisePhoneRecord,
} from "@/server/enterprise/access";
import type { RoleGrant } from "@/lib/roles/catalog";

const PII_PHONE = "13800000000";
const CIPHERTEXT = "v1.encrypted-phone-ciphertext";
const PHONE_ID = "phone-1";
const ENTERPRISE_ID = "enterprise-1";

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

function phoneRow(options: { deletedAt?: Date | null } = {}) {
  return {
    enterpriseId: ENTERPRISE_ID,
    encryptedValue: CIPHERTEXT,
    enterprise: { deletedAt: options.deletedAt ?? null },
  };
}

function createRevealDeps(input: {
  session?: ReturnType<typeof session>;
  row?: ReturnType<typeof phoneRow> | null;
  canRevealOwn?: EnterprisePhoneRevealDeps["canRevealOwn"];
} = {}) {
  const reader = vi.fn(async () => input.session ?? session("PRINCIPAL_LAWYER"));
  const findUnique = vi.fn(
    async (): Promise<EnterprisePhoneRecord | null> =>
      Object.hasOwn(input, "row") ? input.row ?? null : phoneRow(),
  );
  const decrypt = vi.fn(() => PII_PHONE);
  const auditStrict = vi.fn(async () => {});
  const deps: EnterprisePhoneRevealDeps = {
    requireEnterpriseSession: reader,
    db: {
      enterprisePhone: {
        findUnique,
      },
    },
    decrypt,
    auditStrict,
    canRevealOwn: input.canRevealOwn,
  };
  return { auditStrict, decrypt, deps, findUnique, reader };
}

describe("企业档案服务端授权", () => {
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

describe("企业电话揭明文", () => {
  it("OWN 未提供本人授权谓词时默认拒绝，且不查询电话", async () => {
    const { auditStrict, decrypt, deps, findUnique } = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
    });

    await expect(revealEnterprisePhone(PHONE_ID, deps)).rejects.toThrow(
      "无权",
    );
    expect(findUnique).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
    expect(auditStrict).not.toHaveBeenCalled();
  });

  it("OWN 谓词证明归属后只查询、解密并审计一条电话", async () => {
    const canRevealOwn = vi.fn(async () => true);
    const { auditStrict, decrypt, deps, findUnique } = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn,
    });

    await expect(revealEnterprisePhone(PHONE_ID, deps)).resolves.toBe(
      PII_PHONE,
    );

    expect(findUnique).toHaveBeenCalledOnce();
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: PHONE_ID },
      select: {
        enterpriseId: true,
        encryptedValue: true,
        enterprise: { select: { deletedAt: true } },
      },
    });
    expect(canRevealOwn).toHaveBeenCalledWith({
      userId: "user-1",
      enterpriseId: ENTERPRISE_ID,
      deps,
    });
    expect(decrypt).toHaveBeenCalledOnce();
    expect(decrypt).toHaveBeenCalledWith("PHONE", CIPHERTEXT);
    expect(auditStrict).toHaveBeenCalledOnce();
    expect(auditStrict).toHaveBeenCalledWith({
      userId: "user-1",
      action: "ENTERPRISE_PHONE_REVEAL",
      targetType: "EnterprisePhone",
      targetId: PHONE_ID,
      detail: { enterpriseId: ENTERPRISE_ID },
    });

    const auditPayload = JSON.stringify(
      (auditStrict.mock.calls as unknown as Array<[unknown]>)[0]?.[0],
    );
    expect(auditPayload).not.toContain(PII_PHONE);
    expect(auditPayload).not.toContain(CIPHERTEXT);
  });

  it("OWN 谓词拒绝时不解密、不审计", async () => {
    const canRevealOwn = vi.fn(async () => false);
    const { auditStrict, decrypt, deps, findUnique } = createRevealDeps({
      session: session("CLIENT_ADVISOR"),
      canRevealOwn,
    });

    await expect(revealEnterprisePhone(PHONE_ID, deps)).rejects.toThrow(
      "无权",
    );
    expect(findUnique).toHaveBeenCalledOnce();
    expect(decrypt).not.toHaveBeenCalled();
    expect(auditStrict).not.toHaveBeenCalled();
  });

  it("ALL 可直接揭明文，不依赖 OWN 谓词", async () => {
    const canRevealOwn = vi.fn(async () => false);
    const { auditStrict, decrypt, deps } = createRevealDeps({
      session: session("PRINCIPAL_LAWYER"),
      canRevealOwn,
    });

    await expect(revealEnterprisePhone(PHONE_ID, deps)).resolves.toBe(
      PII_PHONE,
    );
    expect(canRevealOwn).not.toHaveBeenCalled();
    expect(decrypt).toHaveBeenCalledOnce();
    expect(auditStrict).toHaveBeenCalledOnce();
  });

  it("审计严格失败时不返回明文", async () => {
    const { auditStrict, decrypt, deps } = createRevealDeps();
    auditStrict.mockRejectedValueOnce(new Error("审计写入失败"));

    const failure = await revealEnterprisePhone(PHONE_ID, deps).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("审计写入失败");
    expect((failure as Error).message).not.toContain(PII_PHONE);
    expect((failure as Error).message).not.toContain(CIPHERTEXT);
    expect(decrypt).toHaveBeenCalledOnce();
  });

  it("企业软删除时不读取明文、不写审计", async () => {
    const { auditStrict, decrypt, deps } = createRevealDeps({
      row: phoneRow({ deletedAt: new Date("2026-12-03T00:00:00.000Z") }),
    });

    const failure = await revealEnterprisePhone(PHONE_ID, deps).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("已删除");
    expect((failure as Error).message).not.toContain(PII_PHONE);
    expect((failure as Error).message).not.toContain(CIPHERTEXT);
    expect(decrypt).not.toHaveBeenCalled();
    expect(auditStrict).not.toHaveBeenCalled();
  });

  it("电话不存在时使用不含 PII 的错误", async () => {
    const { auditStrict, decrypt, deps, findUnique } = createRevealDeps({
      row: null,
    });

    const failure = await revealEnterprisePhone(PHONE_ID, deps).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("不存在");
    expect((failure as Error).message).not.toContain(PII_PHONE);
    expect((failure as Error).message).not.toContain(CIPHERTEXT);
    expect(findUnique).toHaveBeenCalledOnce();
    expect(decrypt).not.toHaveBeenCalled();
    expect(auditStrict).not.toHaveBeenCalled();
  });
});
