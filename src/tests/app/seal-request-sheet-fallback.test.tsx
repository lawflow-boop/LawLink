// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { getSealRequestFormConfigMock, createSealRequestMock, getApprovalDetailMock, approveDocumentMock, toastSuccessMock } = vi.hoisted(() => ({
  getSealRequestFormConfigMock: vi.fn(),
  createSealRequestMock: vi.fn(),
  getApprovalDetailMock: vi.fn(),
  approveDocumentMock: vi.fn(),
  toastSuccessMock: vi.fn()
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccessMock, error: vi.fn() }
}));
vi.mock("@/server/seals/actions", () => ({
  getSealRequestFormConfig: getSealRequestFormConfigMock,
  createSealRequest: createSealRequestMock,
  approveSealRequest: vi.fn(),
  rejectSealRequest: vi.fn(),
  stampSealRequest: vi.fn(),
  cancelSealRequest: vi.fn()
}));
vi.mock("@/server/approval-permissions/inbox", () => ({
  getApprovalDetail: getApprovalDetailMock
}));
vi.mock("@/server/documents/actions", () => ({
  approveDocument: approveDocumentMock,
  rejectDocument: vi.fn(),
  submitDocumentForReview: vi.fn()
}));
vi.mock("@/server/intakes/actions", () => ({
  convertIntakeToMatter: vi.fn(),
  declineIntake: vi.fn(),
  markIntakeNeedsRevision: vi.fn()
}));
vi.mock("@/server/archive/actions", () => ({
  approveArchiveRecord: vi.fn(),
  rejectArchiveRecord: vi.fn()
}));
vi.mock("@/server/invoices/actions", () => ({
  approveInvoiceRequest: vi.fn(),
  rejectInvoiceRequest: vi.fn()
}));
vi.mock("@/components/approvals/approval-chain-preview", () => ({
  ApprovalChainPreviewCard: () => <div data-testid="chain-preview" />
}));
vi.mock("@/components/matters/execution-termination-panel", () => ({
  ExecutionTerminationPanel: () => null
}));
vi.mock("@/app/(app)/approvals/approval-create-menu", () => ({
  ApprovalCreateMenu: () => null
}));
vi.mock("@/app/(app)/approvals/invoice-recognition", () => ({
  InvoiceRecognition: () => null
}));

