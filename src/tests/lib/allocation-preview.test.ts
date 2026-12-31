import { describe, expect, it } from "vitest";
import { allocationPreview } from "@/lib/finance/allocation-preview";

describe("分配收款预览", () => {
  const targets = [{id:"a", remaining:"10.20"}, {id:"b",remaining:"20.30"}];
  it("按分计算，不把小数误差当成超额", () => {
    expect(allocationPreview(0.30,targets,{a:"0.10",b:"0.20"})).toEqual({selected:2,used:0.30,remaining:0});
    expect(allocationPreview(10.20,targets,{a:"",b:"0.03"}).remaining).toBe(10.17);
  });
  it("限制单项金额和合计金额，忽略已经不在本次列表中的目标", () => {
    expect(allocationPreview(100,targets,{a:"10.21"}).invalidId).toBe("a");
    expect(allocationPreview(15,targets,{a:"9",b:"6.01"}).invalidId).toBe("b");
    expect(allocationPreview(15,targets,{x:"100"}).selected).toBe(0);
  });
  it.each(["0","0.0001","-1","1e2","10,000.00"])("阻止无效输入 %s", raw => {
    expect(allocationPreview(100, targets,{a:raw}).error).toBeTruthy();
  });
});
