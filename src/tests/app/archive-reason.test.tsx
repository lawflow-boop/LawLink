import {vi,it,expect} from "vitest";
import {render,screen} from "@testing-library/react";
import {ArchiveWizardDialog} from "@/app/(app)/matters/[id]/_components/archive-wizard";
import {getChecklist} from "@/lib/archive/checklists";

const {getData}=vi.hoisted(()=>({getData:vi.fn()}));
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
vi.mock("@/server/archive/actions",()=>({getArchivePrepData:getData,archiveMatter:vi.fn()}));
vi.mock("@/server/documents/actions",()=>({uploadDocument:vi.fn()}));
const data={matter:{status:"CLOSED",closedAt:new Date("2026-12-01")},assignments:{},policy:{configured:true},availableDocuments:[],existingSummary:"服务已完成"};

it.each(["LEGAL_COUNSEL","NON_LITIGATION","LITIGATION"] as const)("首次归档 %s 不能预填判决",async kind=>{
  getData.mockResolvedValue({...data,checklist:getChecklist(kind)});
  render(<ArchiveWizardDialog open onOpenChange={vi.fn()} matterId="m1"/>);
  expect(await screen.findByLabelText("结案方式 *")).toHaveTextContent("请选择结案方式");
  expect(screen.getByDisplayValue("服务已完成")).toBeTruthy();
  expect(screen.getByText("预览卷宗目录").closest("button")).toBeDisabled();
});
it.each([["WITHDRAWAL","撤诉"],[null,"调解"]])("退回和补充归档保留先前选择 %s",async(reason,label)=>{
  getData.mockResolvedValue({...data,checklist:getChecklist("LITIGATION"),matter:{status:"ARCHIVED"},
    previousClosedReason:"MEDIATION",revision:reason?{closedReason:reason}:null});
  render(<ArchiveWizardDialog open onOpenChange={vi.fn()} matterId="m1"/>);
  expect(await screen.findByLabelText("结案方式 *")).toHaveTextContent(label!);
});
