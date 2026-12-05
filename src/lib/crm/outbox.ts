const DATABASE_NAME = "lawlink-crm-outbox";
const DATABASE_VERSION = 1;
const ACTIVITY_STORE = "activities";
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

export type QueuedCrmActivity = {
  operationId: string;
  salesLeadId: string;
  payload: {
    channel: string;
    direction: string;
    outcome: string;
    summary: string;
    intentLevel?: "A" | "B" | "C" | null;
    occurredAt: string;
    visitAt?: string | null;
    nextAction?: string;
    nextFollowUpAt?: string | null;
    followUpId?: string | null;
  };
  createdAt: Date;
};

export type ExpiredCrmOutboxItem = {
  item: QueuedCrmActivity;
  reason: "EXPIRED";
};

export type CrmOutboxSnapshot = {
  pending: QueuedCrmActivity[];
  expired: ExpiredCrmOutboxItem[];
};

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(ACTIVITY_STORE)) {
        database.createObjectStore(ACTIVITY_STORE, {
          keyPath: "operationId",
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("无法打开 CRM 断网队列"));
    request.onblocked = () =>
      reject(new Error("CRM 断网队列正在被其他页面升级"));
  });

  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("CRM 断网队列操作失败"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("CRM 断网队列事务失败"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("CRM 断网队列事务已取消"));
  });
}

function minimalPayload(
  payload: QueuedCrmActivity["payload"],
): QueuedCrmActivity["payload"] {
  return {
    channel: payload.channel,
    direction: payload.direction,
    outcome: payload.outcome,
    summary: payload.summary,
    ...(payload.intentLevel !== undefined
      ? { intentLevel: payload.intentLevel }
      : {}),
    occurredAt: payload.occurredAt,
    ...(payload.visitAt !== undefined ? { visitAt: payload.visitAt } : {}),
    ...(payload.nextAction !== undefined
      ? { nextAction: payload.nextAction }
      : {}),
    ...(payload.nextFollowUpAt !== undefined
      ? { nextFollowUpAt: payload.nextFollowUpAt }
      : {}),
    ...(payload.followUpId !== undefined
      ? { followUpId: payload.followUpId }
      : {}),
  };
}

export async function queueCrmActivity(item: QueuedCrmActivity): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(ACTIVITY_STORE, "readwrite");
  transaction.objectStore(ACTIVITY_STORE).put({
    operationId: item.operationId,
    salesLeadId: item.salesLeadId,
    payload: minimalPayload(item.payload),
    createdAt: item.createdAt,
  } satisfies QueuedCrmActivity);
  await transactionDone(transaction);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("lawlink:crm-outbox-changed"));
  }
}

export async function inspectCrmOutbox(
  now = new Date(),
): Promise<CrmOutboxSnapshot> {
  const database = await openDatabase();
  const readTransaction = database.transaction(ACTIVITY_STORE, "readonly");
  const rows = await requestResult(
    readTransaction.objectStore(ACTIVITY_STORE).getAll(),
  );
  await transactionDone(readTransaction);

  const pending: QueuedCrmActivity[] = [];
  const expiredRows: QueuedCrmActivity[] = [];
  for (const row of rows as QueuedCrmActivity[]) {
    if (now.getTime() - new Date(row.createdAt).getTime() > MAX_AGE_MS) {
      expiredRows.push(row);
    } else {
      pending.push(row);
    }
  }

  pending.sort(
    (left, right) =>
      new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  );

  if (expiredRows.length > 0) {
    const deleteTransaction = database.transaction(
      ACTIVITY_STORE,
      "readwrite",
    );
    const store = deleteTransaction.objectStore(ACTIVITY_STORE);
    for (const row of expiredRows) {
      store.delete(row.operationId);
    }
    await transactionDone(deleteTransaction);
  }

  return {
    pending,
    expired: expiredRows.map((item) => ({ item, reason: "EXPIRED" as const })),
  };
}

export async function listCrmOutbox(
  now = new Date(),
): Promise<QueuedCrmActivity[]> {
  return (await inspectCrmOutbox(now)).pending;
}

export async function removeCrmOutboxItem(
  operationId: string,
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(ACTIVITY_STORE, "readwrite");
  transaction.objectStore(ACTIVITY_STORE).delete(operationId);
  await transactionDone(transaction);
}

export async function clearCrmOutbox(): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(ACTIVITY_STORE, "readwrite");
  transaction.objectStore(ACTIVITY_STORE).clear();
  await transactionDone(transaction);
}
