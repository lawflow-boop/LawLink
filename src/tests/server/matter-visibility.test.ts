// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { assertMatterWritable } from "@/lib/archive/guard";
import ExcelJS from "exceljs";
import { matterExportFilter, grantManagerFilter, matterReadVisibilityFilter, matterSummaryFilter, canReadMatterDetail } from "@/lib/permissions";
import { reportAccess } from "@/lib/roles/report-scope";
import { MANAGER_GRANTS } from "@/lib/roles/catalog";
import { globalSearch } from "@/server/search/actions";
import { phoneDigits } from "@/server/matters/search";
import { listMatters, getMatterById } from "@/server/matters/actions";
import { changeReadGrant } from "@/server/matters/read-grants";
import { buildMattersExportWorkbook } from "@/server/matters/export-xlsx";
import { GET } from "@/app/api/calendar/[token]/route";
import { mayBorrowDocument } from "@/lib/archive/borrow-access";
import { queryScheduleItems } from "@/server/schedule/query";

const { db, session } = vi.hoisted(() => ({
  db: {
    user: { findFirst: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
    matter: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    matterReadGrant: { count: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    archiveBorrowRequest: { findMany: vi.fn() },
    client: { findMany: vi.fn() }, intake: { findMany: vi.fn() },
    document: { findMany: vi.fn() }, deadline: { findMany: vi.fn() },
    auditLog: { create: vi.fn() }, $transaction: vi.fn(), $queryRaw: vi.fn()
  },
  session: { user: { id: "u", role: "LAWYER" } }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => session }));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("@/server/schedule/query", () => ({ queryScheduleItems: vi.fn(async () => []) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// 仅解释本组查询实际用到的 Prisma 条件。新增未支持的运算符会令样本不匹配。
function matches(row: any, filter: any): boolean {
  if (filter == null || typeof filter !== "object" || filter instanceof Date) return row === filter;
  return Object.entries(filter).every(([key, value]: [string, any]) => {
    if (key === "AND") return value.every((v: unknown) => matches(row, v));
    if (key === "OR") return value.some((v: unknown) => matches(row, v));
    if (key === "some") return row?.some((v: unknown) => matches(v, value));
    if (key === "contains") return typeof row === "string" && row.includes(value);
    if (key === "mode") return value === "insensitive";
    if (key === "none") return row?.every((v: unknown) => !matches(v, value));
    if (key === "not") return !matches(row, value);
    if (key === "in") return value.includes(row);
    if (key === "gt") return row > value;
    return matches(row?.[key], value);
  });
}

const person = { name: "主办", teamMemberships: [{ active: true, team: { name: "甲组" } }] };
const matter = {
  id: "m", internalCode: "LL-01", title: "样本案", firmCaseNo: " ", status: "IN_PROGRESS", category: "CIVIL_COMMERCIAL",
  teamAccessRestricted: false, deletedAt: null, ownerId: "other", owner: person, members: [], readGrants: [],
  procedures: [{ caseNumber: "二审" }, { caseNumber: "一审" }, { caseNumber: "二审 " }, { caseNumber: " " }],
  cause: null, causeFreeText: "合同纠纷", primaryClient: { name: "客户甲" }, clientLinks: [{ client: { name: "客户甲" } }],
  parties: [{ role: "THIRD_PARTY", name: "PRIVATE_THIRD" }, { role: "OPPOSING_PARTY", name: "乙" }],
  intakeDate: null, intake: { receivedAt: new Date("2026-12-23T16:15Z"), feeAmount: "PRIVATE_FEE" },
  notes: "PRIVATE_NOTES", claimAmount: "PRIVATE_AMOUNT"
};
beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(fn => fn(db));
  db.user.findFirst.mockResolvedValue({ role: "LAWYER" });
  db.user.count.mockResolvedValue(1);
  db.matter.count.mockResolvedValue(1);
  db.matterReadGrant.count.mockResolvedValue(0);
  db.matterReadGrant.create.mockResolvedValue({ id: "g" });
});

it("直接调用列表只输出白名单，收案日按上海跨日，详情拒绝发生在二次查询前", async () => {
  db.matter.findMany.mockResolvedValue([matter]);
  const { items } = await listMatters({ search: "二审" });
  expect(items).toEqual([{ id: "m", internalCode: "LL-01", title: "样本案", firmCaseNo: "LL-01", status: "IN_PROGRESS",
    lawyers: ["主办"], teams: ["甲组"], cause: "合同纠纷", clients: ["客户甲"], opponents: ["乙"],
    caseNumbers: ["二审", "一审"], intakeDate: "2026-12-24", missingFields: ["所案号", "收案日"] }]);
  expect(db.matter.findMany.mock.calls[0][0].select).not.toHaveProperty("claimAmount");
  db.matter.findFirst.mockResolvedValue(null);
  await expect(getMatterById("m")).rejects.toThrow("案件不存在");
  await expect(getMatterById(undefined as unknown as string)).rejects.toThrow("案件不存在");
  expect(db.matter.findFirst).toHaveBeenCalledTimes(1);
});

it("按当前双方团队判断登记人和主办，调岗即失效，普通成员、管理权和登记身份不直通", () => {
  const member = { active: true, userId: "u", user: { active: true, role: "PRINCIPAL_LAWYER" }, canViewAllMatters: true };
  const team = { active: true, members: [member] };
  const registeredBy = { id: "u", teamMemberships: [{ active: true, team }] };
  const sample = { ...matter, registeredBy };
  const principal = matterReadVisibilityFilter("u", "PRINCIPAL_LAWYER");
  expect(matches(sample, principal)).toBe(true);
  expect(matches({ ...matter, owner: registeredBy }, principal)).toBe(true);
  expect(matches(sample, matterReadVisibilityFilter("u", "INDEPENDENT_LAWYER", MANAGER_GRANTS))).toBe(false);
  expect(matches(sample, matterReadVisibilityFilter("u", "CUSTOM", [{ permissionKey: "matters.read", scope: "TEAM" }]))).toBe(true);
  expect(matches(sample, matterReadVisibilityFilter("u", "CUSTOM", [{ permissionKey: "matters.read", scope: "OWN" }]))).toBe(false);
  member.active = false;
  expect(matches(sample, principal)).toBe(false);
  member.active = true;
  registeredBy.teamMemberships[0].active = false;
  expect(matches(sample, principal)).toBe(false);
  registeredBy.teamMemberships[0].active = true;
  team.active = false;
  expect(matches(sample, principal)).toBe(false);
});

it("短信确认事务内复核合伙人的经办关系，仍拦截已归档案件", async () => {
  const tx = { matter: { findFirst: vi.fn() } };
  const guard = { actor: { id: "u", role: "PRINCIPAL_LAWYER" }, db: tx as never };
  tx.matter.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: "ARCHIVED" });
  await expect(assertMatterWritable("m", guard)).rejects.toThrow("无权处理");
  expect(matches(matter, tx.matter.findFirst.mock.calls[0][0].where)).toBe(false);
  expect(matches({ ...matter, ownerId: "u" }, tx.matter.findFirst.mock.calls[0][0].where)).toBe(true);
  await expect(assertMatterWritable("m", guard)).rejects.toThrow("已归档");
});

it("单案授权实时校验过期、撤权、停用和受限，受限优先于 ALL，案件成员仍可见", async () => {
  const grant = { userId: "u", user: { active: true, role: "LAWYER" }, revokedAt: null as Date | null, expiresAt: new Date(Date.now() + 60000) };
  const sample = { ...matter, readGrants: [grant] };
  db.matter.findFirst.mockImplementation(({ where }) => matches(sample, where) ? { id: "m" } : null);
  const read = () => canReadMatterDetail("u", "LAWYER", "m");
  expect(await read()).toBe(true);
  grant.expiresAt = new Date(0);
  expect(await read()).toBe(false);
  grant.expiresAt = new Date(Date.now() + 60000);
  grant.revokedAt = new Date();
  expect(await read()).toBe(false);
  grant.revokedAt = null;
  grant.user.active = false;
  expect(await read()).toBe(false);
  grant.user.active = true;
  sample.teamAccessRestricted = true;
  expect(await read()).toBe(false);
  const all = matterReadVisibilityFilter("u", "CUSTOM", [{ permissionKey: "matters.read", scope: "ALL" }]);
  for (const where of [all, matterSummaryFilter("u"), matterReadVisibilityFilter("u", "LAWYER")]) {
    expect(matches(sample, where)).toBe(false);
    expect(matches({ ...sample, members: [{ userId: "u" }] }, where)).toBe(true);
    expect(matches({ ...sample, ownerId: "u", deletedAt: new Date() }, where)).toBe(false);
  }
});

it("授权及撤销同事务写审计，拒绝重复、无效期限和调岗后的越权调用", async () => {
  const grant = { action: "grant" as const, userId: "other", reason: "协助查阅", expiresAt: null };
  await changeReadGrant("m", grant);
  expect(db.matterReadGrant.create).toHaveBeenCalledWith({ data: { matterId: "m", userId: "other", grantedBy: "u", reason: grant.reason, expiresAt: null } });
  db.matterReadGrant.count.mockResolvedValue(1);
  await expect(changeReadGrant("m", grant)).rejects.toThrow("已有有效授权");
  await expect(changeReadGrant("m", { ...grant, expiresAt: new Date(0) })).rejects.toThrow("有效期");
  db.matterReadGrant.updateMany.mockResolvedValue({ count: 1 });
  await changeReadGrant("m", { action: "revoke", grantId: "g" });
  expect(db.matterReadGrant.updateMany.mock.calls[0][0].where).toEqual({ id: "g", matterId: "m", revokedAt: null });
  db.matter.count.mockResolvedValue(0);
  await expect(changeReadGrant("m", grant)).rejects.toThrow("无权");
  expect(db.auditLog.create.mock.calls.map(([arg]) => arg.data.action)).toEqual(["MATTER_READ_GRANT", "MATTER_READ_REVOKE"]);
});

it("同一历史订阅在岗位撤销日程读权限后立即失效", async () => {
  const params = Promise.resolve({ token: "test-calendar-subscription" });
  const actor = { id: "u", role: "CUSTOM", name: "行政", active: true };
  const visit = () => GET(new Request("https://example.invalid"), { params });
  const permission = { permissionKey: "schedule.read", scope: "OWN" };
  db.user.findUnique.mockResolvedValue({ ...actor, roleDefinition: { active: true, permissions: [permission] } });
  expect((await visit()).status).toBe(200);
  db.user.findUnique.mockResolvedValue({ ...actor, roleDefinition: { active: true, permissions: [] } });
  expect((await visit()).status).toBe(404);
  expect(queryScheduleItems).toHaveBeenCalledTimes(1);
});

it("报表聚合取概要，导出逐案过滤，包括关联案，读回工作簿不含无权样本", async () => {
  const actor = { id: "u", role: "PRINCIPAL_LAWYER" };
  expect(matches(matter, reportAccess(actor).matters)).toBe(true);
  expect(matches(matter, reportAccess(actor, true).matters)).toBe(false);
  const row = { ...matter, intake: null, claimAmount: null, clientLinks: [], primaryClient: null, procedures: [], parties: [],
    documents: [], linksFrom: [], linksTo: [], relatedEntities: [], updatedAt: new Date() };
  const samples = [row, { ...row, id: "own", ownerId: "u", title: "可导出" }];
  db.matter.findMany.mockImplementation(({ where }) => samples.filter(m => matches(m, where)));
  const result = await buildMattersExportWorkbook({ tab: "all", sortBy: "intakeDate", sortDir: "desc" }, actor);
  const links = db.matter.findMany.mock.calls[0][0].include;
  expect(matches(row, links.linksFrom.where.relatedMatter)).toBe(false);
  expect(matches(row, links.linksTo.where.matter)).toBe(false);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Uint8Array.from(result.buffer).buffer);
  const cells = JSON.stringify(wb.worksheets.map(sheet => sheet.getSheetValues()));
  expect(cells).toContain("可导出");
  expect(cells).not.toContain("样本案");
});

