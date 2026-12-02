// @vitest-environment node
import type { Prisma } from "@prisma/client";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import {
  blindEnterpriseContact,
  enterpriseContactLast4,
} from "@/lib/enterprise/contact-crypto";
import {
  upsertEnterpriseEmails,
  upsertEnterprisePhones,
  type EnterpriseContactUpsertOptions,
} from "@/server/enterprise/contact-storage";

type ContactRow = {
  id: string;
  blindIndex: string;
  kind: "PRIMARY" | "OTHER";
  isSourceManaged: boolean;
};

function contactDelegate(rows: ContactRow[] = []) {
  return {
    findMany: vi.fn(async () => rows),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "created",
      ...data,
    })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  };
}

function createTx(
  phoneRows: ContactRow[] = [],
  emailRows: ContactRow[] = [],
  archiveExists = true,
) {
  return {
    $queryRaw: vi.fn(async () =>
      archiveExists ? [{ id: "enterprise-1" }] : [],
    ),
    enterprisePhone: contactDelegate(phoneRows),
    enterpriseEmail: contactDelegate(emailRows),
  };
}

function asTx(tx: ReturnType<typeof createTx>): Prisma.TransactionClient {
  return tx as unknown as Prisma.TransactionClient;
}

const phoneIndex = (phone: string) =>
  blindEnterpriseContact("PHONE", phone);
const emailIndex = (email: string) =>
  blindEnterpriseContact("EMAIL", email);