import { SealRequestSheet } from "@/app/(app)/approvals/seals/_components/seal-request-sheet";
import { ApprovalInbox } from "@/app/(app)/approvals/approval-inbox";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("盲审 UI 回归：用章回退旧链弹窗与多步开票/文书工作台", () => {
  it("案件用印标题随 PDF 带入，保留手改标题，关闭后不沿用旧稿", async () => {
    getSealRequestFormConfigMock.mockResolvedValue({ unified: true, docTypes: [], purposes: [] });
    const sheet = (open: boolean) => <SealRequestSheet open={open} onOpenChange={vi.fn()}
      configs={[]} matters={[]} preset={{ matterId: "m1" }} />;
    const { rerender } = render(sheet(true));
    const choose = (name:string) => fireEvent.change(document.querySelector('input[type=file]')!, {
      target: { files: [new File(["pdf"], name, { type: "application/pdf" })] }
    });
    const title = await screen.findByLabelText("文件标题 *");
    choose("委托书.PDF");
    expect(title).toHaveValue("委托书");
    choose("修订委托书.pdf");
    expect(title).toHaveValue("修订委托书");
    fireEvent.change(title,{target:{value:"手填标题"}});
    choose("定稿.pdf");
    rerender(sheet(true));
    expect(title).toHaveValue("手填标题");
    rerender(sheet(false));
    rerender(sheet(true));
    expect(await screen.findByLabelText("文件标题 *")).toHaveValue("");
    expect(screen.queryByText("定稿.pdf")).toBeNull();
  });

  it("回归 1：关闭 SEAL_APPROVE 统一开关后，用章弹窗渲染旧用章事项与单章+同时加盖主任章并可提交", async () => {
    getSealRequestFormConfigMock.mockResolvedValue({
      unified: false,
      docTypes: [{ id: "sdt_1", name: "律师函", sortOrder: 10 }],
      purposes: [
        { id: "purp_contract", name: "委托合同用印", allowedSealTypes: ["OFFICIAL_SEAL", "LEGAL_REP_SEAL"] }
      ]
    });
    createSealRequestMock.mockResolvedValue({ ok: true, id: "seal_new", code: "SEAL-2026-0001" });

    render(
      <SealRequestSheet
        open={true}
        onOpenChange={vi.fn()}
        configs={[
          { type: "OFFICIAL_SEAL", label: "律所公章", approverRoles: [], enabled: true, requiresLegalRep: false },
          { type: "LEGAL_REP_SEAL", label: "主任章", approverRoles: [], enabled: true, requiresLegalRep: true }
        ] as never}
        matters={[]}
        preset={{ draftDocId: "doc_existing", documentTitle: "委托代理合同" }}
      />
    );

    await waitFor(() => expect(screen.getByText("用章事项 *")).toBeTruthy());
    expect(screen.queryByTestId("chain-preview")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "律师事务所公章" }));
    fireEvent.click(screen.getByLabelText(/同时加盖主任章/));

    const select = screen.getByLabelText("用章事项 *");
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "委托合同用印" }));
    fireEvent.change(screen.getByLabelText("本次用印说明 *"), { target: { value: "签章委托合同" } });

    fireEvent.click(screen.getByRole("button", { name: "提交申请" }));

    await waitFor(() => expect(createSealRequestMock).toHaveBeenCalledTimes(1));
    const fd = createSealRequestMock.mock.calls[0][0] as FormData;
    expect(fd.get("sealType")).toBe("OFFICIAL_SEAL");
    expect(fd.get("purposeConfigId")).toBe("purp_contract");
    expect(fd.get("alsoLegalRep")).toBe("true");
    expect(fd.get("sealDocTypeId")).toBeNull();
  });

  it("回归观察 5b（UI）：多步开票非终审步隐藏电子发票上传框与发票号输入", async () => {
    getApprovalDetailMock.mockResolvedValue({
      fields: [{ label: "金额（元）", value: "5000" }],
      timeline: {
        requestId: "req_inv",
        code: "APR-1",
        status: "PENDING",
        items: [{ id: "it1", action: "INVOICE_APPROVE", status: "PENDING" }],
        steps: [
          { id: "s1", stepOrder: 1, stage: "TEAM_LEADER", signMode: "SERIAL", status: "ACTIVE", skipReason: null, itemLabels: ["开票审批"], assignees: [{ userId: "u1", userName: "队长", status: "PENDING", note: null, decidedAt: null }] },
          { id: "s2", stepOrder: 2, stage: "FIRM", signMode: "OR", status: "WAITING", skipReason: null, itemLabels: ["开票审批"], assignees: [{ userId: "u2", userName: "财务", status: "PENDING", note: null, decidedAt: null }] }
        ]
      },
      intakeDetail: null,
      attachments: [],
      archiveReview: null,
      history: [],
      task: "approve",
      status: "PENDING",
      title: "开票申请 · ¥5,000",
      requester: "律师甲",
      submittedAt: new Date("2026-12-20T00:00:00Z"),
      sealType: null,
      canResubmit: false,
      canCancel: false,
      cancelRequiresReason: false
    });

    render(
      <ApprovalInbox
        data={{
          rows: [],
          counts: { waitingTwoDays: 0, pending: 1, processed: 0, mine: 0, all: 0 },
          canViewAll: false,
          total: 0,
          page: 1,
          pageSize: 20,
          query: { tab: "pending", page: 1 }
        }}
        initialSelection={{ id: "cinv000000000000000000001", action: "INVOICE_APPROVE" }}
      />
    );

    await waitFor(() => expect(screen.getByText(/当前尚有后续审批步骤/)).toBeTruthy());
    expect(screen.queryByPlaceholderText("发票号码")).toBeNull();
    expect(screen.queryByLabelText("电子发票（上传后记为已开具）")).toBeNull();
  });

  it("回归观察 5a（UI）：文书审批中间步（pendingNextStep=true）弹出流转至下一步提示", async () => {
    getApprovalDetailMock.mockResolvedValue({
      fields: [],
      timeline: null,
      intakeDetail: null,
      attachments: [],
      archiveReview: null,
      history: [],
      task: "approve",
      status: "PENDING",
      title: "起诉状.docx",
      requester: "律师甲",
      submittedAt: new Date("2026-12-20T00:00:00Z"),
      sealType: null,
      canResubmit: false,
      canCancel: false,
      cancelRequiresReason: false
    });
    approveDocumentMock.mockResolvedValue({ ok: true, pendingNextStep: true });

    render(
      <ApprovalInbox
        data={{
          rows: [],
          counts: { waitingTwoDays: 0, pending: 1, processed: 0, mine: 0, all: 0 },
          canViewAll: false,
          total: 0,
          page: 1,
          pageSize: 20,
          query: { tab: "pending", page: 1 }
        }}
        initialSelection={{ id: "cdoc000000000000000000001", action: "DOCUMENT_APPROVE" }}
      />
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "审批通过" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "审批通过" }));
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith("当前步骤已通过，已流转至下一步审批"));
  });
});
