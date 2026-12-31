// @vitest-environment node
import {expect,it,vi} from "vitest";
import {PDFDocument} from "pdf-lib";
import {archivePages,buildArchiveCatalog} from "@/server/archive/catalog";
import {sha256} from "@/lib/storage/crypto";
const {findMany,readFile,allowed}=vi.hoisted(()=>({findMany:vi.fn(),readFile:vi.fn(),allowed:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{document:{findMany}}}));
vi.mock("@/lib/storage",()=>({storage:{readFile}}));
vi.mock("@/lib/approvals/documents",()=>({canReadDocument:allowed}));
const input={matterId:"m",userId:"u",category:"NON_LITIGATION" as const,assignments:{legal_opinion:["a"]},order:["a"],policyHash:"h",policyVersion:"1"};
const bytes=Buffer.from("测试内容");
const doc={id:"a",matterId:"m",name:"法律意见",mimeType:"text/plain",sha256:sha256(bytes),isLatest:true,category:"PLEADING",createdAt:new Date(),version:1};
it("PDF 本地计数，损坏、非 PDF 均留待核",async()=>{
  const pdf=await PDFDocument.create();pdf.addPage();pdf.addPage();
  expect(await archivePages(Buffer.from(await pdf.save()),"application/pdf")).toBe(2);
  expect(await archivePages(bytes,"application/pdf")).toBeNull();
  expect(await archivePages(bytes,"text/plain")).toBeNull();
});
it("越权、缺失、原件变化均拒绝预览",async()=>{
  findMany.mockResolvedValueOnce([]).mockResolvedValue([doc]);
  await expect(buildArchiveCatalog(input)).rejects.toThrow("不存在");
  allowed.mockResolvedValueOnce(false).mockResolvedValue(true);
  await expect(buildArchiveCatalog(input)).rejects.toThrow("无权");
  expect(readFile).not.toHaveBeenCalled();
  readFile.mockResolvedValueOnce(Buffer.from("changed"));
  await expect(buildArchiveCatalog(input)).rejects.toThrow("不一致");
});
it("预览和提交使用相同算法，变更版本、制度或次序使原预览失效",async()=>{
  const b={...doc,id:"b",sha256:sha256(Buffer.from("b")),path:"b"};
  allowed.mockResolvedValue(true);findMany.mockResolvedValue([doc,b]);
  readFile.mockImplementation(async path=>path==="b"?Buffer.from("b"):bytes);
  const selection={...input,assignments:{legal_opinion:["a","b"]},order:["a","b"]};
  const {rows,fingerprint}=await buildArchiveCatalog(selection);
  expect(rows[0]).toMatchObject({seq:1,pages:"待核",categoryCN:"法律意见及调研报告"});
  expect((await buildArchiveCatalog(selection)).fingerprint).toBe(fingerprint);
  expect((await buildArchiveCatalog({...selection,order:["b","a"]})).fingerprint).not.toBe(fingerprint);
  expect((await buildArchiveCatalog({...selection,policyVersion:"2"})).fingerprint).not.toBe(fingerprint);
  findMany.mockResolvedValueOnce([{...doc,version:2},b]);
  expect((await buildArchiveCatalog(selection)).fingerprint).not.toBe(fingerprint);
  findMany.mockResolvedValueOnce([doc,{...doc,id:"b"}]);
  await expect(buildArchiveCatalog(selection)).rejects.toThrow("相同");
});
