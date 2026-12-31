// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { dispatchNotice, triageDesk } from "@/server/sms/triage";
import { scanPendingNotices } from "@/server/sms/follow-up";

const {session,db} = vi.hoisted(()=>({
  session:vi.fn(),
  db:{
    user:{findFirst:vi.fn(),findMany:vi.fn()},
    smsMessage:{findFirst:vi.fn(),create:vi.fn(),groupBy:vi.fn(),findMany:vi.fn()},
    notification:{create:vi.fn(),createMany:vi.fn()},
    auditLog:{findMany:vi.fn()},
    $transaction:vi.fn()
  }
}));
vi.mock("@/lib/auth/session",()=>({requireSession:session}));
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/lib/roles/service",()=>({resolveRoleUser:async()=>({enabled:true,role:"LAWYER"}),checkRoleMutation:vi.fn()}));
vi.mock("@/server/audit",()=>({auditTx:vi.fn()}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));

const clerk={id:"u",name:"代收员",role:"CUSTOM",rolePermissions:[{permissionKey:"sms.triage",scope:"OWN"}]};
const receiver="creceiver0000000000000001";
const request=()=>{
  const fd=new FormData();
  fd.set("receiver",receiver);
  fd.set("text","测试通知，含未核对日期");
  return fd;
};
beforeEach(()=>{
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (fn:(tx:typeof db)=>unknown)=>fn(db));
  db.smsMessage.create.mockResolvedValue({id:"notice"});
  db.user.findFirst.mockResolvedValue({id:receiver,role:"LAWYER"});
  session.mockResolvedValue({user:clerk});
});
it.each([{role:"LAWYER"},{role:"CUSTOM",rolePermissions:[]}])("无代收授权不能查看或写入分诊记录",async user=>{
  session.mockResolvedValue({user});
  await expect(triageDesk()).rejects.toThrow("代收权限");
  await expect(dispatchNotice(request())).rejects.toThrow("代收权限");
  expect(db.smsMessage.create).not.toHaveBeenCalled();
});
it("代收只转交到对方待匹配区，站内通知不含正文",async()=>{
  await dispatchNotice(request());
  const data=db.smsMessage.create.mock.calls[0][0].data;
  expect(data).toMatchObject({receivedById:receiver,matchedBy:"UNMATCHED",processingState:"NEEDS_MATCH"});
  expect(data).not.toHaveProperty("matchedMatterId");
  expect(JSON.stringify(db.notification.create.mock.calls)).not.toContain("测试通知");
});
it("重复代收不得再次生成来件或通知",async()=>{
  db.smsMessage.findFirst.mockResolvedValue({id:"old"});
  await expect(dispatchNotice(request())).rejects.toThrow("已有");
  expect(db.notification.create).not.toHaveBeenCalled();
});
it("回执仅含编号、时间、接收人及处理状态，不透露案件和正文",async()=>{
  db.user.findMany.mockResolvedValue([]);
  db.auditLog.findMany.mockResolvedValue([{id:"a",targetId:"notice",createdAt:new Date()}]);
  db.smsMessage.findMany.mockResolvedValue([{id:"notice",receivedBy:{name:"经办",active:true},processed:false,rawText:"不可见"}]);
  const view=await triageDesk();
  expect(Object.keys(view.history[0]).sort()).toEqual(["at","id","name","status"]);
});
it("一次扫描每人一条，上海日内去重，通知无案件资料",async()=>{
  db.smsMessage.groupBy.mockResolvedValue([{receivedById:receiver,_count:2}]);
  db.notification.createMany.mockResolvedValue({count:1});
  await scanPendingNotices(new Date("2026-12-27T16:05:00Z"));
  const {data,skipDuplicates}=db.notification.createMany.mock.calls[0][0];
  expect(skipDuplicates).toBe(true);
  expect(data).toHaveLength(1);
  expect(data[0].id).toBe("sms_pending_2026-12-28_"+receiver);
  expect(data[0].href).toBe("/inbox");
});
