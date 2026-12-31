import { expect, it, vi } from "vitest";
import { saveSelfConfirmListAdmin } from "@/server/approval-permissions/self-confirm-actions";
import { selfConfirmEligible } from "@/lib/approvals/self-confirm";

const { db } = vi.hoisted(() => ({ db: {
  systemSetting: { findUnique: vi.fn(), upsert: vi.fn() },
  sealTypeConfig: { findUnique: vi.fn(async () => ({enabled:true})) }
} }));
vi.mock("@/lib/prisma", () => ({prisma:db}));
vi.mock("@/lib/auth/session", () => ({requireSystemAdmin:async()=>({user:{id:"admin"}})}));
vi.mock("@/lib/approvals/service", () => ({approvalTransaction:async (fn:(tx:typeof db)=>unknown)=>fn(db)}));
vi.mock("@/server/audit", () => ({auditTx:vi.fn()}));
vi.mock("next/cache", () => ({revalidatePath:vi.fn()}));

const limited = {action:"SEAL_APPROVE",categories:["CIVIL_COMMERCIAL"],sealTypes:["OFFICIAL_SEAL"]};
it("仅启用文书自确认，保留用章的案类及章种，主任章不得随之放行", async () => {
  db.systemSetting.findUnique.mockResolvedValue({value:{items:[limited]}});
  const items = await saveSelfConfirmListAdmin({action:"DOCUMENT_APPROVE",before:null,after:{categories:[],sealTypes:[]}});
  expect(items[0]).toEqual(limited);
  expect(db.systemSetting.upsert.mock.calls.at(-1)?.[0].update.value.items).toEqual(items);
  db.systemSetting.findUnique.mockResolvedValue({value:{items}});
  const check=(category:string,sealType:string)=>selfConfirmEligible({action:"SEAL_APPROVE",category,sealType,requesterId:"u"}, db as never);
  expect(await check("CIVIL_COMMERCIAL","OFFICIAL_SEAL")).toBe(true);
  expect(await check("CRIMINAL","OFFICIAL_SEAL")).toBe(false);
  expect(await check("CIVIL_COMMERCIAL","LEGAL_REP_SEAL")).toBe(false);
});
it("旧页面和重复配置不得把限定范围覆盖为全部", async () => {
  db.systemSetting.upsert.mockClear();
  for(const items of [[limited],[limited,limited]]) {
    db.systemSetting.findUnique.mockResolvedValue({value:{items}});
    await expect(saveSelfConfirmListAdmin({action:"SEAL_APPROVE",before:null,after:{categories:[],sealTypes:[]}})).rejects.toThrow("刷新");
  }
  expect(db.systemSetting.upsert).not.toHaveBeenCalled();
});
