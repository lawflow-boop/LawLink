// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useInvoiceContext } from "@/components/approvals/invoice-context";

const { load, upload } = vi.hoisted(()=>({ load:vi.fn(), upload:vi.fn() }));
vi.mock("@/server/finance/actions",()=>({getMatterInvoiceContext:load}));
vi.mock("@/server/documents/actions",()=>({uploadDocument:upload}));

it("忽略前案迟到的响应，换客户清空专票信息，失败重试复用同案附件",async()=>{
  let resolveOld!: (value:unknown)=>void;
  load.mockReturnValueOnce(new Promise(resolve=>{resolveOld=resolve})).mockResolvedValueOnce({clientOptions:[
    {id:"org",name:"机构",taxNo:"TAX",address:"地址",phone:"电话"},
    {id:"person",name:"个人"}
  ]});
  const {result,rerender} = renderHook((id:string)=>useInvoiceContext(true,id),{initialProps:"old"});
  rerender("current");
  await waitFor(()=>expect(result.current.clientOptions).toHaveLength(2));
  act(()=>result.current.pickClient("org"));
  act(()=>{
    result.current.setBuyerBank("开户行");
    result.current.setBuyerBankAccount("123");
  });
  expect(result.current.buyerTaxNo).toBe("TAX");
  await act(async()=>resolveOld({clientOptions:[{id:"other",name:"前案客户"}]}));
  expect(result.current.buyerName).toBe("机构");
  act(()=>result.current.pickClient("person"));
  expect(result.current).toMatchObject({buyerName:"个人",buyerTaxNo:"",buyerAddress:"",buyerPhone:"",buyerBank:"",buyerBankAccount:""});
  act(()=>result.current.setEvidenceFiles([new File(["x"],"合同.pdf")]));
  upload.mockResolvedValue({id:"document"});
  expect(await result.current.collectEvidence()).toEqual(["document"]);
  expect(await result.current.collectEvidence()).toEqual(["document"]);
  expect(upload).toHaveBeenCalledTimes(1);
  rerender("");
  expect(result.current.hasEvidence).toBe(false);
  expect(result.current.buyerName).toBe("");
});
