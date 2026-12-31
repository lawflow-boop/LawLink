// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
import type {WorkRow} from "@/server/reminders/responsibility";
import {exceptionLabel,loadOperations,workTiming} from "@/server/dashboard/operations";

const {db,work,director}=vi.hoisted(()=>({
  db:Object.fromEntries(["team","sealRequest","matter","intake","matterHandover","task","intakeHandover"].map(k=>[k,{findMany:vi.fn()}])),
  work:vi.fn(),director:vi.fn()
}));
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/server/reminders/responsibility",()=>({readWorkRows:work}));
vi.mock("@/lib/approvals/engine",()=>({resolveDirectorApprovers:director}));

const now=new Date("2026-12-26T12:00:00+08:00");
const actor={id:"lawyer",role:"LAWYER"};
const matter={id:"m",title:"测试案件",internalCode:"LL-1",firmCaseNo:null,owner:{name:"主办",role:"LAWYER",active:true}};
const task:WorkRow={id:"w",kind:"Task",targetId:"task",title:"查收回执",matterId:"m",intakeId:null,dueAt:new Date("2026-12-25T00:00:00+08:00"),
  active:true,assigneeId:actor.id,name:"经办",reason:"不应展示的改期说明",state:"OPEN",acceptedAt:null,proposedAssigneeId:null,proposedName:null,revision:0};

beforeEach(()=>{
  vi.resetAllMocks();
  for(const model of Object.values(db)) model.findMany.mockResolvedValue([]);
  director.mockResolvedValue({source:"SUPER_ADMIN_FALLBACK",userIds:[actor.id]});
  db.matter.findMany.mockResolvedValue([matter]);
  work.mockResolvedValue([task]);
});

it("上海当天午夜任务不提前逾期，具体时刻到期与开庭核对分开",()=>{
  const day=new Date("2026-12-26T00:00:00+08:00");
  expect(workTiming("Task",day,now)).toEqual({date:"今天",overdue:false,today:true});
  expect(workTiming("Task",new Date(+day+3600000),now).overdue).toBe(true);
  expect(exceptionLabel({...task,kind:"Hearing"},true,false,false)).toBe("庭后待核");
  expect(exceptionLabel({...task,state:"CANCELLED"},true,false,false)).toBe("");
  expect(exceptionLabel({...task,active:false},true,false,false)).toBe("责任人失效");
  expect(exceptionLabel(task,false,false,true)).toBe("临期未接");
});

it("审批兜底不附带管理清单，接收前原责任不变，保留无日期任务",async()=>{
  work.mockResolvedValue([{...task,proposedAssigneeId:"other"},{...task,id:"n",dueAt:null,acceptedAt:now},{...task,id:"z",state:"DONE"}]);
  const result=await loadOperations(actor,now);
  expect(result.mine.map(r=>r.key)).toEqual(["w","n"]);
  expect(result.mine[0]).toMatchObject({label:"仍由我负责",invitation:false});
  expect(result.exceptions).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(task.reason);
});

it("主任仅从可读范围提取异常，同一事项只计一次",async()=>{
  director.mockResolvedValue({source:"DESIGNATED",configuredUserId:actor.id});
  work.mockResolvedValue([task,{...task,id:"unreadable",matterId:"other"}]);
  const result=await loadOperations(actor,now);
  expect(result.exceptions.map(r=>r.key)).toEqual(["w"]);
  expect(JSON.stringify(db.matter.findMany.mock.calls[0][0].where)).toContain("teamAccessRestricted");
});

it("交接邀请不暴露快照与事由，普通接收人无需先成为案件成员",async()=>{
  db.matter.findMany.mockResolvedValue([]);
  work.mockResolvedValue([]);
  db.matterHandover.findMany.mockResolvedValue([{id:"h",matter,fromUser:{name:"前任"},toUserId:actor.id,reason:"私密",snapshot:{amount:10000}}]);
  const result=await loadOperations(actor,now);
  expect(result.mine[0]).toMatchObject({href:"/schedule#transfer-h",invitation:true});
  expect(JSON.stringify(result)).not.toMatch(/私密|10000/);
});

it("同一缴费手续按任务去重，专项核验跳财务，保留本人跟进信息",async()=>{
  const fee={id:"task",matter,description:"[配套待办:APPEAL_FEE|gate=FINANCE_PAYMENT|source=DEADLINE:d]"};
  db.task.findMany.mockResolvedValue([fee]);
  const result=await loadOperations({...actor,role:"FINANCE"},now);
  expect(result.procedures).toHaveLength(1);
  expect(result.procedures[0]).toMatchObject({href:"/finance#payment-task",overdue:true});
});
