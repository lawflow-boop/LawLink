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
  /** `isSourceManaged` 的兼容别名。 */
  sourceManaged?: boolean;
  /** 是否移除本次未出现的旧 source-managed 记录；默认为 true。 */
  replaceSourceManaged?: boolean;
  /** 本次导入声明的主联系方式。 */
  primary?: string | null;
  /** `primary` 的兼容别名。 */
  primaryValue?: string | null;
  /** 来源行号，可被单个 value 覆盖。 */
  sourceRowNumber?: number | null;
  /** 首个值的 sourceIndex；默认从 0 开始。 */
  sourceIndexStart?: number;
  /** 人工主值冲突时，将源主值保存为 OTHER，或直接跳过该源值。 */
  primaryConflictStrategy?: "STORE_OTHER" | "SKIP";
};

export type EnterpriseContactConflict = {
  entity: "PHONE" | "EMAIL";
  reason: "MANUAL_PRIMARY_WINS" | "MANUAL_RECORD_PRESERVED";
  blindIndex: string;
  last4: string;
  storedAs: "OTHER" | "SKIPPED";
};

export type EnterpriseContactPrimaryResult =
  | "NO_PRIMARY"
  | "SOURCE_PRIMARY_WRITTEN"
  | "MANUAL_PRIMARY_WRITTEN"
  | "MANUAL_PRIMARY_RETAINED";

export type EnterpriseContactUpsertResult = {
  processed: number;
  created: number;
  updated: number;
  merged: number;
  skipped: number;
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
  findMany: () => Promise<ExistingContactRow[]>;
  create: (data: ContactWriteData) => Promise<unknown>;
  update: (id: string, data: Partial<ContactWriteData>) => Promise<unknown>;
  demoteSourcePrimary: () => Promise<unknown>;
  deleteByIds: (ids: string[]) => Promise<unknown>;
};

