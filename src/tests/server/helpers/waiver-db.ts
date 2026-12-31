/**
 * 利益冲突放行复核（2026-12-24）的内存假库：按真实查询形态实现 waiver-core / waiver-authority 读取的
 * 几张表，让门禁与资格测试直接断言业务结果，而不是逐个 stub 查询。
 * 每个方法都是 vi.fn，测试可覆盖实现或断言调用参数。
 */
import { vi } from "vitest";

export type HitRow = {
  id: string;
  checkId: string;
  targetType: string;
  targetId: string;
  matchedName: string;
  matchedField: string;
  matchedValue: string;
  severity: string;
  reason: string;
};

export type WaiverRow = {
  id: string;
  checkId: string;
  kind: "WAIVER" | "NOT_SAME_SUBJECT";
  hitId: string | null;
  approverId: string;
  documentId: string | null;
  verifiedSeparateMatter?: boolean;
  reason: string;
  createdAt: Date;
};

export type UserRow = { id: string; name: string; active: boolean; systemRole: "SUPER_ADMIN" | "NONE" };
export type DocRow = { id: string; name: string; deletedAt: Date | null; intakeId?: string | null; matterId?: string | null };
export type MatterRow = {
  id: string;
  status: string;
  category?: string | null;
  serviceEnd?: Date | null;
  teamAccessRestricted?: boolean;
  internalCode?: string;
  title?: string;
  closedAt?: Date | null;
  archivedAt?: Date | null;
  ownerId?: string | null;
  registeredById?: string | null;
  members?: { userId: string }[];
  primaryClient?: { name: string; idNumber: string | null } | null;
};
export type IntakeRow = { status?: string; id: string; ownerUserId: string | null; createdById: string; coUserIds: string[] };

export type WaiverDbSeed = {
  hits?: HitRow[];
  waivers?: WaiverRow[];
  users?: UserRow[];
  documents?: DocRow[];
  matters?: MatterRow[];
  intakes?: IntakeRow[];
  /** 律所指定的冲突放行复核人名单（不含系统超级管理员） */
  reviewers?: string[];
};

type Query = { where?: any; select?: Record<string, boolean> };

/** 按查询的 select 裁剪返回字段（与 Prisma 一致：未指定 select 时返回全部列）。 */
function pick(row: object, select?: Record<string, boolean>): Record<string, unknown> {
  const full = { ...row } as Record<string, unknown>;
  if (!select) return full;
  return Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, full[k]]));
}

const REVIEWER_KEY = "conflictReviewerUserIds";