it("借阅按人按卷核验双批准、在借期、指定清单与快照哈希，旧批准仅可预览", async () => {
  const doc = { id: "c000000000000000000000001", matterId: "m", sha256: "hash" };
  const snapshot = {
    schemaVersion: 2, submittedAt: new Date().toISOString(), previousRecordId: null,
    policy: { configured: true, name: "", version: "", effectiveAt: "", sourceFileId: doc.id, sourceFileName: "", sourceFileSha256: "h" },
    checklist: { kind: "", title: "", items: [] }, manualChecks: [], excludedDocuments: [], documentIds: [doc.id],
    documents: [{ ...doc, name: "材料", category: "OTHER", workflowStatus: "FILED", version: 1, isLatest: true,
      folderName: null, mimeType: "application/pdf", size: 10, checklistItemIds: [], order: 1 }]
  };
  const row = {
    applicantId: "u", status: "APPROVED", returnedAt: null as Date | null, accessUntil: new Date(Date.now() + 60000),
    scope: "LISTED", documentIds: [doc.id] as unknown,
    archiveRecord: { status: "APPROVED", matterId: "m", matter: { deletedAt: null, teamAccessRestricted: false }, checklistJson: snapshot }
  };
  db.archiveBorrowRequest.findMany.mockImplementation(({ where }) => matches(row, where) ? [row] : []);
  const preview = () => mayBorrowDocument("u", doc, false);
  expect(await preview()).toBe(true);
  expect(await mayBorrowDocument("u", doc, true)).toBe(false);
  expect(await mayBorrowDocument("other", doc, false)).toBe(false);
  expect(await mayBorrowDocument("u", { ...doc, sha256: "changed" }, false)).toBe(false);
  row.documentIds = { ids: [], download: true };
  expect(await preview()).toBe(false);
  row.documentIds = { ids: [doc.id], download: true };
  expect(await mayBorrowDocument("u", doc, true)).toBe(true);
  row.status = "PENDING";
  expect(await preview()).toBe(false);
  row.status = "APPROVED";
  row.archiveRecord.status = "PENDING_REVIEW";
  expect(await preview()).toBe(false);
  row.archiveRecord.status = "APPROVED";
  row.archiveRecord.matter.teamAccessRestricted = true;
  expect(await preview()).toBe(false);
  row.archiveRecord.matter.teamAccessRestricted = false;
  row.returnedAt = new Date();
  expect(await preview()).toBe(false);
  row.returnedAt = null;
  row.accessUntil = new Date(0);
  expect(await preview()).toBe(false);
});

