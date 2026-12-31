import { expect, it } from "vitest";
import { requestProgress } from "@/lib/approvals/matter-progress";

it("批准后分别等待盖章、开票和付款，执行终止优先", () => {
  expect(requestProgress("seal","APPROVED").label).toBe("已通过 · 待盖章");
  expect(requestProgress("invoice","APPROVED").label).toBe("已通过 · 待开票");
  expect(requestProgress("expense","APPROVED").label).toBe("已批准 · 待付款");
  expect(requestProgress("seal","APPROVED",null,[{status:"PENDING"}]).label).toBe("终止待核实");
  expect(requestProgress("invoice","APPROVED",null,[{status:"CONFIRMED"}]).label).toBe("已终止执行");
});

it("仅待审批时显示当前步骤的在岗人员，兼容无步骤的旧申请", () => {
  const request = {steps:[{stage:"TEAM_LEADER",assignees:[
    {user:{active:false,name:"调离人员"}}, {user:{active:true,name:"当前主管"}}
  ]}]};
  expect(requestProgress("expense","PENDING",request).handler).toBe("团队负责人 · 当前主管");
  expect(requestProgress("expense","RETURNED",request).handler).toBeNull();
  expect(requestProgress("seal","PENDING",null).handler).toBeNull();
});
