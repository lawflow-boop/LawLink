import {describe,expect,it} from "vitest";
import { getChecklist } from "@/lib/archive/checklists";
import { orderedSelection, archiveCategory } from "@/lib/archive/catalog";
import { archiveMatches,fileWarnings,taggedAssignments,type ArchiveFile } from "@/lib/archive/matching";

const file = (id:string, overrides:Partial<ArchiveFile>={}): ArchiveFile=>({
  id,name:"委托代理合同",category:"CONTRACT",folderName:null,mimeType:"application/pdf",size:100,
  version:1,isLatest:true,sha256:id,familyId:id,archiveChecklistItemId:null,source:"收案",
  procedure:null,stampedType:null,fromIntake:false,closingProof:false,inOriginal:false,unsafeDraft:false,...overrides
});
const civil=getChecklist("LITIGATION");
const non=getChecklist("NON_LITIGATION");

describe("归档匹配依据",()=>{
  it("签章回填和收案合同优先于名称相符，均须手工确认",()=>{
    const files=[file("name"),file("intake",{fromIntake:true}),file("stamp",{name:"扫描件",stampedType:"委托代理合同"})];
    expect(archiveMatches(civil,files).retainer_contract.map(x=>x.file.id)).toEqual(["stamp","intake","name"]);
    expect(taggedAssignments(civil,files)).toEqual({});
  });
  it("不把解除、草稿或待盖章文件匹配为委托合同",()=>{
    expect(archiveMatches(civil,[
      file("end",{name:"解除委托代理合同"}),file("draft",{name:"委托代理合同初稿"}),
      file("pending",{unsafeDraft:true}),file("proof",{closingProof:true,name:"项目完成证明"})
    ]).retainer_contract).toEqual([]);
  });
  it("旧版、原卷文件和不属于本清单的标记不自动入卷",()=>{
    const tag={archiveChecklistItemId:"retainer_contract"};
    expect(taggedAssignments(civil,[
      file("old",{...tag,isLatest:false}),file("original",{...tag,inOriginal:true}),
      file("other",{archiveChecklistItemId:"counsel_contract"}),file("ok",tag)
    ])).toEqual({retainer_contract:["ok"]});
  });
  it("同内容只推荐一次，同名不同内容可分别选择",()=>{
    const files=[file("a"),file("b",{sha256:"a"}),file("c")];
    expect(archiveMatches(non,files).retainer_contract.map(x=>x.file.id)).toEqual(["a","c"]);
    expect(fileWarnings(files).get("a")).toMatch(/相同副本.*同名不同内容/);
  });
  it("同族版本保留但只推荐最新版，结案证明按文件类别判断",()=>{
    const versions=[file("old",{familyId:"x",isLatest:false}),file("new",{familyId:"x",version:2})];
    expect(archiveMatches(civil,versions).retainer_contract.map(x=>x.file.id)).toEqual(["new"]);
    expect(fileWarnings(versions).get("old")).toContain("历史版本");
    expect(archiveMatches(civil,[file("p",{name:"扫描件",category:"JUDGMENT",closingProof:true})]).judgment[0].reason).toContain("结案");
  });
  it("法律顾问不将单份意见当作整期汇总",()=>{
    const matches=archiveMatches(getChecklist("LEGAL_COUNSEL"),[file("a",{name:"法律意见书"}),file("b",{name:"年度法律意见汇总"})]);
    expect(matches.legal_opinions_compendium.map(x=>x.file.id)).toEqual(["b"]);
  });
  it("按首次关联确定卷内分类，一份文件可以同时支撑多个项目",()=>{
    const {ids,itemIds}=orderedSelection(non,{legal_opinion:["a"],issued_documents:["a","b"]},["b","a"]);
    expect(ids).toEqual(["b","a"]);
    expect(itemIds.get("a")).toEqual(["legal_opinion","issued_documents"]);
    expect(archiveCategory(itemIds.get("a")![0])).toBe("法律意见及调研报告");
  });
  it.each([["多余",["a","b"]],["遗漏",[]],["重复",["a","a"]],["替换",["b"]]] as const)("拒绝顺序清单%s",(_,order)=>{
    expect(()=>orderedSelection(non,{legal_opinion:["a"]},[...order])).toThrow("不一致");
  });
});
