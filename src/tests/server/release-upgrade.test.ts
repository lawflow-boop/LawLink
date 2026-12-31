// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { applyMigratedRoutes, buildRoutesFromLegacyDb } from "../../../scripts/migrate-approval-routes";
import { procedureCreateSchema, procedureUpdateSchema } from "@/server/procedures/schemas";

describe("3.0 录入和发布兼容", () => {
  it("受理日经表单转换后再次提交服务端仍然有效，空值与无效日区别处理", () => {
    const id = "ckx1a2b3c4d5e6f7g8h9j0k1";
    const input = { matterId:id, type:"FIRST_INSTANCE", acceptedAt:"2026-12-31" };
    const first = procedureCreateSchema.parse(input);
    expect(procedureCreateSchema.parse(first).acceptedAt?.toISOString().slice(0,10)).toBe(input.acceptedAt);
    expect(procedureUpdateSchema.parse({id,acceptedAt:first.acceptedAt}).acceptedAt).toEqual(first.acceptedAt);
    expect(procedureUpdateSchema.parse({id,acceptedAt:""}).acceptedAt).toBeUndefined();
    expect(procedureCreateSchema.safeParse({...input,acceptedAt:"2026-02-30"}).success).toBe(false);
  });

  function dbFor(rule:object, count=0) {
    const create=vi.fn();
    const tx={$queryRaw:vi.fn(),approvalRoute:{count:async()=>count,create},sealDocType:{upsert:vi.fn()}};
    const db={
      user:{findMany:async()=>[{id:"director"}]},systemSetting:{findUnique:async()=>null},
      approvalPermissionGroup:{findMany:async()=>[{members:[{user:{active:true},userId:"old"}],rules:[rule]}]},
      $transaction:async(fn:(client:typeof tx)=>Promise<number>)=>fn(tx)
    } as unknown as PrismaClient;
    return {db,create};
  }
  it("非案件权限不能转换为团队外律师的案件审批权",async()=>{
    const {db,create}=dbFor({action:"INVOICE_APPROVE",caseScope:"NON_CASE"});
    const plan=await buildRoutesFromLegacyDb(db);
    expect(plan.manualReview.length).toBeGreaterThan(0);
    expect(plan.routes.some(r=>r.approverUserIds.includes("old"))).toBe(false);
    await expect(applyMigratedRoutes(db)).rejects.toThrow("非案件");
    expect(create).not.toHaveBeenCalled();
  });
  it("仅限某用途的章不能直接改成全用途",async()=>{
    const {db,create}=dbFor({action:"SEAL_APPROVE",caseScope:"ALL_CASES",allSealPurposes:false,sealTypes:["OFFICIAL_SEAL"]});
    await expect(applyMigratedRoutes(db)).rejects.toThrow("限定用途");
    expect(create).not.toHaveBeenCalled();
  });
  it("已有路由时明确返回零新增，不重写既有配置",async()=>{
    const {db,create}=dbFor({action:"INTAKE_APPROVE",caseScope:"ALL_CASES"},1);
    expect((await applyMigratedRoutes(db)).createdCount).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });
});
