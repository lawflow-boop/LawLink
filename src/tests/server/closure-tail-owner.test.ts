// @vitest-environment node
/**
 * 收尾负责人资格判定（2026-09-21 全流程验收 P1 的回归防线）。
 *
 * 该修复此前零测试覆盖。原实现用 `scopeFor(role,'finance.tail')!=='ALL'` 判定，
 * 而 catalog 的 scopeFor 只解析 CUSTOM 角色的 RolePermission 表，对内置角色恒返回
 * undefined —— 内置财务岗因此永远当不上收尾负责人，带未结财务的案件无人能合法收尾。
 * 现按角色分流：内置岗认 FINANCE，CUSTOM 岗查 finance.tail(ALL) + finance.read 覆盖。
 *
 * 资格判定发生在 closureFacts 之前，故失败分支无需 mock 账务聚合；通过分支断言
 * 「抛出的不是资格错误」，以此锁住判定结果而不牵扯后续流程。
 */
import { it, expect, vi, beforeEach } from "vitest";

const { roles, catalog } = vi.hoisted(() => ({
  roles: { resolveRoleUser: vi.fn() },
  catalog: { scopeFor: vi.fn() }
}));
vi.mock("@/lib/roles/service", () => ({ resolveRoleUser: roles.resolveRoleUser }));
vi.mock("@/lib/roles/catalog", () => ({ scopeFor: catalog.scopeFor }));
vi.mock("@/server/audit", () => ({ auditTx: vi.fn() }));
vi.mock("@/server/reminders/responsibility", () => ({ readWorkRows: vi.fn(async () => []) }));
vi.mock("@/server/approval-permissions/termination", () => ({ executionTerminations: vi.fn(async () => []) }));
vi.mock("@/server/finance/ledger-corrections", () => ({ commissionPositions: vi.fn(async () => []) }));
vi.mock("@/server/finance/ledger-storage", () => ({ readLedger: vi.fn(async () => ({ summary: {}, invoices: [] })) }));
vi.mock("@/server/intakes/workflow", () => ({ fingerprint: () => "fp" }));

import { saveClosureTx } from "@/server/archive/closure";

const SUBMITTER = "csubmitter00000000000001";
const OWNER = "cowner000000000000000001";
const MATTER = "cmatter00000000000000001";

/**
 * 提交人固定为合格的 CUSTOM 归档提交者；被考察的只是 financeOwnerId 的资格。
 * 分别模拟提交人经办资格、候选人案件概要权限和财务查看范围。
 */
function makeDb(ownerRow: { active: boolean; role: string } | null, ownerMatterCount = 1, summaryCount = 1) {
  let countCalls = 0;
  return {
    user: {
      findUniqueOrThrow: vi.fn(async () => ({ role: "CUSTOM", active: true })),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === OWNER ? ownerRow : { active: true, role: "CUSTOM" })
    },
    matter: {
      count: vi.fn(async () => {
        countCalls += 1;
        return countCalls === 1 ? 1 : countCalls === 2 ? summaryCount : ownerMatterCount;
      })
    },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = Array.isArray(strings) ? strings.join(" ? ") : String(strings);
      if (sql.includes("to_regclass")) return [{ ready: true }];          // closureReady
      if (sql.includes("status::text")) return [{ status: "IN_PROGRESS" }]; // 非 ARCHIVED 主线
      return [];                                                          // 尚无 ArchiveClosurePlan
    }),
    $executeRaw: vi.fn(async () => 1),
    notification: { create: vi.fn() }
  } as never;
}

const input = { matterId: MATTER, revision: null, financeOwnerId: OWNER, serviceCompletedAt: new Date("2026-01-01"), reason: "服务已完成" };

beforeEach(() => {
  roles.resolveRoleUser.mockReset();
  catalog.scopeFor.mockReset();
  // 提交人：CUSTOM 且有 archive.submit
  roles.resolveRoleUser.mockResolvedValue({ enabled: true, role: "CUSTOM" });
  catalog.scopeFor.mockReturnValue("ALL");
});

it("内置 FINANCE 岗可以担任收尾负责人（修复前被静默判无资格）", async () => {
  // scopeFor 对内置角色恒 undefined —— 正是旧实现踩的坑
  catalog.scopeFor.mockImplementation((r: { role?: string }, key: string) =>
    r?.role === "CUSTOM" && key === "archive.submit" ? "ALL" : undefined);
  roles.resolveRoleUser.mockImplementation(async (id: string) =>
    id === OWNER ? { enabled: true, role: "FINANCE" } : { enabled: true, role: "CUSTOM" });

  let msg = "";
  try { await saveClosureTx(makeDb({ active: true, role: "FINANCE" }), SUBMITTER, input); }
  catch (e) { msg = e instanceof Error ? e.message : String(e); }
  expect(msg).not.toContain("收尾负责人");
});

it("内置非财务岗（律师）不具备收尾资格", async () => {
  roles.resolveRoleUser.mockImplementation(async (id: string) =>
    id === OWNER ? { enabled: true, role: "LAWYER" } : { enabled: true, role: "CUSTOM" });
  await expect(saveClosureTx(makeDb({ active: true, role: "LAWYER" }), SUBMITTER, input))
    .rejects.toThrow("收尾负责人须有效并具有财务查看及独立收尾权限");
});

it("CUSTOM 岗缺 finance.tail=ALL 被拒", async () => {
  roles.resolveRoleUser.mockResolvedValue({ enabled: true, role: "CUSTOM" });
  catalog.scopeFor.mockImplementation((_r: unknown, key: string) =>
    key === "finance.tail" ? "OWN" : "ALL");
  await expect(saveClosureTx(makeDb({ active: true, role: "CUSTOM" }), SUBMITTER, input))
    .rejects.toThrow("收尾负责人须有效并具有财务查看及独立收尾权限");
});

it("CUSTOM 岗 finance.read 非 ALL 且与本案无关联时，给出可操作的提示", async () => {
  roles.resolveRoleUser.mockResolvedValue({ enabled: true, role: "CUSTOM" });
  catalog.scopeFor.mockImplementation((_r: unknown, key: string) =>
    key === "finance.read" ? "OWN" : "ALL");
  await expect(saveClosureTx(makeDb({ active: true, role: "CUSTOM" }, 0), SUBMITTER, input))
    .rejects.toThrow("收尾负责人的财务查看权限未覆盖本案");
});

it("收尾人不能通过财务交接取得受限案件概要", async () => {
  await expect(saveClosureTx(makeDb({ active: true, role: "FINANCE" }, 1, 0), SUBMITTER, input))
    .rejects.toThrow("无权查看本案概要");
});

it("停用账号不能担任收尾负责人", async () => {
  await expect(saveClosureTx(makeDb({ active: false, role: "FINANCE" }), SUBMITTER, input))
    .rejects.toThrow("收尾负责人账号不存在或已停用");
});
