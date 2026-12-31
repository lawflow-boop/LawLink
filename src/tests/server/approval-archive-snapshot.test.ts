// @vitest-environment node
/**
 * 归档审批详情的财务快照兼容（2026-09-21 全流程验收 P1 回归防线，此前零覆盖）。
 *
 * P1-4（C 批）把财务数字从一致性指纹里拆出来后，收尾快照的 finance 从
 * `facts.finance` 移到顶层，而审批详情读取端漏改，仍写 `snap.facts.finance.outstanding`
 * —— 对新格式快照直接 TypeError，归档审批详情页必 500。
 *
 * 三种快照形态都必须可读：新格式（顶层 finance）、存量旧格式（facts.finance）、
 * 更早期无财务数据（如实标注，不得崩）。
 */
import { it, expect, vi, beforeEach } from "vitest";

const { db, session } = vi.hoisted(() => ({
  db: {
    archiveRecord: { findUniqueOrThrow: vi.fn() },
    user: { findUnique: vi.fn(async () => ({ name: "财务小王" })) },
    document: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn()
  },
  session: { user: { id: "cuser0000000000000000001", role: "LAWYER", rolePermissions: undefined } }
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/session", () => ({ requireSession: vi.fn(async () => session) }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/archive/closure", () => ({ closureReady: vi.fn(async () => true) }));
vi.mock("./records", () => ({}));
vi.mock("@/server/approval-permissions/records", () => ({
  requireApprovalRecord: vi.fn(async () => ({ row: { status: "PENDING", requestedBy: "张三", requestedAt: new Date() }, task: null })),
  loadApprovalRecords: vi.fn(), approvalRecordAccess: vi.fn()
}));
vi.mock("@/server/approval-permissions/intake-detail", () => ({ loadIntakeApprovalDetail: vi.fn() }));
vi.mock("@/lib/approvals/documents", () => ({ canReadDocument: vi.fn(async () => true) }));
vi.mock("@/lib/archive/snapshot", () => ({
  // 返回 null：本测试只关心财务快照分支，跳过材料清单渲染
  archiveHasExceptions: vi.fn(() => false), parseArchiveSnapshot: vi.fn(() => null), requiredArchiveVerificationIds: vi.fn(() => [])
}));
vi.mock("@/lib/auth/system-role", () => ({ isSystemAdmin: vi.fn(() => false) }));

import { getApprovalDetail } from "@/server/approval-permissions/inbox";

const ID = "carch0000000000000000001";
const plan = { reason: "服务已完成", financeOwnerId: "cfin00000000000000000001", serviceCompletedAt: "2026-01-01" };
const FIN = { outstanding: "1000.00", unallocated: "200.00", commissionBalance: "50.00" };

function setSnapshot(workflowSnapshot: unknown) {
  db.archiveRecord.findUniqueOrThrow.mockResolvedValue({
    id: ID, archiveNo: "A-1", archivedBy: "李四", summary: "结案", judgmentSummary: "胜诉",
    missingItems: [], completedAt: new Date("2026-01-01"), matter: { title: "旧案" },
    checklistJson: null, documentIds: []
  });
  db.$queryRaw.mockResolvedValue([{ parentNo: null, workflowSnapshot }]);
}
const labels = (r: { fields: { label: string; value: string }[] }) => r.fields.map(f => f.label);
const valueOf = (r: { fields: { label: string; value: string }[] }, label: string) => r.fields.find(f => f.label === label)?.value;

beforeEach(() => { db.$queryRaw.mockReset(); db.archiveRecord.findUniqueOrThrow.mockReset(); });

it("新格式快照（finance 在顶层）可读出财务三项", async () => {
  setSnapshot({ plan, finance: FIN });
  const r = await getApprovalDetail({ action: "ARCHIVE_APPROVE" as never, id: ID }) as never;
  expect(valueOf(r, "财务未结应收")).toBe("1000.00");
  expect(valueOf(r, "未分配收款")).toBe("200.00");
  expect(valueOf(r, "未结分成")).toBe("50.00");
});

it("存量旧格式快照（facts.finance）仍可读——修复前新格式在此崩，旧格式是唯一能走的路", async () => {
  setSnapshot({ plan, facts: { finance: FIN } });
  const r = await getApprovalDetail({ action: "ARCHIVE_APPROVE" as never, id: ID }) as never;
  expect(valueOf(r, "财务未结应收")).toBe("1000.00");
});

it("更早期快照无财务数据时如实标注，不抛错（修复前必 500）", async () => {
  setSnapshot({ plan });
  const r = await getApprovalDetail({ action: "ARCHIVE_APPROVE" as never, id: ID }) as never;
  expect(valueOf(r, "财务快照")).toBe("送审快照未含财务数据");
  expect(labels(r)).not.toContain("财务未结应收");
});
