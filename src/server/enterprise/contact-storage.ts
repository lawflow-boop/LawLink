import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-error";
import {
  sealEnterpriseContact,
  type SealedEnterpriseContact,
} from "@/lib/enterprise/contact-crypto";

type EnterpriseContactKind = "PRIMARY" | "OTHER";

export type EnterpriseContactUpsertValue =
  | string
  | {
      value: string;
      kind?: EnterpriseContactKind;
      isSourceManaged?: boolean;
      sourceIndex?: number | null;
      sourceRowNumber?: number | null;
      verifiedAt?: Date | null;
    };

export type EnterpriseContactUpsertOptions = {
  /** 本次输入是否为导入源管理；默认为 true。 */
  isSourceManaged?: boolean;
  /**
   * 只允许完整全量导入显式开启。默认 false，仅更新本次提供的行，
   * 不清理本次未出现的 source-managed 记录。
   */
  replaceSourceManaged?: boolean;
  /** 本次导入声明的主联系方式。 */
  primary?: string | null;
  /** 来源行号，可被单个 value 覆盖。 */
  sourceRowNumber?: number | null;
  /** 首个值的 sourceIndex；默认从 0 开始。 */
  sourceIndexStart?: number;
};

export type EnterpriseContactConflict = {
  entity: "PHONE" | "EMAIL";
  reason: "MANUAL_PRIMARY_WINS" | "MANUAL_RECORD_PRESERVED";
  blindIndex: string;
  last4: string;
  storedAs: "OTHER";
};

export type EnterpriseContactPrimaryResult =
  | "NO_PRIMARY"
  | "SOURCE_PRIMARY_WRITTEN"
  | "MANUAL_PRIMARY_WRITTEN"
  | "MANUAL_PRIMARY_PRESERVED"
  | "MANUAL_RECORD_PRESERVED";

export type EnterpriseContactUpsertResult = {
  processed: number;
  created: number;
  updated: number;
  merged: number;
  deleted: number;
  primaryResult: EnterpriseContactPrimaryResult;
  conflicts: EnterpriseContactConflict[];
};

type ExistingContactRow = {
  id: string;
  blindIndex: string;
  kind: EnterpriseContactKind;
  isSourceManaged: boolean;
};

type PreparedContact = {
  blindIndex: string;
  encryptedValue: string;
  last4: string;
  kind: EnterpriseContactKind;
  isSourceManaged: boolean;
  sourceIndex: number | null;
  sourceRowNumber: number | null;
  verifiedAt: Date | null;
};

type ContactWriteData = PreparedContact & {
  enterpriseId: string;
  domain?: string | null;
};

type ContactOperations = {
  entity: "PHONE" | "EMAIL";
  seal: (value: string) => SealedEnterpriseContact;
  lockEnterprise: () => Promise<number>;
  findMany: () => Promise<ExistingContactRow[]>;
  create: (data: ContactWriteData) => Promise<unknown>;
  updateSource: (
    id: string,
    data: Partial<ContactWriteData>,
  ) => Promise<number>;
  demoteSourcePrimary: (id: string) => Promise<number>;
  deleteSource: (id: string) => Promise<number>;
};

const CONTACT_CHANGED_MESSAGE =
  "企业联系方式已被修改，请重试";

function normalizedOptions(options: EnterpriseContactUpsertOptions) {
  return {
    isSourceManaged: options.isSourceManaged ?? true,
    replaceSourceManaged: options.replaceSourceManaged ?? false,
    primary: options.primary ?? null,
    sourceRowNumber: options.sourceRowNumber ?? null,
    sourceIndexStart: options.sourceIndexStart ?? 0,
  };
}

function prepareValues(
  values: readonly EnterpriseContactUpsertValue[],
  options: ReturnType<typeof normalizedOptions>,
  seal: ContactOperations["seal"],
): {
  prepared: PreparedContact[];
  primaryKey: string | null;
} {
  const byBlindIndex = new Map<string, PreparedContact>();
  const primaryKeys = new Set<string>();

  for (const [index, input] of values.entries()) {
    const item = typeof input === "string" ? { value: input } : input;
    const sealed = seal(item.value);
    const kind = item.kind === "PRIMARY" ? "PRIMARY" : "OTHER";

    if (kind === "PRIMARY") primaryKeys.add(sealed.blindIndex);

    const next: PreparedContact = {
      blindIndex: sealed.blindIndex,
      encryptedValue: sealed.encryptedValue,
      last4: sealed.last4,
      kind,
      isSourceManaged:
        item.isSourceManaged ?? options.isSourceManaged,
      sourceIndex: item.sourceIndex ?? options.sourceIndexStart + index,
      sourceRowNumber:
        item.sourceRowNumber ?? options.sourceRowNumber,
      verifiedAt: item.verifiedAt ?? null,
    };
    const previous = byBlindIndex.get(sealed.blindIndex);

    if (!previous) {
      byBlindIndex.set(sealed.blindIndex, next);
      continue;
    }

    byBlindIndex.set(sealed.blindIndex, {
      ...previous,
      encryptedValue: next.encryptedValue,
      last4: next.last4,
      kind:
        previous.kind === "PRIMARY" || next.kind === "PRIMARY"
          ? "PRIMARY"
          : "OTHER",
      isSourceManaged:
        previous.isSourceManaged && next.isSourceManaged,
      sourceIndex: previous.sourceIndex ?? next.sourceIndex,
      sourceRowNumber: previous.sourceRowNumber ?? next.sourceRowNumber,
      verifiedAt: previous.verifiedAt ?? next.verifiedAt,
    });
  }

  if (options.primary) {
    primaryKeys.add(seal(options.primary).blindIndex);
  }
  if (primaryKeys.size > 1) {
    throw new ActionError("同一企业只能声明一个主联系方式");
  }

  const primaryKey = [...primaryKeys][0] ?? null;
  if (
    primaryKey &&
    ![...byBlindIndex.values()].some(
      (item) => item.blindIndex === primaryKey,
    )
  ) {
    throw new ActionError("声明的主联系方式不在待写入列表中");
  }

  return {
    prepared: [...byBlindIndex.values()],
    primaryKey,
  };
}

