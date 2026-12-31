import { expect, it, vi } from "vitest";
import { activeTailOwners, candidatesForMatter } from "@/server/archive/tail-owners";
it("按在岗账号取候选，排除无人任职的权限和无财务查看权人员", async () => {
  const tail={permissionKey:"finance.tail",scope:"ALL"};
  const people=[
    {id:"a",name:"甲",role:"FINANCE"},
    {id:"b",name:"乙",role:"CUSTOM",roleDefinition:{permissions:[tail]}},
    {id:"c",name:"丙",role:"CUSTOM",roleDefinition:{permissions:[tail,{permissionKey:"finance.read",scope:"OWN"}]}}
  ];
  const findMany=vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(people);
  const db={user:{findMany}} as never;
  expect(await activeTailOwners(db)).toEqual([]);
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({active:true})}));
  const owners=await activeTailOwners(db);
  expect(owners.map(r=>r.id)).toEqual(["a","c"]);
  const matter={ownerId:"x",members:[{userId:"c"}],teamAccessRestricted:false};
  expect(candidatesForMatter(owners,matter).map(r=>r.id)).toEqual(["a","c"]);
  expect(candidatesForMatter(owners,{...matter,members:[]})).toEqual([{id:"a",name:"甲"}]);
  expect(candidatesForMatter(owners,{...matter,teamAccessRestricted:true})).toEqual([{id:"c",name:"丙"}]);
});
