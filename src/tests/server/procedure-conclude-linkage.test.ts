import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * 2026-09-21 全流程验收发现（P1）：填写「裁决/结案时间」不联动程序状态，
 * ENGAGED 程序无任何 UI 入口置为 CONCLUDED，结案门禁永远拦截。
 * 本测试锁定联动：concludedAt 有值 → status=CONCLUDED。
 */

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    matterProcedure: { findUnique: vi.fn(), update: vi.fn() },
    procedureParty: { deleteMany: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
    party: { findMany: vi.fn() },
    client: { findMany: vi.fn() },
    matter: { findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma))
  }
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn(), auditTx: vi.fn() }));
vi.mock("@/lib/roles/service", () => ({ checkRoleMutation: vi.fn(async () => true) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/matters/route", () => ({ revalidateMatter: vi.fn() }));
vi.mock("@/server/timeline/record", () => ({ recordTimelineEvent: vi.fn() }));
vi.mock("@/lib/archive/guard", () => ({ assertMatterWritable: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCanHandleMatter: vi.fn(), assertCanOwnMatter: vi.fn() }));
vi.mock("@/server/procedures/route", () => ({ assertAgencyAllowedForProcedure: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(async () => ({ user: { id: "u1", role: "LAWYER" } }))
}));

import { prisma } from "@/lib/prisma";
import { recordTimelineEvent } from "@/server/timeline/record";
import { auditTx } from "@/server/audit";
import { updateProcedureInfo, saveMatterDetails } from "@/server/matters/actions";

const procFindUnique = prisma.matterProcedure.findUnique as ReturnType<typeof vi.fn>;
const procUpdate = prisma.matterProcedure.update as ReturnType<typeof vi.fn>;
const partyFindMany = prisma.procedureParty.findMany as ReturnType<typeof vi.fn>;
const partyValidFind = prisma.party.findMany as ReturnType<typeof vi.fn>;

describe("updateProcedureInfo 程序终结联动", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    procFindUnique.mockResolvedValue({ matterId: "m1", type: "FIRST_INSTANCE" });
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ presidingJudge: null, presidingJudgeContact: null, judgeAssistant: null, judgeAssistantContact: null }]);
    partyFindMany.mockResolvedValue([]);
    partyValidFind.mockResolvedValue([]);
    procUpdate.mockResolvedValue({});
  });

  it("统一保存拒绝跨案件程序及直接修改其他案件的当事人", async () => {
    await expect(saveMatterDetails({
      team: { matterId: "m2", ownerId: "u1", coLeadIds: [], assistantIds: [] },
      procedure: { procedureId: "p1" }
    })).rejects.toThrow("请核对案件与程序");
    await expect(updateProcedureInfo({ procedureId: "p1", updatedParties: [{
      partyId: "foreign", name: "其他案件当事人", role: "OPPOSING_PARTY", partyType: "NATURAL_PERSON"
    }] })).rejects.toThrow("存在不属于本案的当事人");
    expect(procUpdate).not.toHaveBeenCalled();
    expect(auditTx).not.toHaveBeenCalled();
  });

  it("成员顺序变化或重复选择不重写团队、不产生变动审计", async () => {
    vi.mocked(prisma.matter.findUnique).mockResolvedValueOnce({ ownerId: "u1", members: [
      { userId: "u1", role: "LEAD" }, { userId: "u2", role: "CO_LEAD" }, { userId: "u3", role: "CO_LEAD" }
    ] } as never);
    await saveMatterDetails({ team: { matterId: "m1", ownerId: "u1", coLeadIds: ["u3", "u2", "u3"], assistantIds: [] } });
    expect(auditTx).not.toHaveBeenCalled();
    expect(recordTimelineEvent).not.toHaveBeenCalled();
  });

  it("电话变更在同一事务内记新旧值，审计只记字段名", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ presidingJudge: null, presidingJudgeContact: "旧号码", judgeAssistant: null, judgeAssistantContact: null }]);
    await updateProcedureInfo({ procedureId: "p1", presidingJudgeContact: "新号码" });
    expect(recordTimelineEvent).toHaveBeenCalledWith(prisma, expect.objectContaining({
      refId: "p1", matterId: "m1", eventType: "PROCEDURE_UPDATED", content: expect.stringContaining("旧号码 → 新号码")
    }));
    expect(JSON.stringify(vi.mocked(auditTx).mock.calls[0][1])).not.toContain("号码");
  });

  it("填写裁决/结案时间时程序状态联动为 CONCLUDED", async () => {
    await updateProcedureInfo({
      procedureId: "p1",
      concludedAt: "2026-09-20",
      procedureParties: []
    });
    const data = procUpdate.mock.calls[0][0].data;
    expect(data.concludedAt).toBeInstanceOf(Date);
    expect(data.status).toBe("CONCLUDED");
  });

  it("未填写结案时间不改动状态（缺省路径不含 status 键）", async () => {
    await updateProcedureInfo({ procedureId: "p1", caseNumber: "（2026）沪0101民初1号", procedureParties: [] });
    const data = procUpdate.mock.calls[0][0].data;
    expect(data.concludedAt).toBeNull();
    expect("status" in data).toBe(false);
  });
});
