// @vitest-environment node
import {it,vi,expect} from "vitest";
import { previewApprovalChain } from "@/server/approvals/route-actions";

const {db}=vi.hoisted(()=>({db:{
  approvalRoute:{findMany:vi.fn(async()=>[])},
  team:{findMany:async()=>[]}, teamMember:{findMany:async()=>[]},
  matter:{findUnique:async()=>null,findFirst:async()=>({id:"m",category:"CIVIL_COMMERCIAL"})},
  sealTypeConfig:{findUnique:vi.fn().mockResolvedValue({enabled:true})},
  systemSetting:{findUnique:async({where}:{where:{key:string}})=>where.key==="approval-self-confirm-list"
    ? {value:{items:[{action:"SEAL_APPROVE",categories:["CIVIL_COMMERCIAL"],sealTypes:["OFFICIAL_SEAL"]}]}} : null}
}}));
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("@/lib/auth/session",()=>({requireSession:async()=>({user:{id:"solo"}})}));
it("符合条件的单章不要求普通审批人，多章和未命中范围保留审批",async()=>{
  const input={action:"SEAL_APPROVE",matterId:"m",sealTypes:["OFFICIAL_SEAL"]} as const;
  expect(await previewApprovalChain({...input,sealTypes:["OFFICIAL_SEAL"]})).toMatchObject({ok:true,selfConfirmed:true,steps:[]});
  expect(db.approvalRoute.findMany).not.toHaveBeenCalled();
  expect(await previewApprovalChain({...input,sealTypes:["OFFICIAL_SEAL","CONTRACT_SEAL"]})).toMatchObject({ok:false});
  expect(await previewApprovalChain({...input,sealTypes:["CONTRACT_SEAL"]})).toMatchObject({ok:false});
  db.sealTypeConfig.findUnique.mockResolvedValueOnce({enabled:false});
  expect(await previewApprovalChain({...input,sealTypes:["OFFICIAL_SEAL"]})).toMatchObject({ok:false});
});