function normalizedOptions(options: EnterpriseContactUpsertOptions) {
  const isSourceManaged =
    options.sourceManaged ?? options.isSourceManaged ?? true;
  const primary = options.primary ?? options.primaryValue ?? null;

  return {
    isSourceManaged,
    replaceSourceManaged: options.replaceSourceManaged ?? true,
    primary,
    sourceRowNumber: options.sourceRowNumber ?? null,
    sourceIndexStart: options.sourceIndexStart ?? 0,
    primaryConflictStrategy: options.primaryConflictStrategy ?? "STORE_OTHER",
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
    const isSourceManaged =
      item.isSourceManaged ?? options.isSourceManaged;
    const kind = item.kind === "PRIMARY" ? "PRIMARY" : "OTHER";

    if (kind === "PRIMARY") primaryKeys.add(sealed.blindIndex);

    const next: PreparedContact = {
      blindIndex: sealed.blindIndex,
      encryptedValue: sealed.encryptedValue,
      last4: sealed.last4,
      kind,
      isSourceManaged,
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
  const existingRows = await operations.findMany();
  const existingByBlindIndex = new Map(
    existingRows.map((row) => [row.blindIndex, row]),
  );
  const existingManualPrimary = existingRows.find(
    (row) => row.kind === "PRIMARY" && !row.isSourceManaged,
  );
  const conflicts: EnterpriseContactConflict[] = [];
  let effectivePrimaryKey = primaryKey;
  let skippedPrimaryKey: string | null = null;
  let primaryResult: EnterpriseContactPrimaryResult = primaryKey
    ? "SOURCE_PRIMARY_WRITTEN"
    : "NO_PRIMARY";

  if (
    primaryKey &&
    existingManualPrimary &&
    existingManualPrimary.blindIndex !== primaryKey
  ) {
    const primaryItem = prepared.find(
      (item) => item.blindIndex === primaryKey,
    );
    if (primaryItem) {
      if (options.primaryConflictStrategy === "SKIP") {
        skippedPrimaryKey = primaryKey;
      }
      conflicts.push({
        entity: operations.entity,
        reason: "MANUAL_PRIMARY_WINS",
        blindIndex: primaryItem.blindIndex,
        last4: primaryItem.last4,
        storedAs:
          options.primaryConflictStrategy === "SKIP" ? "SKIPPED" : "OTHER",
      });
      effectivePrimaryKey = null;
      primaryResult = "MANUAL_PRIMARY_RETAINED";
    }
  } else if (primaryKey && existingManualPrimary) {
    const primaryItem = prepared.find(
      (item) => item.blindIndex === primaryKey,
    );
    if (primaryItem?.isSourceManaged) {
      primaryResult = "MANUAL_PRIMARY_RETAINED";
    }
  }

  if (effectivePrimaryKey) {
    const primaryItem = prepared.find(
      (item) => item.blindIndex === effectivePrimaryKey,
    );
    const existingManual = existingByBlindIndex.get(effectivePrimaryKey);
    if (primaryItem && existingManual && !existingManual.isSourceManaged) {
      conflicts.push({
        entity: operations.entity,
        reason: "MANUAL_RECORD_PRESERVED",
        blindIndex: primaryItem.blindIndex,
        last4: primaryItem.last4,
        storedAs: "OTHER",
      });
      effectivePrimaryKey = null;
      primaryResult = "NO_PRIMARY";
    } else if (primaryItem && !primaryItem.isSourceManaged) {
      primaryResult = "MANUAL_PRIMARY_WRITTEN";
    }
  }

  const incomingBlindIndexes = new Set(
    prepared
      .filter((item) => {
        if (item.blindIndex !== skippedPrimaryKey) return true;
        return !existingByBlindIndex.get(item.blindIndex)?.isSourceManaged;
      })
      .map((item) => item.blindIndex),
  );
  const staleSourceIds = options.replaceSourceManaged
    ? existingRows
        .filter(
          (row) =>
            row.isSourceManaged &&
            !incomingBlindIndexes.has(row.blindIndex),
        )
        .map((row) => row.id)
    : [];

  // 删除或降级旧 source PRIMARY 必须先于写新 PRIMARY，避开 partial unique。
  if (staleSourceIds.length > 0) {
    await operations.deleteByIds(staleSourceIds);
  }
  const shouldDemoteSourcePrimary =
    effectivePrimaryKey &&
    existingRows.some(
      (row) => row.kind === "PRIMARY" && row.isSourceManaged,
    );
  if (shouldDemoteSourcePrimary) {
    await operations.demoteSourcePrimary();
  }

  let created = 0;
  let updated = 0;
  let merged = 0;
  let skipped = 0;

  for (const item of prepared) {
    if (item.blindIndex === skippedPrimaryKey) {
      skipped += 1;
      continue;
    }

    const existing = existingByBlindIndex.get(item.blindIndex);
    if (existing && !existing.isSourceManaged) {
      // 人工记录的值、kind、验证状态和来源属性均保持不动。
      merged += 1;
      continue;
    }

    const kind: EnterpriseContactKind =
      item.blindIndex === effectivePrimaryKey ? "PRIMARY" : "OTHER";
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
      await operations.update(existing.id, data);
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
    skipped,
    deleted: staleSourceIds.length,
    primaryResult,
    conflicts,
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
    update: (id, data) =>
      tx.enterprisePhone.update({
        where: { id },
        data,
      }),
    demoteSourcePrimary: () =>
      tx.enterprisePhone.updateMany({
        where: {
          enterpriseId,
          kind: "PRIMARY",
          isSourceManaged: true,
        },
        data: { kind: "OTHER" },
      }),
    deleteByIds: (ids) =>
      tx.enterprisePhone.deleteMany({
        where: { id: { in: ids } },
      }),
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
    update: (id, data) =>
      tx.enterpriseEmail.update({
        where: { id },
        data,
      }),
    demoteSourcePrimary: () =>
      tx.enterpriseEmail.updateMany({
        where: {
          enterpriseId,
          kind: "PRIMARY",
          isSourceManaged: true,
        },
        data: { kind: "OTHER" },
      }),
    deleteByIds: (ids) =>
      tx.enterpriseEmail.deleteMany({
        where: { id: { in: ids } },
      }),
  });
}
