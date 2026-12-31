// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { assertCoordination, coordinationRows, sameSideTeam, type Snapshot } from "@/server/conflicts/coordination";
import { allowedAction } from "@/server/conflicts/coordination-queue";
import { hitRef } from "@/server/conflicts/coordination-matches";

const person=(id:string,team?:string)=>({id,name:id,active:true,role:"LAWYER",teamMemberships:team?[{teamId:team}]:[]});
const hit={id:"hit",matchedName:"蓝海生物",matchedField:"name",matchedValue:"蓝海",targetId:"history",targetType:"Matter"};
const match={refs:[hitRef(hit)],key:"test",previous:"CLIENT_PARTY",proposed:"CLIENT_PARTY",approximate:true};

function fixture() {
  const previous=person("original");
  const current=person("new","team");
  const history={status:"IN_PROGRESS",category:"CIVIL_COMMERCIAL",closedAt:null as Date|null,archivedAt:null as Date|null,serviceEnd:null as Date|null};
  const db={
    user:{
      findUniqueOrThrow:vi.fn(async()=>current),
      findUnique:vi.fn(async()=>({active:true,systemRole:"SUPER_ADMIN"}))
    },
    conflictHit:{findMany:vi.fn(async()=>[])},
    matter:{findMany:vi.fn(async()=>[{...history,id:hit.targetId,internalCode:"TEST",owner:previous}])},
    intake:{findMany:vi.fn(async()=>[])}
  } as unknown as Prisma.TransactionClient;
  const state:Snapshot={matches:[match],decisions:[]};
  const check={id:"check",hits:[hit],queryPayload:{coordination:state}};
  const gate=()=>assertCoordination(db,check,current.id,[match]);
  const row=async()=>(await coordinationRows(db,current.id,check.hits,state,check.id))[0];
  return {previous,current,db,state,gate,row,history};
}
describe("所内业务冲突协调",()=>{
  it.each([
    ["CLIENT_PARTY","CLIENT_PARTY",true],["OPPOSING_PARTY","OPPOSING_PARTY",true],
    ["CLIENT_PARTY","OPPOSING_PARTY",false],["OPPOSING_PARTY","CLIENT_PARTY",false]
  ] as const)("同队本次 %s、历史 %s 的协调例外为 %s",(proposed,previous,expected)=>{
    expect(sameSideTeam(person("a","t"),person("b","t"),{...match,previous,proposed})).toBe(expected);
  });
  it("两名独立律师没有共同团队，本人同方才可免协调",()=>{
    expect(sameSideTeam(person("a"),person("b"),match)).toBe(false);
    expect(sameSideTeam(person("a"),person("a"),match)).toBe(true);
  });
  it("低风险简称仍须协调，其他复核人不能代原主办确认，换主办后不得沿用", async()=>{
    const {state,previous,gate,row}=fixture();
    const item=await row();
    expect(item.note).toContain("所内业务冲突预警");
    expect(allowedAction(item,"admin",true,[])).toBeNull();
    expect(allowedAction(item,"original",false,[])).toBe("OWNER");
    await expect(gate()).rejects.toThrow("尚未放行");
    state.decisions.push({action:"AGREE",actor:"original",scope:item.scope,note:"原业务核对",at:"now"});
    await expect(gate()).resolves.toBeUndefined();
    previous.id="replacement";
    await expect(gate()).rejects.toThrow("尚未放行");
  });
  it("原主办异议后须由无关复核人裁决，拒绝不放行，同意后放行",async()=>{
    const {state,gate,row}=fixture();
    const {scope}=await row();
    state.decisions.push({scope,action:"DISPUTE",actor:"original",at:"now",note:"异议"});
    const item=await row();
    expect(allowedAction(item,"original",true,[])).toBeNull();
    expect(allowedAction(item,"new",true,["new"])).toBeNull();
    expect(allowedAction(item,"other",false,[])).toBeNull();
    expect(allowedAction(item,"reviewer",true,[])).toBe("REVIEW");
    await expect(gate()).rejects.toThrow("尚未放行");
    state.decisions.push({scope,action:"DENY",actor:"reviewer",at:"now",note:"拒绝"});
    await expect(gate()).rejects.toThrow("尚未放行");
    state.decisions[1].action="ALLOW";
    await expect(gate()).resolves.toBeUndefined();
  });
  it("同队例外随调岗变化，停用原主办转复核",async()=>{
    const {previous,gate,row}=fixture();
    previous.teamMemberships.push({teamId:"team"});
    await expect(gate()).resolves.toBeUndefined();
    previous.teamMemberships=[];
    await expect(gate()).rejects.toThrow("尚未放行");
    previous.active=false;
    expect((await row()).status).toBe("REVIEW");
  });
});

it("独立律师按一人一队处理，即使仍有相同的旧团队成员记录",()=>{
  const lawyer={...person("a","t"),role:"INDEPENDENT_LAWYER"};
  expect(sameSideTeam(lawyer,person("b","t"),match)).toBe(false);
  expect(sameSideTeam(person("b","t"),lawyer,match)).toBe(false);
  expect(sameSideTeam(lawyer,lawyer,match)).toBe(true);
  expect(sameSideTeam(lawyer,lawyer,{...match,proposed:"OPPOSING_PARTY"})).toBe(false);
});

it("旧检索跨过回溯期，待办及确认要求同步解除；仍在聘的常法继续协调",async()=>{
  const {history,gate,row}=fixture();
  const ago=(days:number)=>new Date(Date.now()-days*86400000);
  history.status="CLOSED";
  history.closedAt=ago(364);
  await expect(gate()).rejects.toThrow("尚未放行");
  history.closedAt=ago(365);
  expect(await row()).toBeUndefined();
  await expect(gate()).resolves.toBeUndefined();
  history.status="ARCHIVED";
  history.archivedAt=ago(10);
  await expect(gate()).resolves.toBeUndefined();
  history.closedAt=null;
  history.archivedAt=ago(400);
  await expect(gate()).resolves.toBeUndefined();
  history.category="LEGAL_COUNSEL";
  history.serviceEnd=ago(-30);
  await expect(gate()).rejects.toThrow("尚未放行");
  history.serviceEnd=ago(100);
  await expect(gate()).resolves.toBeUndefined();
  history.status="IN_PROGRESS";
  await expect(gate()).rejects.toThrow("尚未放行");
});

it("兼任团队负责人的独立律师只与本人负责的团队按同队处理",()=>{
  const leader={...person("a"),role:"INDEPENDENT_LAWYER",teamMemberships:[
    {teamId:"t",team:{leaderId:"a"}},{teamId:"other",team:{leaderId:"b"}}
  ]};
  expect(sameSideTeam(leader,person("c","t"),match)).toBe(true);
  expect(sameSideTeam(person("c","t"),leader,match)).toBe(true);
  expect(sameSideTeam(leader,person("b","other"),match)).toBe(false);
  expect(sameSideTeam(leader,person("c","t"),{...match,previous:"OPPOSING_PARTY"})).toBe(false);
});