describe("企业电话/邮箱协调写入", () => {
  beforeAll(() => {
    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString(
      "base64",
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("先锁定 EnterpriseArchive 行，再读取联系方式", async () => {
    const tx = createTx();

    await upsertEnterprisePhones(asTx(tx), "enterprise-1", [], {});

    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.enterprisePhone.findMany).toHaveBeenCalledOnce();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.enterprisePhone.findMany.mock.invocationCallOrder[0],
    );
  });

  it("企业档案不存在时拒绝写入", async () => {
    const tx = createTx([], [], false);

    await expect(
      upsertEnterprisePhones(asTx(tx), "enterprise-1", [], {}),
    ).rejects.toThrow("企业档案不存在");

    expect(tx.enterprisePhone.findMany).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
  });

  it("默认不删除本次未出现的 source-managed 记录", async () => {
    const tx = createTx([
      {
        id: "stale-source",
        blindIndex: phoneIndex("13700000000"),
        kind: "OTHER",
        isSourceManaged: true,
      },
    ]);

    await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000000"],
      {},
    );

    expect(tx.enterprisePhone.deleteMany).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.create).toHaveBeenCalledOnce();
  });

  it("仅显式全量导入时按精确行条件删除旧 source 记录", async () => {
    const tx = createTx([
      {
        id: "stale-source",
        blindIndex: phoneIndex("13700000000"),
        kind: "OTHER",
        isSourceManaged: true,
      },
    ]);

    await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000000"],
      { replaceSourceManaged: true },
    );

    expect(tx.enterprisePhone.deleteMany).toHaveBeenCalledWith({
      where: {
        id: "stale-source",
        enterpriseId: "enterprise-1",
        isSourceManaged: true,
      },
    });
    expect(tx.enterprisePhone.create).toHaveBeenCalledOnce();
  });

  it("source 主电话变化时默认先按行降级旧主，再写入新主", async () => {
    const tx = createTx([
      {
        id: "old-primary",
        blindIndex: phoneIndex("13800000001"),
        kind: "PRIMARY",
        isSourceManaged: true,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000002"],
      { primary: "13800000002" },
    );

    expect(tx.enterprisePhone.deleteMany).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.updateMany).toHaveBeenCalledWith({
      where: {
        id: "old-primary",
        enterpriseId: "enterprise-1",
        isSourceManaged: true,
        kind: "PRIMARY",
      },
      data: { kind: "OTHER" },
    });
    expect(tx.enterprisePhone.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        enterpriseId: "enterprise-1",
        kind: "PRIMARY",
        isSourceManaged: true,
      }),
    });
    expect(
      tx.enterprisePhone.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.enterprisePhone.create.mock.invocationCallOrder[0]);
    expect(result.primaryResult).toBe("SOURCE_PRIMARY_WRITTEN");
  });

  it("source 主降级 count 不为 1 时中止，不继续写入", async () => {
    const tx = createTx([
      {
        id: "old-primary",
        blindIndex: phoneIndex("13800000001"),
        kind: "PRIMARY",
        isSourceManaged: true,
      },
    ]);
    tx.enterprisePhone.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      upsertEnterprisePhones(
        asTx(tx),
        "enterprise-1",
        ["13800000002"],
        { primary: "13800000002" },
      ),
    ).rejects.toThrow("已被修改");

    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
  });

  it("source 行更新使用精确 source 条件并核对 count", async () => {
    const phone = "13800000000";
    const tx = createTx([
      {
        id: "source-row",
        blindIndex: phoneIndex(phone),
        kind: "OTHER",
        isSourceManaged: true,
      },
    ]);

    await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      [phone],
      {},
    );

    expect(tx.enterprisePhone.updateMany).toHaveBeenCalledWith({
      where: {
        id: "source-row",
        enterpriseId: "enterprise-1",
        isSourceManaged: true,
      },
      data: expect.objectContaining({
        encryptedValue: expect.any(String),
        blindIndex: phoneIndex(phone),
      }),
    });
  });

  it("source 行在读取后转为人工记录时，条件更新 count 为 0 并拒绝覆盖", async () => {
    const phone = "13800000000";
    const tx = createTx([
      {
        id: "source-row",
        blindIndex: phoneIndex(phone),
        kind: "OTHER",
        isSourceManaged: true,
      },
    ]);
    tx.enterprisePhone.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      upsertEnterprisePhones(asTx(tx), "enterprise-1", [phone], {}),
    ).rejects.toThrow("已被修改");

    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
  });

  it("source 行删除 count 不为 1 时中止，避免误判全量清理成功", async () => {
    const tx = createTx([
      {
        id: "stale-source",
        blindIndex: phoneIndex("13700000000"),
        kind: "OTHER",
        isSourceManaged: true,
      },
    ]);
    tx.enterprisePhone.deleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      upsertEnterprisePhones(
        asTx(tx),
        "enterprise-1",
        ["13800000000"],
        { replaceSourceManaged: true },
      ),
    ).rejects.toThrow("已被修改");

    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
  });

  it("人工主电话优先：导入主值固定降为 OTHER 并返回冲突", async () => {
    const tx = createTx([
      {
        id: "manual-primary",
        blindIndex: phoneIndex("13900000000"),
        kind: "PRIMARY",
        isSourceManaged: false,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000002", "13800000003"],
      { primary: "13800000002" },
    );

    expect(tx.enterprisePhone.create).toHaveBeenCalledTimes(2);
    expect(tx.enterprisePhone.create).not.toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "PRIMARY" }),
    });
    expect(result.primaryResult).toBe("MANUAL_PRIMARY_PRESERVED");
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        entity: "PHONE",
        reason: "MANUAL_PRIMARY_WINS",
        storedAs: "OTHER",
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("13800000002");
  });

  it("同一 blindIndex 的人工/source 记录合并，不重复创建或更新", async () => {
    const phone = "13800000000";
    const tx = createTx([
      {
        id: "manual-row",
        blindIndex: phoneIndex(phone),
        kind: "OTHER",
        isSourceManaged: false,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      [phone],
      {},
    );

    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.updateMany).not.toHaveBeenCalled();
    expect(result.merged).toBe(1);
  });

  it("已存在的同一人工主记录再次 upsert 时返回 PRESERVED", async () => {
    const phone = "13900000000";
    const tx = createTx([
      {
        id: "manual-primary",
        blindIndex: phoneIndex(phone),
        kind: "PRIMARY",
        isSourceManaged: false,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      [phone],
      { primary: phone },
    );

    expect(result.primaryResult).toBe("MANUAL_PRIMARY_PRESERVED");
    expect(result.merged).toBe(1);
    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.updateMany).not.toHaveBeenCalled();
  });

  it("电话先去重，邮箱 last4 取规范化值的 ASCII 末四位", async () => {
    const phoneTx = createTx();
    await upsertEnterprisePhones(
      asTx(phoneTx),
      "enterprise-1",
      ["138-0000-0000", "138 0000 0000"],
      {},
    );
    expect(phoneTx.enterprisePhone.create).toHaveBeenCalledOnce();

    const emailTx = createTx();
    await upsertEnterpriseEmails(
      asTx(emailTx),
      "enterprise-1",
      [" ＡＤＭＩＮ@EXAMPLE.COM ", "admin@example.com"],
      {},
    );
    expect(emailTx.enterpriseEmail.create).toHaveBeenCalledOnce();
    expect(emailTx.enterpriseEmail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        last4: "ecom",
        domain: null,
      }),
    });
    const createData = emailTx.enterpriseEmail.create.mock.calls[0][0].data;
    expect(JSON.stringify(createData)).not.toContain("admin@example.com");
  });

  it("source 主邮箱变化时先降级旧 source 主，再写入新主邮箱", async () => {
    const oldEmail = "old@example.com";
    const newEmail = "admin@example.com";
    const tx = createTx([], [
      {
        id: "old-email-primary",
        blindIndex: emailIndex(oldEmail),
        kind: "PRIMARY",
        isSourceManaged: true,
      },
    ]);

    const result = await upsertEnterpriseEmails(
      asTx(tx),
      "enterprise-1",
      [newEmail],
      { primary: newEmail },
    );

    expect(tx.enterpriseEmail.deleteMany).not.toHaveBeenCalled();
    expect(tx.enterpriseEmail.updateMany).toHaveBeenCalledWith({
      where: {
        id: "old-email-primary",
        enterpriseId: "enterprise-1",
        isSourceManaged: true,
        kind: "PRIMARY",
      },
      data: { kind: "OTHER" },
    });
    expect(tx.enterpriseEmail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "PRIMARY",
        last4: enterpriseContactLast4("EMAIL", newEmail),
      }),
    });
    expect(result.primaryResult).toBe("SOURCE_PRIMARY_WRITTEN");
  });

  it("人工主邮箱优先：导入主邮箱降为 OTHER 并返回冲突", async () => {
    const tx = createTx([], [
      {
        id: "manual-email-primary",
        blindIndex: emailIndex("manual@example.com"),
        kind: "PRIMARY",
        isSourceManaged: false,
      },
    ]);

    const result = await upsertEnterpriseEmails(
      asTx(tx),
      "enterprise-1",
      ["admin@example.com"],
      { primary: "admin@example.com" },
    );

    expect(tx.enterpriseEmail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "OTHER" }),
    });
    expect(result.primaryResult).toBe("MANUAL_PRIMARY_PRESERVED");
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        entity: "EMAIL",
        reason: "MANUAL_PRIMARY_WINS",
      }),
    ]);
  });

  it("公开选项不再暴露 sourceManaged 或 primaryValue 别名", () => {
    type RemovedAliases = Extract<
      "sourceManaged" | "primaryValue",
      keyof EnterpriseContactUpsertOptions
    >;

    expectTypeOf<RemovedAliases>().toEqualTypeOf<never>();
    expect(true).toBe(true);
  });
});
