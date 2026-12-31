// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MockupMattersTable, type MatterRow } from "@/app/(app)/matters/_components/matters-table";
vi.mock("next/navigation",()=>({useRouter:()=>({push:vi.fn()})}));
afterEach(cleanup);
const sample: MatterRow = {
  id:"m1",internalCode:"LL-001",firmCaseNo:"示例〔26〕001",title:"示例案件",status:"IN_PROGRESS",
  caseNumbers:["示例民终号","示例民初号"], matchedCaseNumber:"示例民初号",cause:"买卖合同纠纷",
  lawyers:["陈宁"],teams:[],clients:["示例甲"],opponents:["示例乙"],missingFields:[],intakeDate:"2026-11-11",detail:null
};
it("概要行不展示金额和程序，也不把收案日放在期限列，且方印显示石板灰卷字不泄露案类",()=>{
  const {container}=render(<MockupMattersTable items={[sample]}/>);
  expect(container.querySelector("[data-spine]")).toBeNull();
  expect(container.querySelector('[data-seal-glyph="卷"]')).toHaveAttribute("data-seal-tone","slate");
  expect(container.querySelector('[data-label="最近期限"]')).toHaveTextContent("概要只读");
  expect(container.querySelector('[data-label="所案号 / 收案日"]')).toHaveTextContent("2026-11-11");
  expect(container.querySelector('[data-label="标的额"]')).toHaveTextContent("—");
  expect(screen.getByText("命中")).toBeVisible();
});
it("历史案号命中仍显示在办程序，详情可读时展示案类单字方印，无期限时使用独立空态",()=>{
  const row: MatterRow={...sample,detail:{category:"CIVIL_COMMERCIAL",ourStanding:null,claimAmount:100,archiving:false,procedures:[
    {id:"p1",type:"FIRST_INSTANCE",caseNumber:"示例民初号",status:"CONCLUDED",deadlines:[]},
    {id:"p2",type:"SECOND_INSTANCE",caseNumber:"示例民终号",status:"IN_PROGRESS",customLabel:"二审",deadlines:[]}
  ]}};
  const {container}=render(<MockupMattersTable items={[row]}/>);
  expect(container.querySelector('[data-seal-glyph="民"]')).toHaveAttribute("data-seal-tone","blue");
  expect(container.querySelector(".mo-seal-dot")).toBeNull();
  expect(container.querySelector('[data-label="法院案号 / 程序"]')).toHaveTextContent(/示例民初号.*当前 · 二审/);
  expect(container.querySelector('[data-label="最近期限"]')).toHaveTextContent("暂无未办期限");
});
