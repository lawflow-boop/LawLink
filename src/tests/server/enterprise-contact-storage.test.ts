// @vitest-environment node
import type { Prisma } from "@prisma/client";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blindEnterpriseContact,
  enterpriseContactLast4,
} from "@/lib/enterprise/contact-crypto";
import {
  upsertEnterpriseEmails,
  upsertEnterprisePhones,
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
    update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "updated",
      ...data,
    })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  };
}

function createTx(phoneRows: ContactRow[] = [], emailRows: ContactRow[] = []) {
  return {
    enterprisePhone: contactDelegate(phoneRows),
    enterpriseEmail: contactDelegate(emailRows),
  };
}

function asTx(tx: ReturnType<typeof createTx>): Prisma.TransactionClient {
  return tx as unknown as Prisma.TransactionClient;
}

describe("企业电话/邮箱协调写入", () => {
  beforeAll(() => {
    process.env.STORAGE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("source 主电话变化时先删除旧 source 主记录，再写入新主记录", async () => {
    const oldIndex = blindEnterpriseContact("PHONE", "13800000001");
    const tx = createTx([
      {
        id: "old-primary",
        blindIndex: oldIndex,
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

    expect(tx.enterprisePhone.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["old-primary"] } },
    });
    expect(tx.enterprisePhone.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        enterpriseId: "enterprise-1",
        kind: "PRIMARY",
        isSourceManaged: true,
      }),
    });
    expect(
      tx.enterprisePhone.deleteMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.enterprisePhone.create.mock.invocationCallOrder[0]);
    expect(result.primaryResult).toBe("SOURCE_PRIMARY_WRITTEN");
  });

  it("人工主电话优先：导入主值降为 OTHER 并返回明确冲突", async () => {
    const manualIndex = blindEnterpriseContact("PHONE", "13900000000");
    const tx = createTx([
      {
        id: "manual-primary",
        blindIndex: manualIndex,
        kind: "PRIMARY",
        isSourceManaged: false,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000002", "13800000003"],
      { primary: "13800000002", replaceSourceManaged: true },
    );

    expect(tx.enterprisePhone.deleteMany).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.create).toHaveBeenCalledTimes(2);
    expect(tx.enterprisePhone.create).not.toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: "PRIMARY" }),
    });
    expect(result.primaryResult).toBe("MANUAL_PRIMARY_RETAINED");
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        entity: "PHONE",
        reason: "MANUAL_PRIMARY_WINS",
        storedAs: "OTHER",
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("13800000002");
  });

  it("同一 blindIndex 的人工/source 记录合并，不重复创建", async () => {
    const phone = "13800000000";
    const blindIndex = blindEnterpriseContact("PHONE", phone);
    const tx = createTx([
      {
        id: "manual-row",
        blindIndex,
        kind: "OTHER",
        isSourceManaged: false,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      [phone],
      { replaceSourceManaged: true },
    );

    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.update).not.toHaveBeenCalled();
    expect(result.merged).toBe(1);
  });

  it("只替换未出现在本次导入中的 source-managed 记录，人工记录保留", async () => {
    const manualIndex = blindEnterpriseContact("PHONE", "13900000000");
    const staleSourceIndex = blindEnterpriseContact("PHONE", "13700000000");
    const tx = createTx([
      {
        id: "manual-row",
        blindIndex: manualIndex,
        kind: "OTHER",
        isSourceManaged: false,
      },
      {
        id: "stale-source",
        blindIndex: staleSourceIndex,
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
      where: { id: { in: ["stale-source"] } },
    });
    expect(tx.enterprisePhone.deleteMany).not.toHaveBeenCalledWith({
      where: expect.objectContaining({
        isSourceManaged: true,
      }),
    });
  });

  it("电话先去重，邮箱使用哈希 last4 且不落地明文域名", async () => {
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
        last4: enterpriseContactLast4("EMAIL", "admin@example.com"),
        domain: null,
      }),
    });
    const createData = emailTx.enterpriseEmail.create.mock.calls[0][0].data;
    expect(JSON.stringify(createData)).not.toContain("admin@example.com");
  });

  it("source 主记录变化但保留 source-managed 旧记录时，先降级旧主再写新主", async () => {
    const oldIndex = blindEnterpriseContact("PHONE", "13800000001");
    const tx = createTx([
      {
        id: "old-primary",
        blindIndex: oldIndex,
        kind: "PRIMARY",
        isSourceManaged: true,
      },
    ]);

    await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000002"],
      {
        primary: "13800000002",
        replaceSourceManaged: false,
      },
    );

    expect(tx.enterprisePhone.updateMany).toHaveBeenCalledWith({
      where: {
        enterpriseId: "enterprise-1",
        kind: "PRIMARY",
        isSourceManaged: true,
      },
      data: { kind: "OTHER" },
    });
    expect(
      tx.enterprisePhone.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.enterprisePhone.create.mock.invocationCallOrder[0]);
  });

  it("声明的主值不在待写入列表时拒绝，且不降级旧主记录", async () => {
    const tx = createTx([
      {
        id: "old-primary",
        blindIndex: blindEnterpriseContact("PHONE", "13800000001"),
        kind: "PRIMARY",
        isSourceManaged: true,
      },
    ]);

    await expect(
      upsertEnterprisePhones(
        asTx(tx),
        "enterprise-1",
        ["13800000003"],
        { primary: "13800000002" },
      ),
    ).rejects.toThrow("不在待写入列表");

    expect(tx.enterprisePhone.updateMany).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.deleteMany).not.toHaveBeenCalled();
    expect(tx.enterprisePhone.create).not.toHaveBeenCalled();
  });

  it("冲突策略为 SKIP 时，对应旧 source 记录仍会被替换清理", async () => {
    const incomingIndex = blindEnterpriseContact("PHONE", "13800000002");
    const manualIndex = blindEnterpriseContact("PHONE", "13900000000");
    const tx = createTx([
      {
        id: "manual-primary",
        blindIndex: manualIndex,
        kind: "PRIMARY",
        isSourceManaged: false,
      },
      {
        id: "old-source",
        blindIndex: incomingIndex,
        kind: "OTHER",
        isSourceManaged: true,
      },
    ]);

    const result = await upsertEnterprisePhones(
      asTx(tx),
      "enterprise-1",
      ["13800000002"],
      {
        primary: "13800000002",
        primaryConflictStrategy: "SKIP",
        replaceSourceManaged: true,
      },
    );

    expect(tx.enterprisePhone.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["old-source"] } },
    });
    expect(result.skipped).toBe(1);
    expect(result.conflicts[0]?.storedAs).toBe("SKIPPED");
  });
});
