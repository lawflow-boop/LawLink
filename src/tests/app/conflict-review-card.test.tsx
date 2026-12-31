import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { refresh, toast, runMatterReview, decideMatterReview, approveConflictWaiver, markNotSameSubject, uploadDocument } = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  runMatterReview: vi.fn(),
  decideMatterReview: vi.fn(),
  approveConflictWaiver: vi.fn(),
  markNotSameSubject: vi.fn(),
  uploadDocument: vi.fn()
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/server/conflicts/matter-actions", () => ({ runMatterReview, decideMatterReview }));
vi.mock("@/server/conflicts/actions", () => ({ approveConflictWaiver, markNotSameSubject }));
vi.mock("@/server/documents/actions", () => ({ uploadDocument }));

import { MatterConflictReview } from "@/app/(app)/matters/[id]/_components/conflict-review";

type ReviewData = Parameters<typeof MatterConflictReview>[0]["data"];

type CheckRow = NonNullable<ReviewData>["checks"][number];
function check(overrides: Partial<CheckRow> = {}): CheckRow {
  return {
    id: "ccheck0001", checkedAt: new Date("2026-12-24T02:00:00Z"), conclusion: "DIFFERENT", note: "承接收案审批已复核", decidedBy: "审批人",
    decidedAt: new Date("2026-12-24T02:00:00Z"), current: true, clientOwnershipNotes: [], firmMemberNotes: [], hasHighRisk: true, waivers: [],
    waiverSatisfied: false,
    pendingHits: [{ id: "h1", matchedName: "甲", reason: "历史案件当事人命中", severity: "BLOCKING", identityConfirmed: false }],
    hits: [{ id: "h1", reason: "历史案件当事人命中", matchedName: "甲", matchedValue: "甲", severity: "BLOCKING" }],
    coordinationPending: false,
    ...overrides
  };
}

const data = (overrides: Partial<NonNullable<ReviewData>> = {}): ReviewData => ({
  needsReview: false,
  waiverGate: false,
  checks: [check()],
  ...overrides
}) as NonNullable<ReviewData>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("案件动态冲突复核卡", () => {
  it("风险上升只允许重新检索，不能沿用旧结果签核或作结论", () => {
    render(<MatterConflictReview matterId="m1" data={data({needsReview:true, changedRisk:true, subjectNames:["共同客户"]})} canWrite canWaive documents={[]} />);
    expect(screen.getByText(/本次核对主体 · 共同客户/)).toBeInTheDocument();
    expect(screen.getByRole("button", {name:"按当前主体重新检索"})).toBeEnabled();
    expect(screen.queryByLabelText("冲突复核理由")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", {name:"签核豁免"})).not.toBeInTheDocument();
  });

  it("复核通过且豁免有效时不渲染", () => {
    const { container } = render(<MatterConflictReview matterId="m1" data={data()} canWrite canWaive documents={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("结论已通过但豁免失效：卡片可见并显示待放行复核，不出现重新检索与结论按钮", () => {
    render(<MatterConflictReview matterId="m1" data={data({ waiverGate: true })} canWrite canWaive documents={[]} />);
    expect(screen.getByLabelText("利益冲突复核")).toBeInTheDocument();
    expect(screen.getByText("待放行复核")).toBeInTheDocument();
    expect(screen.getByLabelText("利益冲突放行豁免")).toBeInTheDocument();
    expect(screen.getByText("需放行复核")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "认定「甲」为非同一主体" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "按当前主体重新检索" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("冲突复核理由")).not.toBeInTheDocument();
  });

  it("待复核且最新检索已不是当前主体：先重新检索，不显示对旧记录的豁免签核", () => {
    render(<MatterConflictReview matterId="m1" data={data({ needsReview: true, checks: [check({ current: false, conclusion: "PENDING" })] })} canWrite canWaive documents={[]} />);
    expect(screen.getByRole("button", { name: "按当前主体重新检索" })).toBeInTheDocument();
    expect(screen.queryByLabelText("利益冲突放行豁免")).not.toBeInTheDocument();
  });

  it("复核资格不自动授予材料上传权", () => {
    render(<MatterConflictReview matterId="m1" data={data({ waiverGate: true })} canWrite canWaive canUpload={false} documents={[]} />);
    expect(screen.queryByRole("button", { name: /上传附件/ })).toBeNull();
    expect(screen.getByRole("button", { name: "签核豁免" })).toBeInTheDocument();
  });

  it("待复核且最新检索为当前主体且有高风险命中：显示豁免面板（可上传附件）与结论录入", () => {
    render(<MatterConflictReview matterId="m1" data={data({ needsReview: true, checks: [check({ conclusion: "PENDING" })] })} canWrite canWaive canUpload documents={[]} />);
    expect(screen.getByLabelText("利益冲突放行豁免")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /上传附件/ })).toBeInTheDocument();
    expect(screen.getByLabelText("冲突复核理由")).toBeInTheDocument();
  });

  it("承办人本人（被指定的复核人）：显示不能自签的说明，不出签核表单", () => {
    const reason = "你是本案承办人，不能自行签核利益冲突放行；请由律所其他指定的冲突放行复核人处理。";
    render(<MatterConflictReview matterId="m1" data={data({ waiverGate: true })} canWrite canWaive={false} cannotSignReason={reason} documents={[]} />);
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "签核豁免" })).not.toBeInTheDocument();
  });

  it("超级管理员承办人：提示自签留痕，仍出签核表单", () => {
    render(<MatterConflictReview matterId="m1" data={data({ waiverGate: true })} canWrite canWaive selfSign documents={[]} />);
    expect(screen.getByText(/超级管理员可自行签核，本次签核将记为「自签」留痕/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "签核豁免" })).toBeInTheDocument();
  });

  it("无高风险命中时不显示豁免面板", () => {
    render(<MatterConflictReview matterId="m1" data={data({ needsReview: true, checks: [check({ conclusion: "PENDING", hasHighRisk: false, hits: [], pendingHits: [], waiverSatisfied: true })] })} canWrite canWaive documents={[]} />);
    expect(screen.queryByLabelText("利益冲突放行豁免")).not.toBeInTheDocument();
  });
});