function primaryPlan(input: {
  entity: "PHONE" | "EMAIL";
  primaryKey: string | null;
  prepared: PreparedContact[];
  existingByBlindIndex: Map<string, ExistingContactRow>;
  existingManualPrimary?: ExistingContactRow;
}): {
  effectivePrimaryKey: string | null;
  primaryResult: EnterpriseContactPrimaryResult;
  conflicts: EnterpriseContactConflict[];
} {
  const {
    entity,
    primaryKey,
    prepared,
    existingByBlindIndex,
    existingManualPrimary,
  } = input;
  const conflicts: EnterpriseContactConflict[] = [];

  if (!primaryKey) {
    return {
      effectivePrimaryKey: null,
      primaryResult: "NO_PRIMARY",
      conflicts,
    };
  }

  const primaryItem = prepared.find(
    (item) => item.blindIndex === primaryKey,
  );
  if (!primaryItem) {
    throw new ActionError("声明的主联系方式不在待写入列表中");
  }

  if (existingManualPrimary) {
    if (existingManualPrimary.blindIndex !== primaryKey) {
      conflicts.push({
        entity,
        reason: "MANUAL_PRIMARY_WINS",
        blindIndex: primaryItem.blindIndex,
        last4: primaryItem.last4,
        storedAs: "OTHER",
      });
    }
    return {
      effectivePrimaryKey: null,
      primaryResult: "MANUAL_PRIMARY_PRESERVED",
      conflicts,
    };
  }

  const existingManual = existingByBlindIndex.get(primaryKey);
  if (existingManual && !existingManual.isSourceManaged) {
    conflicts.push({
      entity,
      reason: "MANUAL_RECORD_PRESERVED",
      blindIndex: primaryItem.blindIndex,
      last4: primaryItem.last4,
      storedAs: "OTHER",
    });
    return {
      effectivePrimaryKey: null,
      primaryResult: "MANUAL_RECORD_PRESERVED",
      conflicts,
    };
  }

  return {
    effectivePrimaryKey: primaryKey,
    primaryResult: primaryItem.isSourceManaged
      ? "SOURCE_PRIMARY_WRITTEN"
      : "MANUAL_PRIMARY_WRITTEN",
    conflicts,
  };
}