export function makeWaiverDb(seed: WaiverDbSeed = {}) {
  const hits = [...(seed.hits ?? [])];
  const waivers = [...(seed.waivers ?? [])];
  const users = [...(seed.users ?? [])];
  const documents = [...(seed.documents ?? [])];
  const matters = [...(seed.matters ?? [])];
  const intakes = [...(seed.intakes ?? [])];
  let reviewers = [...(seed.reviewers ?? [])];
  let seq = 0;

  const db = {
    conflictHit: {
      findMany: vi.fn(async ({ where }: Query = {}) =>
        hits
          .filter((h) =>
            (!where?.checkId || h.checkId === where.checkId)
            && (!where?.id?.in || where.id.in.includes(h.id))
            && (!where?.severity?.in || where.severity.in.includes(h.severity)))
          .map((h) => ({ ...h })))
    },
    matter: {
      findMany: vi.fn(async ({ where }: Query = {}) =>
        matters.filter((m) => !where?.id?.in || where.id.in.includes(m.id)).map((m) => ({ ...m }))),
      findUnique: vi.fn(async ({ where }: Query = {}) => {
        const m = matters.find((x) => x.id === where?.id);
        return m ? { ...m } : null;
      })
    },
    conflictWaiver: {
      findMany: vi.fn(async ({ where }: Query = {}) =>
        waivers.filter((w) => !where?.checkId || w.checkId === where.checkId).map((w) => ({ ...w }))),
      create: vi.fn(async ({ data }: { data: Partial<WaiverRow> }) => {
        // 模拟数据库列默认值：kind=WAIVER、hitId / documentId 缺省为 null
        const row = { id: `cwaiver${++seq}`, createdAt: new Date(), kind: "WAIVER", hitId: null, documentId: null, ...data } as WaiverRow;
        waivers.push(row);
        return { ...row };
      }),
      createMany: vi.fn(async ({ data }: { data: Partial<WaiverRow>[] }) => {
        const rows = data.map((d) => ({ id: `cwaiver${++seq}`, createdAt: new Date(), kind: "WAIVER", hitId: null, documentId: null, ...d }) as WaiverRow);
        waivers.push(...rows);
        return { count: rows.length };
      })
    },
    user: {
      findUnique: vi.fn(async ({ where }: Query = {}) => {
        const u = users.find((x) => x.id === where?.id);
        return u ? { ...u } : null;
      }),
      findMany: vi.fn(async ({ where, select }: Query = {}) =>
        users.filter((u) => !where?.id?.in || where.id.in.includes(u.id)).map((u) => pick(u, select)))
    },
    document: {
      findFirst: vi.fn(async ({ where }: Query = {}) => {
        const d = documents.find((x) => x.id === where?.id);
        if (!d) return null;
        return where?.deletedAt === null && d.deletedAt ? null : { ...d };
      }),
      findMany: vi.fn(async ({ where, select }: Query = {}) =>
        documents
          .filter((d) => (!where?.id?.in || where.id.in.includes(d.id))
            && (!where?.intakeId || d.intakeId === where.intakeId)
            && (!where?.matterId || d.matterId === where.matterId)
            && (where?.deletedAt !== null || !d.deletedAt))
          .map((d) => pick(d, select))),
      findUnique: vi.fn(async ({ where }: Query = {}) => {
        const d = documents.find((x) => x.id === where?.id);
        return d ? { ...d } : null;
      })
    },
    systemSetting: {
      // 配置值在数据库里是 JSON：故意允许传入非数组，验证读取方按空名单处理
      findUnique: vi.fn(async ({ where }: Query = {}): Promise<{ key: string; value: unknown } | null> =>
        (where?.key === REVIEWER_KEY ? { key: REVIEWER_KEY, value: [...reviewers] } : null)),
      upsert: vi.fn(async ({ where, create, update }: { where: { key: string }; create?: { value: string[] }; update?: { value: string[] } }) => {
        if (where.key === REVIEWER_KEY) reviewers = [...((update?.value ?? create?.value) || [])];
        return { key: where.key, value: [...reviewers] };
      })
    },
    intake: {
      findMany: vi.fn(async ({where}: Query={})=>intakes.filter(i=>where.id.in.includes(i.id)&&i.status===where.status)),
      findUnique: vi.fn(async ({ where }: Query = {}) => {
        const i = intakes.find((x) => x.id === where?.id);
        return i ? { ...i } : null;
      })
    },
    auditLog: { create: vi.fn(async () => ({})) }
  };

  return { db, hits, waivers, users, documents, matters, intakes, getReviewers: () => [...reviewers] };
}

/** 常用行构造 */
export const hitRow = (over: Partial<HitRow> = {}): HitRow => ({
  id: "chit000001",
  checkId: "ccheck0001",
  targetType: "Matter",
  targetId: "cmatter001",
  matchedName: "甲公司",
  matchedField: "name",
  matchedValue: "甲公司",
  severity: "HIGH",
  reason: "与案件「M-001」中对方当事人「甲公司」同名",
  ...over
});

export const waiverRow = (over: Partial<WaiverRow> = {}): WaiverRow => ({
  id: "cwaiver001",
  checkId: "ccheck0001",
  kind: "WAIVER",
  hitId: null,
  approverId: "cadmin0001",
  documentId: "cdoc000001",
  reason: "已披露冲突并取得书面知情同意",
  createdAt: new Date("2026-12-24T01:00:00Z"),
  ...over
});

export const userRow = (over: Partial<UserRow> = {}): UserRow => ({
  id: "cadmin0001",
  name: "系统管理员",
  active: true,
  systemRole: "SUPER_ADMIN",
  ...over
});

export const docRow = (over: Partial<DocRow> = {}): DocRow => ({
  id: "cdoc000001",
  name: "当事人知情同意书.pdf",
  deletedAt: null,
  intakeId: "cintake001",
  matterId: null,
  ...over
});

export const matterRow = (over: Partial<MatterRow> = {}): MatterRow => ({
  id: "cmatter001",
  status: "ACTIVE",
  closedAt: null,
  archivedAt: null,
  ownerId: "clawyer001",
  registeredById: "clawyer001",
  members: [],
  primaryClient: null,
  ...over
});

export const intakeRow = (over: Partial<IntakeRow> = {}): IntakeRow => ({
  id: "cintake001",
  ownerUserId: "clawyer001",
  createdById: "clawyer001",
  coUserIds: [],
  ...over
});