it.each(["法院案号甲", "对方甲", "自由案由", "标准案由", "审判机构", "审判员甲", "书记员甲", "138 0013 8000", "（020）1234-5678", "无此姓名"])(
  "全局与列表按相同的概要和详情权限匹配 %s", async search => {
    const proc = {
      id: "p", engagement: "ENGAGED", caseNumber: "法院案号甲", handlingAgency: "审判机构",
      presidingJudge: "审判员甲", judgeAssistant: "书记员甲",
      presidingJudgeContact: "138-0013-8000", judgeAssistantContact: "(020) 12345678"
    };
    const sample = { ...matter, cause: { name: "标准案由" }, causeFreeText: "自由案由",
      parties: [{ role: "OPPOSING_PARTY", name: "对方甲" }], procedures: [proc] };
    const publicMatch = ["法院案号甲", "对方甲", "自由案由", "标准案由"].includes(search);
    for (const model of [db.client, db.intake, db.document, db.deadline]) model.findMany.mockResolvedValue([]);
    db.$queryRaw.mockImplementation((sql, first, second) => {
      expect(sql.join("")).toContain("regexp_replace");
      expect(first).toBe(second);
      return [proc.presidingJudgeContact, proc.judgeAssistantContact].some(p => p.replace(/\D/g, "").includes(first)) ? [{ id: "p" }] : [];
    });
    db.matter.findMany.mockImplementation(({ where }) => matches(sample, where) ? [sample] : []);
    vi.stubEnv("STORAGE_ENCRYPTION_KEY", crypto.randomUUID());
    try {
      for (const owner of ["other", "u"]) {
        sample.ownerId = owner;
        const n = (publicMatch || owner === "u") && search !== "无此姓名" ? 1 : 0;
        const list = await listMatters({ search });
        const global = await globalSearch(search);
        expect(list.total).toBe(n);
        expect(global.matters).toHaveLength(n);
        expect(JSON.stringify([list.items, global.matters])).not.toMatch(/审判员甲|书记员甲|审判机构|138-0013/);
      }
    } finally { vi.unstubAllEnvs(); }
  }
);