async function lockEnterpriseRow(
  tx: Prisma.TransactionClient,
  enterpriseId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "EnterpriseArchive"
    WHERE "id" = ${enterpriseId}
    FOR UPDATE
  `;
  return rows.length;
}

async function writeContacts(
  enterpriseId: string,
  values: readonly EnterpriseContactUpsertValue[],
  optionsInput: EnterpriseContactUpsertOptions = {},
  operations: ContactOperations,
): Promise<EnterpriseContactUpsertResult> {
  const options = normalizedOptions(optionsInput);
  const { prepared, primaryKey } = prepareValues(
    values,
    options,
    operations.seal,
  );

  const lockedRows = await operations.lockEnterprise();
  if (lockedRows !== 1) {
    throw new ActionError("企业档案不存在");
  }

  const existingRows = await operations.findMany();
  const existingByBlindIndex = new Map(
    existingRows.map((row) => [row.blindIndex, row]),
  );
  const plan = primaryPlan({
    entity: operations.entity,
    primaryKey,
    prepared,
    existingByBlindIndex,
    existingManualPrimary: existingRows.find(
      (row) => row.kind === "PRIMARY" && !row.isSourceManaged,
    ),
  });

  const incomingBlindIndexes = new Set(
    prepared.map((item) => item.blindIndex),
  );
  const staleSourceRows = options.replaceSourceManaged
    ? existingRows.filter(
        (row) =>
          row.isSourceManaged &&
          !incomingBlindIndexes.has(row.blindIndex),
      )
    : [];
  const staleSourceIds = new Set(staleSourceRows.map((row) => row.id));
  let deleted = 0;

  for (const row of staleSourceRows) {
    const count = await operations.deleteSource(row.id);
    if (count !== 1) {
      throw new ActionError(CONTACT_CHANGED_MESSAGE);
    }
    deleted += count;
  }

  if (plan.effectivePrimaryKey) {
    for (const row of existingRows) {
      if (
        row.kind !== "PRIMARY" ||
        !row.isSourceManaged ||
        staleSourceIds.has(row.id)
      ) {
        continue;
      }
      const count = await operations.demoteSourcePrimary(row.id);
      if (count !== 1) {
        throw new ActionError(CONTACT_CHANGED_MESSAGE);
      }
    }
  }

  let created = 0;
  let updated = 0;
  let merged = 0;

  for (const item of prepared) {
    const existing = existingByBlindIndex.get(item.blindIndex);
    if (existing && !existing.isSourceManaged) {
      // 人工记录的值、kind、验证状态和来源属性均保持不动。
      merged += 1;
      continue;
    }

    const kind: EnterpriseContactKind =
      item.blindIndex === plan.effectivePrimaryKey
        ? "PRIMARY"
        : "OTHER";
    const data: ContactWriteData = {
      enterpriseId,
      encryptedValue: item.encryptedValue,
      blindIndex: item.blindIndex,
      last4: item.last4,
      kind,
      isSourceManaged: item.isSourceManaged,
      sourceIndex: item.sourceIndex,
      sourceRowNumber: item.sourceRowNumber,
      verifiedAt: item.verifiedAt,
      ...(operations.entity === "EMAIL" ? { domain: null } : {}),
    };

    if (existing) {
      const count = await operations.updateSource(existing.id, data);
      if (count !== 1) {
        throw new ActionError(CONTACT_CHANGED_MESSAGE);
      }
      updated += 1;
    } else {
      await operations.create(data);
      created += 1;
    }
  }

  return {
    processed: prepared.length,
    created,
    updated,
    merged,
    deleted,
    primaryResult: plan.primaryResult,
    conflicts: plan.conflicts,
  };
}

export async function upsertEnterprisePhones(
  tx: Prisma.TransactionClient,
  enterpriseId: string,
  values: readonly EnterpriseContactUpsertValue[],
  options: EnterpriseContactUpsertOptions = {},
): Promise<EnterpriseContactUpsertResult> {
  return writeContacts(enterpriseId, values, options, {
    entity: "PHONE",
    seal: (value) => sealEnterpriseContact("PHONE", value),
    lockEnterprise: () => lockEnterpriseRow(tx, enterpriseId),
    findMany: () =>
      tx.enterprisePhone.findMany({
        where: { enterpriseId },
        select: {
          id: true,
          blindIndex: true,
          kind: true,
          isSourceManaged: true,
        },
      }),
    create: (data) =>
      tx.enterprisePhone.create({
        data,
      }),
    updateSource: async (id, data) => {
      const result = await tx.enterprisePhone.updateMany({
        where: {
          id,
          enterpriseId,
          isSourceManaged: true,
        },
        data,
      });
      return result.count;
    },
    demoteSourcePrimary: async (id) => {
      const result = await tx.enterprisePhone.updateMany({
        where: {
          id,
          enterpriseId,
          isSourceManaged: true,
          kind: "PRIMARY",
        },
        data: { kind: "OTHER" },
      });
      return result.count;
    },
    deleteSource: async (id) => {
      const result = await tx.enterprisePhone.deleteMany({
        where: {
          id,
          enterpriseId,
          isSourceManaged: true,
        },
      });
      return result.count;
    },
  });
}

export async function upsertEnterpriseEmails(
  tx: Prisma.TransactionClient,
  enterpriseId: string,
  values: readonly EnterpriseContactUpsertValue[],
  options: EnterpriseContactUpsertOptions = {},
): Promise<EnterpriseContactUpsertResult> {
  return writeContacts(enterpriseId, values, options, {
    entity: "EMAIL",
    seal: (value) => sealEnterpriseContact("EMAIL", value),
    lockEnterprise: () => lockEnterpriseRow(tx, enterpriseId),
    findMany: () =>
      tx.enterpriseEmail.findMany({
        where: { enterpriseId },
        select: {
          id: true,
          blindIndex: true,
          kind: true,
          isSourceManaged: true,
        },
      }),
    create: (data) =>
      tx.enterpriseEmail.create({
        data,
      }),
    updateSource: async (id, data) => {
      const result = await tx.enterpriseEmail.updateMany({
        where: {
          id,
          enterpriseId,
          isSourceManaged: true,
        },
        data,
      });
      return result.count;
    },
    demoteSourcePrimary: async (id) => {
      const result = await tx.enterpriseEmail.updateMany({
        where: {
          id,
          enterpriseId,
          isSourceManaged: true,
          kind: "PRIMARY",
        },
        data: { kind: "OTHER" },
      });
      return result.count;
    },
    deleteSource: async (id) => {
      const result = await tx.enterpriseEmail.deleteMany({
        where: {
          id,
          enterpriseId,
          isSourceManaged: true,
        },
      });
      return result.count;
    },
  });
}
