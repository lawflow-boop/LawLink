import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { refresh, toast, approveConflictWaiver, markNotSameSubject, uploadDocument } = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  approveConflictWaiver: vi.fn(),
  markNotSameSubject: vi.fn(),
  uploadDocument: vi.fn()
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/server/conflicts/actions", () => ({ approveConflictWaiver, markNotSameSubject }));
vi.mock("@/server/documents/actions", () => ({ uploadDocument }));

import { ConflictWaiverPanel, type ConflictPendingHit, type ConflictWaiverView } from "@/components/conflict-waiver-panel";

const DOC = { id: "cdoc000001", name: "当事人知情同意书.pdf" };
const validWaiver: ConflictWaiverView = { id: "w1", kind: "WAIVER", approverName: "张复核人", documentName: DOC.name, matchedName: null, reason: "已披露并取得书面同意", createdAt: new Date("2026-12-24T01:00:00Z"), valid: true, invalidReason: null };
const invalidWaiver: ConflictWaiverView = { ...validWaiver, id: "w2", approverName: "李复核人", valid: false, invalidReason: "书面豁免附件已删除" };
const validDecision: ConflictWaiverView = { id: "w3", kind: "NOT_SAME_SUBJECT", approverName: "王复核人", documentName: null, matchedName: "甲公司", reason: "双方证件号不同", createdAt: new Date("2026-12-24T01:30:00Z"), valid: true, invalidReason: null };
const nameHit: ConflictPendingHit = { id: "chit000001", matchedName: "甲公司", reason: "与历史案件对方当事人同名", severity: "HIGH", identityConfirmed: false };
const nameHit2: ConflictPendingHit = { id: "chit000002", matchedName: "乙公司", reason: "与历史案件对方当事人同名", severity: "BLOCKING", identityConfirmed: false };
const idHit: ConflictPendingHit = { id: "chit000003", matchedName: "丙公司", reason: "统一社会信用代码一致", severity: "BLOCKING", identityConfirmed: true };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("冲突放行复核面板", () => {
  it("无高风险命中时不渲染", () => {
    const { container } = render(<ConflictWaiverPanel checkId="c1" highRisk={false} waivers={[]} canWaive documents={[DOC]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("无复核记录时提示需放行复核；收案阶段提供上传入口", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[]} pendingHits={[nameHit]} uploadTarget={{ intakeId: "cintake001" }} />);
    expect(screen.getByText("需放行复核")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /上传附件/ })).toBeInTheDocument();
    expect(screen.queryByText(/本案尚无已上传材料/)).not.toBeInTheDocument();
  });

  it("逐份标注有效性：有效豁免放行，失效记录给出原因", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[validWaiver, invalidWaiver]} canWaive documents={[DOC]} pendingHits={[]} satisfied />);
    expect(screen.getByText("高风险命中已全部处理（有效书面豁免 1 份 · 有效非同一主体认定 0 项）")).toBeInTheDocument();
    expect(screen.getByText(/已失效：书面豁免附件已删除/)).toBeInTheDocument();
  });

  it("全部失效时提示仍未处理；无资格者看到联系指定复核人的指引", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[invalidWaiver]} canWaive={false} documents={[DOC]} pendingHits={[nameHit]} />);
    expect(screen.getByText("已有复核记录 1 份，仍有 1 条高风险命中未处理")).toBeInTheDocument();
    expect(screen.getByText(/你无冲突放行复核资格。请联系系统管理员或律所指定的冲突放行复核人处理/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "签核豁免" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /认定为非同一主体/ })).not.toBeInTheDocument();
  });

  it("承办人本人（被指定的复核人）看到不能自签的说明，不出签核表单", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive={false} cannotSignReason="你是本案承办人，不能自行签核利益冲突放行；请由律所其他指定的冲突放行复核人处理。" documents={[DOC]} pendingHits={[nameHit]} />);
    expect(screen.getByText(/你是本案承办人，不能自行签核利益冲突放行/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "签核豁免" })).not.toBeInTheDocument();
  });

  it("超级管理员承办人：提示本次签核记为自签，仍可签核", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive selfSign documents={[DOC]} pendingHits={[nameHit]} />);
    expect(screen.getByText(/你是本案承办人。超级管理员可自行签核，本次签核将记为「自签」留痕。/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "签核豁免" })).toBeInTheDocument();
    expect(screen.queryByText(/不能自行签核利益冲突放行/)).not.toBeInTheDocument();
  });

  it("未选附件就签核：只提示，不调用签核动作", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} />);
    fireEvent.click(screen.getByRole("button", { name: "签核豁免" }));
    expect(toast.warning).toHaveBeenCalled();
    expect(approveConflictWaiver).not.toHaveBeenCalled();
  });

  it("选择附件并填写理由后签核，传入本次检索记录与附件", async () => {
    approveConflictWaiver.mockResolvedValue({ ok: true, waiverId: "w-new" });
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} />);
    const docTrigger = screen.getByLabelText("选择书面豁免附件");
    fireEvent.keyDown(docTrigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: DOC.name }));
    fireEvent.change(screen.getByLabelText("豁免理由"), { target: { value: "已披露并取得书面知情同意" } });
    fireEvent.click(screen.getByRole("button", { name: "签核豁免" }));
    await waitFor(() => expect(approveConflictWaiver).toHaveBeenCalledWith({ checkId: "c1", documentId: DOC.id, reason: "已披露并取得书面知情同意" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("经办人可以交付同意书，但不能代复核人签核或认定", async () => {
    uploadDocument.mockResolvedValue({ ok: true, id: "cdoc000002" });
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive={false}
      documents={[]} pendingHits={[nameHit]} uploadTarget={{ intakeId: "cintake001" }} />);
    expect(screen.queryByRole("button", { name: "签核豁免" })).toBeNull();
    expect(screen.queryByRole("button", { name: /认定为非同一主体/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("选择要上传的书面豁免附件"), {
      target: { files: [new File(["合成材料"], "同意书.pdf")] }
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(uploadDocument.mock.calls[0][0].get("intakeId")).toBe("cintake001");
    expect(approveConflictWaiver).not.toHaveBeenCalled();
    expect(markNotSameSubject).not.toHaveBeenCalled();
  });

  it("面板内上传附件归属本收案，上传后自动选中并刷新", async () => {
    uploadDocument.mockResolvedValue({ ok: true, id: "cdoc000002" });
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[]} uploadTarget={{ intakeId: "cintake001" }} />);
    const input = screen.getByLabelText("选择要上传的书面豁免附件");
    const file = new File(["同意书"], "知情同意书.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(uploadDocument).toHaveBeenCalledTimes(1));
    const fd = uploadDocument.mock.calls[0][0] as FormData;
    expect(fd.get("intakeId")).toBe("cintake001");
    expect(fd.get("name")).toBe("知情同意书.pdf");
    expect(fd.get("encrypted")).toBe("true");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("上传失败时提示失败，不选中任何附件", async () => {
    uploadDocument.mockRejectedValue(new Error("无权向该收案上传材料"));
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[]} uploadTarget={{ matterId: "cmatter001" }} />);
    fireEvent.change(screen.getByLabelText("选择要上传的书面豁免附件"), { target: { files: [new File(["x"], "x.pdf")] } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("非同一主体认定", () => {
  it("仅名称命中可逐条认定；证件一致的命中只能书面豁免", async () => {
    markNotSameSubject.mockResolvedValue({ ok: true, count: 1 });
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} pendingHits={[nameHit, idHit]} />);
    expect(screen.getByText(/仅名称命中：可核验身份后认定/)).toBeInTheDocument();
    expect(screen.getByText(/证件 \/ 信用代码一致，身份已确认：须书面豁免/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "认定「丙公司」为非同一主体" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("非同一主体认定依据"), { target: { value: "双方证件号不同，经核对非同一主体" } });
    fireEvent.click(screen.getByRole("button", { name: "认定「甲公司」为非同一主体" }));
    await waitFor(() => expect(markNotSameSubject).toHaveBeenCalledWith({ checkId: "c1", hitIds: ["chit000001"], reason: "双方证件号不同，经核对非同一主体" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("多条同名命中可一次全部认定", async () => {
    markNotSameSubject.mockResolvedValue({ ok: true, count: 2 });
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} pendingHits={[nameHit, nameHit2, idHit]} />);
    fireEvent.change(screen.getByLabelText("非同一主体认定依据"), { target: { value: "均经核对为同名不同主体" } });
    fireEvent.click(screen.getByRole("button", { name: /同名命中全部认定为非同一主体（2 条）/ }));
    await waitFor(() => expect(markNotSameSubject).toHaveBeenCalledWith({ checkId: "c1", hitIds: ["chit000001", "chit000002"], reason: "均经核对为同名不同主体" }));
  });

  it("未填认定依据：只提示，不调用认定动作", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} pendingHits={[nameHit]} />);
    fireEvent.click(screen.getByRole("button", { name: "认定「甲公司」为非同一主体" }));
    expect(toast.warning).toHaveBeenCalled();
    expect(markNotSameSubject).not.toHaveBeenCalled();
  });

  it("排除声明逐条确认，不能替另一条认定或批量认定勾选", () => {
    const hit = { ...nameHit, waiverPolicy: "CONDITIONAL_VERIFY" as const };
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]}
      pendingHits={[hit, { ...hit, id: "h2", matchedName: "乙公司" }]} />);
    fireEvent.click(screen.getByLabelText(/已核对排除「甲公司」/));
    const other = screen.getByLabelText(/已核对排除「乙公司」/) as HTMLInputElement;
    const batch = screen.getByRole("button", { name: /同名命中全部认定/ }) as HTMLButtonElement;
    expect(other.checked).toBe(false);
    expect(batch.disabled).toBe(true);
    fireEvent.click(other);
    expect(batch.disabled).toBe(false);
  });

  it("疑似同案命中须先勾选排除法定绝对禁止情形声明，才可认定为非同一主体", async () => {
    markNotSameSubject.mockResolvedValue({ ok: true, count: 1 });
    const conditionalHit: ConflictPendingHit = { ...nameHit, waiverPolicy: "CONDITIONAL_VERIFY" };
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} pendingHits={[conditionalHit]} />);
    fireEvent.change(screen.getByLabelText("非同一主体认定依据"), { target: { value: "核对案号不同，非同一案件" } });
    const btn = screen.getByRole("button", { name: "认定「甲公司」为非同一主体" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("已核对排除「甲公司」同案/关联犯罪法定绝对禁止情形"));
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() =>
      expect(markNotSameSubject).toHaveBeenCalledWith({
        checkId: "c1",
        hitIds: ["chit000001"],
        reason: "核对案号不同，非同一案件",
        verifiedSeparateMatter: true
      })
    );
  });

  it("全部命中已处理时显示认定记录，不出认定表单", () => {
    render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[validDecision]} canWaive documents={[DOC]} pendingHits={[]} satisfied />);
    expect(screen.getByText("高风险命中已全部处理（有效书面豁免 0 份 · 有效非同一主体认定 1 项）")).toBeInTheDocument();
    expect(screen.getByText(/认定「甲公司」为非同一主体/)).toBeInTheDocument();
    expect(screen.queryByLabelText("非同一主体认定依据")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "签核豁免" })).not.toBeInTheDocument();
  });

  it("待复核队列提供脱敏证件时展示双方证件；未提供时不展示", () => {
    const { rerender } = render(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} pendingHits={[{ ...nameHit, queryIdMasked: "1101********1234", targetIdMasked: "3101********5678" }, { ...nameHit2, queryIdMasked: null, targetIdMasked: null }]} />);
    expect(screen.getByText("检索方证件 1101********1234 · 命中方证件 3101********5678")).toBeInTheDocument();
    expect(screen.getByText("检索方证件 未登记 · 命中方证件 未登记")).toBeInTheDocument();
    rerender(<ConflictWaiverPanel checkId="c1" highRisk waivers={[]} canWaive documents={[DOC]} pendingHits={[nameHit]} />);
    expect(screen.queryByText(/检索方证件/)).not.toBeInTheDocument();
  });
});