it("电话只在输入由数字和格式符构成时归一化", () => {
  expect(phoneDigits("（020） 1234-5678")).toBe("02012345678");
  expect(phoneDigits("（2026）民初1号")).toBe("");
  expect(phoneDigits(" - ")).toBe("");
});

it("授薪律师担任负责人时仅可读所负责团队的非受限详情，负责人变动即时生效", () => {
  const member = { active: true, userId: "u", user: { active: true, role: "LAWYER" } };
  const team = { active: true, leaderId: "u", members: [member] };
  const subject = { active: true, role: "LAWYER", teamMemberships: [{ active: true, team }] };
  const sample = { ...matter, owner: subject };
  const read = matterReadVisibilityFilter("u", "LAWYER");
  expect(matches(sample, matterExportFilter({id:"u",role:"LAWYER",managerAuthorized:true}))).toBe(false);
  expect(matches(sample, grantManagerFilter("u","LAWYER"))).toBe(false);
  expect(matches(sample, read)).toBe(true);
  expect(matches({ ...matter, registeredBy: subject }, read)).toBe(true);
  expect(matches({ ...sample, teamAccessRestricted: true }, read)).toBe(false);
  team.leaderId = "other";
  expect(matches(sample, read)).toBe(false);
  team.leaderId = "u";
  team.active = false;
  expect(matches(sample, read)).toBe(false);
  team.active = true;
  member.active = false;
  expect(matches(sample, read)).toBe(false);
});
