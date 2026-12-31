// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { mayApproveSelf } from "@/lib/approvals/rules";
import { reimbursementInput, reimbursementDecision } from "@/lib/approvals/reimbursements";
import { canPost, financialScope, viewExpense } from "@/server/reimbursements/access";
import { saveFiles, type Attachment } from "@/server/reimbursements/files";
import { decideTx } from "@/server/reimbursements/workflow";
import { matterFinanceVisibilityFilter } from "@/lib/permissions";

const { approve, register } = vi.hoisted(()=>({approve:vi.fn(), register:vi.fn()}));
vi.mock("@/lib/approvals/service",()=>({
  canApproveItem:approve, approvalAudit:vi.fn(), assertApprovalItem:vi.fn()
}));
vi.mock("@/server/finance/ledger-registration",()=>({registerExpenseTx:register}));
vi.mock("@/lib/roles/service",()=>({
  resolveRoleUser:async (_id:string,role:string)=>({role,enabled:true})
}));

vi.mock("@/lib/storage",()=>({storage:{writeFile:vi.fn().mockResolvedValue("private")}}));
vi.mock("@/lib/storage/crypto",()=>({
  sha256:()=>"digest",
  encryptBuffer:(data:Buffer)=>({ciphertext:data,iv:Buffer.alloc(12),authTag:Buffer.alloc(16)})
}));

const id = "creimbursement00000000001";
const day = "2026-01-01";
const post = {id,action:"POST",receipt:"收据一",paid:day} as const;
function fixture(status="APPROVED",matterId:string|null=null,role="FINANCE") {
  const row={id,matterId,applicantId:"app",applicant:{name:"经办"},status,amount:new Prisma.Decimal("19.88"),
    category:"交通",spentAt:new Date(day),decidedAt:new Date(day)};
  const update=vi.fn().mockResolvedValue(row);
  const db={
    user:{findUniqueOrThrow:async()=>({role}),findMany:async()=>[{id:"cash",role:"FINANCE"}]},
    matter:{findFirst:async()=>null},
    reimbursement:{findUniqueOrThrow:async()=>row,findUnique:async()=>row,count:async()=>0,update},
    notification:{createMany:vi.fn()},$queryRaw:vi.fn()
  } as unknown as Prisma.TransactionClient;
  return {db,update};
}

describe("报销审批",()=>{
  it("财务退回发送明确的重要提醒，不复制内部意见",async()=>{
    const {db}=fixture();
    await decideTx(db,"cash",{id,action:"RETURN",note:"请核对账户"});
    expect(db.notification.createMany).toHaveBeenCalledWith({data:[expect.objectContaining({
      userId:"app",priority:"HIGH",title:"财务已退回报销，请查看原因",refId:id
    })]});
  });
  it("只传主票，忽略未选附件经序列化产生的空占位文件",async()=>{
    const form = new FormData();
    form.set("primary",new File(["test"],"主票.pdf"));
    form.set("extras",new File([],"blob"));
    const saved:Attachment[] = [];
    await saveFiles(form,saved);
    expect(saved.map(f=>f.name)).toEqual(["主票.pdf"]);
  });
  it("单人例外不适用于报销",()=>{
    expect(mayApproveSelf("app",{action:"REIMBURSE_APPROVE",category:null,requesterId:"app"},true)).toBe(false);
  });
  it("票号规范化，金额拒绝负数和分以下精度",()=>{
    const input={matterId:"",priorId:"",amount:"22.50",note:"外勤",category:"交通",spent:day,voucher:" ab- １２ "};
    expect(reimbursementInput.parse(input)).toMatchObject({voucher:"AB12",matterId:null});
    for(const amount of ["0","-1","1.001"]) expect(reimbursementInput.safeParse({...input,amount}).success).toBe(false);
  });
  it("财务全所读取无须详情权，自定义岗位仅有读取权不能记账",()=>{
    const user={id:"a",role:"CUSTOM",rolePermissions:[{permissionKey:"finance.read" as const,scope:"ALL" as const}]};
    expect(financialScope(user)).toEqual({OR:[{matter:{deletedAt:null,...matterFinanceVisibilityFilter(user.id,user.role,user.rolePermissions)}}]});
    expect(canPost(user)).toBe(false);
    expect(canPost({...user,rolePermissions:[...user.rolePermissions,{permissionKey:"finance.write",scope:"ALL"}]})).toBe(true);
  });
  it("失去当前审批授权时不可凭旧链接查看",async()=>{
    const {db}=fixture("PENDING");
    approve.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const user={id:"lead",role:"LAWYER"};
    expect((await viewExpense(db,user,id))?.review).toBe(true);
    expect(await viewExpense(db,user,id)).toBeNull();
  });
  it.each(["PENDING","POSTED","RETURNED","REVERSED","TERMINATED"])("状态 %s 不可记账",async status=>{
    const {db,update}=fixture(status);
    await expect(decideTx(db,"cash",post)).rejects.toThrow("无财务执行权");
    expect(update).not.toHaveBeenCalled();
  });
  it("付款必须有凭证且不得早于批准日",async()=>{
    expect(reimbursementDecision.safeParse({...post,receipt:" "}).success).toBe(false);
    await expect(decideTx(fixture().db,"cash",{...post,paid:"2025-12-31"})).rejects.toThrow("付款日");
  });
  it("案件按原额记账，拒绝客户端改额",async()=>{
    const {db,update}=fixture("APPROVED","matter");
    register.mockResolvedValueOnce({id:"fee"});
    const edited={...post,amount:"999"};
    await decideTx(db,"cash",edited);
    expect(register).toHaveBeenCalledWith(db,"cash",expect.objectContaining({matterId:"matter",amount:"19.88"}));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({feeEntryId:"fee",status:"POSTED"})}));
  });
  it("所级费用不建案件流水，冲销必须有凭证",async()=>{
    register.mockClear();
    await decideTx(fixture().db,"cash",post);
    expect(register).not.toHaveBeenCalled();
    await expect(decideTx(fixture("POSTED").db,"cash",{id,action:"REVERSE",note:"重复"})).rejects.toThrow("冲销凭证号");
  });
  it("非申请人不可撤回，非财务不可终止",async()=>{
    await expect(decideTx(fixture("PENDING").db,"other",{id,action:"CANCELLED",note:"有误"})).rejects.toThrow("仅申请人");
    await expect(decideTx(fixture("APPROVED",null,"LAWYER").db,"other",{id,action:"TERMINATE",note:"有误"})).rejects.toThrow("无财务执行权");
  });
});
