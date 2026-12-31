// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";

import { MatterApprovals, type MatterApproval } from "@/app/(app)/matters/[id]/_components/matter-approvals";
import { ReadOnlyDossier } from "@/app/(app)/matters/[id]/_components/dossier-navigation";
import { FollowupLog } from "@/app/(app)/matters/[id]/_components/matter-followups";

vi.mock("@/components/matters/source-service-event-dialog", () => ({
  SourceServiceEventDialog: ({ target }: { target: { trackingNo: string } }) => <div data-testid="source-express">{target.trackingNo}</div>
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })
}));
vi.mock("@/components/layout/topbar-action", () => ({
  useTopbarAction: vi.fn()
}));
vi.mock("@/app/(app)/matters/[id]/_components/matter-archive", () => ({
  MatterArchive: ({ currentProcedure }: { currentProcedure: { id: string } | null }) => <div data-testid="matter-archive" data-proc={currentProcedure?.id ?? "none"} />,
  FeeTermsCard: () => null,
  TeamRailCard: () => <div data-testid="team-rail" />
}));
vi.mock("@/app/(app)/matters/[id]/_components/finance-panel", () => ({
  FinancePanel: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/approvals-panel", () => ({
  ApprovalsPanel: () => null,
  SealRequestButton: () => <button type="button">申请用印</button>
}));
vi.mock("@/app/(app)/matters/[id]/_components/service-events-panel", () => ({
  ServiceEventsPanel: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/matter-nodes", () => ({
  NextNodesCard: () => null,
  MatterNodesCard: ({ children, viewSwitch }: { children?: React.ReactNode; viewSwitch?: React.ReactNode }) => (
    <div data-testid="matter-nodes">{viewSwitch}{children}</div>
  )
}));
vi.mock("@/app/(app)/matters/[id]/_components/node-dialogs", () => ({
  AddTaskDialog: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/preservation-panel", () => ({
  PreservationPanel: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/matter-formalities", () => ({
  CaseFilesCard: () => null,
  ExpressCard: () => <section aria-label="快递收发" />,
  PreviewApprovals: () => <section aria-label="审批" />,
  MandateCard: () => null,
  UnifiedFormalitiesCard: () => <div data-testid="unified-formalities" />,
  UploadFileDialog: () => null,
  previewUrl: (f: { id: string }) => "/api/documents/" + f.id + "/download?inline=1"
}));
vi.mock("@/app/(app)/matters/[id]/_components/template-picker-dialog", () => ({
  TemplatePickerDialog: () => null
}));
vi.mock("@/server/procedures/actions", () => ({ deleteProcedure: vi.fn(), addDeadline: vi.fn() }));
vi.mock("@/server/deadline-rules/actions", () => ({ listDeadlineRulesForProcedure: vi.fn(async () => []) }));
vi.mock("@/server/ai/parse-summons", () => ({ parseSummons: vi.fn() }));
vi.mock("@/app/(app)/matters/[id]/_components/procedure-content", () => ({
  ImportantItemDialog: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/progress-dialog", () => ({
  ProgressDialog: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/procedure-forms", () => ({
  AddDeadlineDialog: ({ initialBasis }: { initialBasis: string }) => <div data-testid="basis">{initialBasis}</div>,
  AddHearingDialog: () => null,
  AddProcedureSheet: ({ open }: { open: boolean }) => (open ? <div data-testid="add-proc-sheet" /> : null)
}));
vi.mock("@/app/(app)/matters/[id]/_components/finance-forms", () => ({
  AddFeeEntrySheet: () => null,
  AddBillingSheet: () => null
}));
vi.mock("@/app/(app)/matters/[id]/_components/archive-wizard", () => ({
  ArchiveWizardDialog: ({ open }: { open: boolean }) => open ? <div>归档材料清单</div> : null
}));
vi.mock("@/app/(app)/matters/[id]/_components/team-editor-dialog", () => ({
  TeamEditorDialog: ({ open }: { open: boolean }) => (open ? <div data-testid="matter-editor" /> : null)
}));

vi.mock("@/server/matters/lifecycle", () => ({ closeMatter: vi.fn(), reopenMatter: vi.fn(), holdMatter: vi.fn() }));
vi.mock("@/server/documents/actions", () => ({ uploadDocument: vi.fn(async () => ({ id: "uploaded" })) }));
import { uploadDocument } from "@/server/documents/actions";
import { closeMatter } from "@/server/matters/lifecycle";
import { LifecycleActions } from "@/app/(app)/matters/[id]/_components/lifecycle-actions";
import { MatterDetailTabs } from "@/app/(app)/matters/[id]/_components/matter-detail-tabs";

afterEach(() => window.history.replaceState(null, "", "/"));

function makeBaseMatter(overrides: Record<string, unknown> = {}) {
  const now = new Date("2026-09-01T00:00:00.000Z");
  return {
    id: "m_opt_a",
    internalCode: "DEMO-WORKFLOW-10",
    firmCaseNo: "2026-行-010",
    title: "演示·临港智造协会不服市场监管行政处罚复议",
    category: "ADMINISTRATIVE",
    status: "IN_PROGRESS",
    ourStanding: "PLAINTIFF",
    claimAmount: 1200000,
    causeId: null,
    causeFreeText: "行政处罚复议",
    cause: null,
    intakeDate: now,
    serviceStart: null,
    serviceEnd: null,
    customValues: {},
    teamAccessRestricted: false,
    ownerId: "u1",
    owner: { id: "u1", name: "叶森", role: "INDEPENDENT_LAWYER" },
    primaryClient: { id: "c1", name: "演示·临港智造行业协会（虚构）", type: "OTHER", idNumber: null, contacts: [] },
    clientLinks: [],
    members: [],
    parties: [
      {
        id: "p1",
        matterId: "m_opt_a",
        intakeId: null,
        role: "CLIENT_PARTY",
        standing: "PLAINTIFF",
        ordinal: 0,
        name: "演示·临港智造行业协会（虚构）",
        partyType: "OTHER_ORG",
        idType: null,
        idNumber: null,
        phone: null,
        address: null,
        legalRep: null,
        contactName: null,
        enterpriseId: null,
        enterpriseSocialCode: null,
        enterpriseName: null,
        enterpriseBoundAt: null,
        notes: null,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "p2",
        matterId: "m_opt_a",
        intakeId: null,
        role: "OPPOSING_PARTY",
        standing: "DEFENDANT",
        ordinal: 1,
        name: "演示·某区市场监督管理局（虚构）",
        partyType: "OTHER_ORG",
        idType: null,
        idNumber: null,
        phone: null,
        address: null,
        legalRep: null,
        contactName: null,
        enterpriseId: null,
        enterpriseSocialCode: null,
        enterpriseName: null,
        enterpriseBoundAt: null,
        notes: null,
        createdAt: now,
        updatedAt: now
      }
    ],
    relatedEntities: [],
    intake: null,
    linksFrom: [],
    linksTo: [],
    timelineEvents: [],
    tasks: [],
    procedures: [
      {
        id: "proc_1",
        matterId: "m_opt_a",
        type: "FIRST_INSTANCE",
        customLabel: "一审",
        engagement: "ENGAGED",
        status: "CONCLUDED",
        order: 1,
        caseNumber: "（2026）沪0105民初1234号",
        handlingAgency: "上海市黄浦区人民法院",
        presidingJudge: "吴法官",
        presidingJudgeContact: null,
        judgeAssistant: null,
        judgeAssistantContact: null,
        acceptedAt: now,
        deadlines: [],
        hearings: [],
        procedureParties: []
      },
      {
        id: "proc_2",
        matterId: "m_opt_a",
        type: "ADMIN_RECONSIDERATION",
        customLabel: "行政复议",
        engagement: "ENGAGED",
        status: "IN_PROGRESS",
        order: 2,
        caseNumber: "沪府复〔2026〕89号",
        handlingAgency: "上海市人民政府（虚构）",
        presidingJudge: null,
        presidingJudgeContact: null,
        judgeAssistant: null,
        judgeAssistantContact: null,
        acceptedAt: now,
        deadlines: [],
        hearings: [],
        procedureParties: []
      }
    ],
    ...overrides
  };
}

const emptyFinance = {
  billings: [],
  entries: [],
  plans: [],
  stats: {
    outstanding: 0,
    allocated: 0,
    clientFunds: 0,
    contractAmount: 100000,
    receivable: 0,
    received: 0,
    pendingReceived: 0,
    refund: 0,
    cost: 0,
    commission: 0,
    invoiced: 0
  }
};

describe("案件详情页头部方案 A：白底卷宗卡 + 卡内程序切换底栏（不渲染左侧状态色条）", () => {
  it("返回财务区时保留程序，吸顶摘要不混入其他程序的期限和开庭", () => {
    const base = makeBaseMatter();
    const future = new Date(Date.now() + 86400000);
    const procedures = base.procedures.map((proc, index) => ({
      ...proc,
      deadlines: [{ id: "d" + index, title: proc.customLabel + "期限", dueAt: future, completed: false, confirmStatus: "PENDING" }],
      hearings: index ? [{ id: "h", startsAt: future, title: "复议听证" }] : []
    }));
    const page = <MatterDetailTabs matter={{ ...base, procedures } as never} finance={{ ...emptyFinance, ledgerReady: true }}
      userOptions={[]} documents={[]} folders={[]} templates={[]} colleagues={[]} currentUserRole="PRINCIPAL_LAWYER"
      canAssociateThisMatter canLeadThisMatter canOwnThisMatter sealContracts={[]} expresses={[]} latestArchive={null}
      customFieldDefs={[]} preservationCases={[]} notes={[]} />;
    const first = render(page);
    fireEvent.click(screen.getByRole("tab", { name: /一审/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "案内定位" }), { target: { value: "finance" } });
    expect(location.search).toContain("procedure=proc_1");
    expect(location.search).toContain("view=finance");
    first.unmount();
    const { container } = render(page);
    expect(screen.getByRole("tab", { name: /一审/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("link", { name: "登记实收" }).getAttribute("href")).toContain("procedure=proc_1&action=receipt");
    expect(screen.getByRole("link", { name: "对账分配" }).getAttribute("href")).not.toContain("action=receipt");
    const bar = container.querySelector(".fixed");
    expect(bar).toHaveTextContent("待核 · 一审期限");
    expect(bar).not.toHaveTextContent(/复议期限|开庭/);
    fireEvent.click(screen.getByRole("tab", { name: /行政复议/ }));
    expect(bar).toHaveTextContent("行政复议期限");
    expect(bar).toHaveTextContent("开庭");
    expect(bar).not.toHaveTextContent("一审期限");
  });

  it("只有案件维护权时隐藏程序增删，归档导出须单独授权", () => {
    const { unmount } = render(<MatterDetailTabs matter={makeBaseMatter() as never} finance={emptyFinance}
      userOptions={[]} documents={[]} folders={[]} templates={[]} colleagues={[]} currentUserRole="CUSTOM"
      rolePermissions={[{ permissionKey: "matters.write", scope: "OWN" }]}
      canAssociateThisMatter canLeadThisMatter canOwnThisMatter sealContracts={[]} expresses={[]} latestArchive={null}
      customFieldDefs={[]} preservationCases={[]} notes={[]} />);
    expect(screen.queryByRole("button", { name: /新增程序|删除程序/ })).toBeNull();
    unmount();
    const props = { matterId: "m", status: "ARCHIVED" as const, canArchive: false, canExportBundle: true };
    const { rerender } = render(<LifecycleActions {...props} />);
    expect(screen.queryByRole("link", { name: /导出 ZIP/ })).toBeNull();
    rerender(<LifecycleActions {...props} canExportArchive />);
    expect(screen.getByRole("link", { name: /导出 ZIP/ })).toHaveAttribute("href", "/api/archive/m/export");
  });

  it("由沟通添加期限只预填依据，不将当天当作截止日", async () => {
    const { AddDeadlineDialog } = await vi.importActual<typeof import("@/app/(app)/matters/[id]/_components/procedure-forms")>(
      "@/app/(app)/matters/[id]/_components/procedure-forms"
    );
    const basis = "2026-09-08 14:00 · 法院联系 · 书记员";
    const id = "c123456789012345678901234";
    render(<AddDeadlineDialog open initialBasis={basis} onOpenChange={vi.fn()} procedures={[{ id, label: "一审" }]} defaultProcedureId={id} />);
    const dialog = screen.getByRole("dialog", { name: "添加期限" });
    await waitFor(() => expect(within(dialog).getByDisplayValue(basis)).toBeInTheDocument());
    expect(dialog.querySelector('[name="dueAt"]')).toHaveValue("");
    fireEvent.click(within(dialog).getByRole("button", { name: "添加期限" }));
    expect(await screen.findByText("请选择到期日")).toBeInTheDocument();
  });

  it("审批显示空态、本人待办及可展开的历史，并链接对应审批单", () => {
    const { rerender } = render(<MatterApprovals rows={[]} />);
    expect(screen.getByText("暂无可见的审批事项")).toBeVisible();
    const item: MatterApproval = {
      id: "s1", action: "SEAL_APPROVE", title: "委托手续", requester: "经办人",
      submittedAt: new Date("2026-09-01T00:00:00Z"), task: "stamp", pending: true, mine: false,
      detail: null, status: "WAITING_STAMP", refile: false
    };
    rerender(<MatterApprovals rows={[item, ...[1, 2, 3, 4].map(n => ({
      ...item, action: "REIMBURSE_APPROVE" as const, id: "r" + n, title: "交通费" + n,
      status: "POSTED", pending: false, task: null
    }))]} />);
    expect(screen.getByText("1 项进行中")).toBeVisible();
    expect(screen.getByRole("link", { name: /待我盖章/ })).toHaveAttribute("href", "/approvals?type=SEAL_APPROVE&id=s1");
    expect(screen.getByText("交通费4")).not.toBeVisible();
    fireEvent.click(screen.getByText("其余 1 项审批"));
    expect(screen.getByRole("link", { name: /交通费4/ })).toHaveAttribute("href", "/approvals/reimbursements/r4");
  });

  it("用印筛选保留已盖章记录，仅关联可见的盖章件", () => {
    const doc = { id: "doc1", name: "委托书.pdf", createdAt: new Date(), size: null };
    const rows: MatterApproval[] = [
      { id: "s1", action: "SEAL_APPROVE", status: "STAMPED", title: "委托书", requester: "经办人",
        submittedAt: new Date(), task: null, pending: false, mine: false, detail: null, refile: false },
      { id: "r2", action: "REIMBURSE_APPROVE", status: "PENDING", title: "差旅费", requester: "经办人",
        submittedAt: new Date(), task: "approve", pending: true, mine: false, detail: null, refile: false }
    ];
    const props = { full: true, rows, seals: [{ id: "s1", code: "S-1", documentTitle: "委托书",
      status: "STAMPED", createdAt: new Date(), draftDoc: { ...doc, id: "draft" }, stampedDoc: doc }] };
    const { rerender } = render(<MatterApprovals {...props} />);
    expect(screen.queryByRole("link", { name: /盖章件/ })).toBeNull();
    rerender(<MatterApprovals {...props} documents={[{ ...doc, category: "CONTRACT", mimeType: "application/pdf",
      sourceParty: null, sourceOrigin: null, version: 1, ocrStatus: null }]} />);
    fireEvent.click(screen.getByRole("button", { name: "用印" }));
    expect(screen.queryByText("差旅费")).toBeNull();
    expect(screen.getByRole("link", { name: /盖章件/ })).toHaveAttribute("href", "/api/documents/doc1/download?inline=1");
    fireEvent.click(screen.getByRole("button", { name: /进行中/ }));
    expect(screen.getByText("差旅费")).toBeVisible();
    expect(screen.queryByRole("link", { name: /盖章件/ })).toBeNull();
  });

  it("多程序案件不把全案原被告地位当作本程序的登记", async () => {
    const { MatterArchive } = await vi.importActual<typeof import("@/app/(app)/matters/[id]/_components/matter-archive")>(
      "@/app/(app)/matters/[id]/_components/matter-archive"
    );
    const matter = makeBaseMatter();
    const props = { matter: matter as never, parties: matter.parties as never, customValues: {}, customFieldDefs: [],
      canEdit: false, canManageRelated: false, onEdit: vi.fn() };
    const { rerender } = render(<MatterArchive {...props} currentProcedure={matter.procedures[1] as never} />);
    expect(screen.queryByText("原告")).toBeNull();
    expect(screen.queryByText("被告")).toBeNull();
    rerender(<MatterArchive {...props} currentProcedure={{...matter.procedures[0],
      procedureParties: [{ partyId: "p1", ordinal: 0, standing: "PLAINTIFF" }]} as never} />);
    expect(within(screen.getByRole("region", { name: "当事人" })).getByText("原告")).toBeVisible();
  });

  it("只读档案与全案节点共存，定位不开放财务和用印", () => {
    render(<ReadOnlyDossier categoryKind="litigation" nodes={[]} followups={[]} hot={false}
      procedures={[]} archive="登记信息" work="全案时限" team="只读团队" />);
    const jump = screen.getByRole("combobox", { name: "案内定位" });
    expect(within(jump).getAllByRole("option").map(o => o.textContent)).toEqual(["案内定位", "案件档案", "全案节点", "跟进记录"]);
    fireEvent.change(jump, { target: { value: "work" } });
    expect(screen.getByText("全案时限")).toBeVisible();
    expect(screen.getByText("登记信息")).toBeVisible();
    expect(screen.queryByText("审批与用印")).toBeNull();
    expect(screen.queryByText("委托与财务")).toBeNull();
  });

  it("只读页右侧聚焦静态主档，案内搜索可直接定位超过首屏的法院沟通记录", async () => {
    const event = { at: new Date(), body: null, meta: "主办" };
    const followups = [
      ...Array.from({ length: 10 }, (_, i) => ({ ...event, key: "event-" + i, kind: "system" as const, title: "系统更新" })),
      { ...event, key: "note-1", kind: "court" as const, title: "联系承办法官" }
    ];
    const { container } = render(<ReadOnlyDossier categoryKind="litigation" nodes={[]} followups={followups} hot={false}
      procedures={[]} archive="登记信息" work="全案时限" team="只读团队" />);
    const rail = container.querySelector(".dos-rail");
    expect(rail).not.toContainElement(screen.queryByRole("region", { name: "近期重要时限" }));
    expect(rail).not.toContainElement(screen.queryByRole("region", { name: "最近沟通" }));
    fireEvent.click(screen.getByRole("button", { name: "案内搜索" }));
    fireEvent.change(screen.getByRole("textbox", { name: "检索本案" }), { target: { value: "联系承办法官" } });
    fireEvent.click(screen.getByRole("button", { name: /联系承办法官/ }));
    await waitFor(() => expect(screen.getByRole("article")).toHaveFocus());
    expect(screen.getByRole("article")).toHaveTextContent("联系承办法官");
  });

  it("未结案的归档入口要求证明和小结，上传成功后以文件 ID 结案并进入归档", async () => {
    render(<LifecycleActions matterId="m1" status="IN_PROGRESS" canArchive canUpload />);
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "判决已生效" } });
    const submit = screen.getByRole("button", { name: "确认结案并继续" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("上传结案证明"), {
      target: { files: [new File(["demo"], "判决书.pdf", { type: "application/pdf" })] }
    });
    fireEvent.click(submit);
    expect(await screen.findByText("归档材料清单")).toBeInTheDocument();
    expect(closeMatter).toHaveBeenCalledWith({ id: "m1", summary: "判决已生效", proofDocumentId: "uploaded" });
  });

  it("证明已上传但结案失败时保留文件，重试不重复上传", async () => {
    vi.mocked(uploadDocument).mockClear();
    vi.mocked(closeMatter).mockRejectedValueOnce(new Error("案件状态已变化"));
    render(<LifecycleActions matterId="m1" status="IN_PROGRESS" canArchive canUpload />);
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "解除委托" } });
    fireEvent.change(screen.getByLabelText("上传结案证明"), {
      target: { files: [new File(["demo"], "解除委托协议.pdf", { type: "application/pdf" })] }
    });
    const submit = screen.getByRole("button", { name: "确认结案并继续" });
    fireEvent.click(submit);
    expect(await screen.findByLabelText("选择已有结案证明")).toHaveDisplayValue("解除委托协议.pdf");
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByText("归档材料清单")).toBeInTheDocument();
    expect(uploadDocument).toHaveBeenCalledTimes(1);
    expect(closeMatter).toHaveBeenLastCalledWith({ id: "m1", summary: "解除委托", proofDocumentId: "uploaded" });
  });

  it("已结案可直接进入归档，不重复结案", () => {
    render(<LifecycleActions matterId="m2" status="CLOSED" canArchive />);
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    expect(screen.getByText("归档材料清单")).toBeInTheDocument();
    expect(screen.queryByText("归档前请先结案")).toBeNull();
  });

  it("记录筛选与条目分类一致，筛选快递时隐藏送达明细和法院沟通", () => {
    const items = (["express", "court", "service"] as const).map(kind => ({
      kind, key: kind, at: new Date(), title: kind, body: null, meta: "记录人"
    }));
    const props = { items, onFilterChange: vi.fn(), tools: { servicePanel: <div>送达明细</div> } };
    const { rerender } = render(<FollowupLog {...props} filter="express" />);
    expect(screen.getByLabelText("筛选记录")).toHaveTextContent("快递收发");
    expect(screen.getByRole("article")).toHaveTextContent("快递收发");
    expect(screen.getByText("送达明细")).not.toBeVisible();
    rerender(<FollowupLog {...props} filter="court" />);
    expect(screen.getByRole("article")).toHaveTextContent("法院沟通");
    rerender(<FollowupLog {...props} filter="service" />);
    expect(screen.getByRole("article")).toHaveTextContent("送达与提交");
    expect(screen.getByText("送达明细")).toBeVisible();
  });

  it("记录默认显示沟通、签收和快递，只读时不出现写入入口", () => {
    const common = { at: new Date("2026-09-03T08:00:00Z"), meta: "主办律师" };
    render(<FollowupLog filter="records" onFilterChange={vi.fn()} tools={{}} items={[
      { ...common, key: "event-1", kind: "system", title: "更新案件", body: null },
      { ...common, key: "note-1", kind: "court", title: "法院联系", body: "核对时间" },
      { ...common, key: "note-2", kind: "talk", title: "电话沟通", body: "客户回访" },
      { ...common, key: "express-1", kind: "express", title: "寄出资料", body: null },
      { ...common, key: "event-2", kind: "service", title: "登记文书送达", body: null }
    ]} />);
    expect(screen.queryByText("更新案件")).toBeNull();
    for (const value of ["核对时间", "客户回访", "寄出资料", "登记文书送达"]) {
      expect(screen.getByText(value)).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: /新增记录|据此新增期限|登记送达/ })).toBeNull();
  });

  it("试排版将基本信息与时限放在主栏，切换跟进记录后保留所选程序及侧栏", () => {
    const { container } = render(
      <MatterDetailTabs
        previewLayout
        matter={makeBaseMatter() as never}
        finance={{
          ...emptyFinance,
          ledgerReady: true,
          stats: { ...emptyFinance.stats, receivable: 100000, allocated: 60000, received: 80000, outstanding: 40000 }
        }}
        userOptions={[]}
        documents={[{
          id: "signed", category: "CONTRACT", name: "委托合同.pdf", mimeType: "application/pdf",
          createdAt: new Date(), sourceParty: null, sourceOrigin: null, version: 1, ocrStatus: null
        }]}
        folders={[]}
        templates={[]}
        colleagues={[]}
        currentUserRole="PRINCIPAL_LAWYER"
        canAssociateThisMatter
        canLeadThisMatter
        canOwnThisMatter
        sealContracts={[]}
        expresses={[]}
        latestArchive={null}
        customFieldDefs={[]}
        preservationCases={[]}
        notes={[]}
      />
    );
    const main = container.querySelector(".dos-main");
    const rail = container.querySelector(".dos-rail");
    expect(main).toContainElement(screen.getByTestId("matter-archive"));
    expect(main).toContainElement(screen.getByTestId("matter-nodes"));
    expect(screen.queryByTestId("unified-formalities")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /一审/ }));
    fireEvent.click(screen.getByRole("button", { name: /跟进记录/ }));
    expect(main).toContainElement(screen.getByRole("region", { name: "跟进记录" }));
    expect(screen.queryByTestId("matter-nodes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /重要时限/ }));
    expect(screen.getByTestId("matter-archive")).toHaveAttribute("data-proc", "proc_1");
    // 回款比例沿用已分配 / 应收，不能用实收或合同额替代。
    expect(rail).toContainElement(screen.getByRole("img", { name: "回款率 60%" }));
    const file = within(screen.getByRole("region", { name: "财务" })).getByRole("link", { name: /委托合同.pdf/ });
    expect(file).toHaveTextContent("PDF");
    expect(file).toHaveAttribute("href", "/api/documents/signed/download?inline=1");
    expect(file).not.toHaveTextContent("已签署");
    expect(rail?.querySelector("#conflict-review")).toBeNull();
    expect(rail).toContainElement(screen.getByTestId("team-rail"));
    for (const name of ["财务", "审批", "快递收发"]) {
      expect(rail).toContainElement(screen.getByRole("region", { name }));
    }
  });

  it("一页式程序切换与区块定位联动，保留近期业务入口且不恢复办案环节", () => {
    render(
      <MatterDetailTabs
        matter={makeBaseMatter() as never}
        finance={emptyFinance}
        userOptions={[]}
        documents={[]}
        folders={[]}
        templates={[]}
        colleagues={[]}
        currentUserRole="PRINCIPAL_LAWYER"
        canAssociateThisMatter={true}
        canLeadThisMatter={true}
        canOwnThisMatter={true}
        sealContracts={[]}
        expresses={[{ id: "e1", trackingNo: "SF1234", purpose: "测试", direction: "INBOUND", createdAt: new Date(), lastUpdateAt: null, lastState: null, companyCode: null }]}
        latestArchive={null}
        customFieldDefs={[]}
        preservationCases={[]}
        notes={["PHONE", "COURT", "WECHAT", "MEETING"].map((channel, index) => ({
          id: String(index), channel, withWhom: null, occurredAt: new Date(2026, 8, 8 - index, 12),
          content: `沟通记录${index}`, author: { name: "主办律师" }
        }))}
        headerExtraActions={<button type="button">只读授权</button>}
      />
    );

    const head = screen.getByRole("region", { name: "案卷头" });
    expect(head.hasAttribute("data-spine")).toBe(false);

    // 原版程序卡位于案卷头下沿
    const procStrip = screen.getByRole("region", { name: "程序" });
    expect(head.contains(procStrip)).toBe(false);

    // 核心身份、当事人与操作入口完整保留，页头提供快捷办理聚合面板，申请用印归位至审批与用印模块
    expect(screen.getByRole("link", { name: /案件列表/ })).toBeInTheDocument();
    expect(screen.getByText("DEMO-WORKFLOW-10")).toBeInTheDocument();
    expect(screen.getByText("所内 2026-行-010")).toBeInTheDocument();
    expect(screen.getByText("演示·临港智造行业协会（虚构）")).toBeInTheDocument();
    expect(screen.getByText("演示·某区市场监督管理局（虚构）")).toBeInTheDocument();
    expect(within(head).getByRole("button", { name: "快捷办理" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "只读授权" })).toBeInTheDocument();
    const approvalsRegion = screen.getByRole("region", { name: "审批与用印" });
    expect(within(approvalsRegion).getByRole("button", { name: "申请用印" })).toBeInTheDocument();

    const views = screen.getByRole("combobox", { name: "案内定位" });
    expect(within(views).getAllByRole("option").map(o => o.textContent)).toEqual([
      "案内定位", "案件档案", "全案节点", "手续与卷宗", "委托与财务", "跟进记录", "审批与用印"
    ]);
    expect(screen.getByTestId("matter-nodes")).toBeVisible();
    const rail = screen.getByTestId("team-rail").closest(".dos-rail");
    expect(screen.queryByRole("region", { name: "近期重要时限" })).toBeNull();
    expect(screen.queryByRole("region", { name: "最近沟通" })).toBeNull();
    expect(rail?.querySelector("#conflict-review")).toBeNull();
    expect(screen.queryByRole("region", { name: "归档与责任交接" })).toBeNull();
    expect(screen.queryByRole("region", { name: "委托" })).toBeNull();
    expect(screen.queryByText(/环节|办案进程/)).toBeNull();
    expect(screen.getByTestId("matter-archive")).toHaveAttribute("data-proc", "proc_2");
    fireEvent.change(views, { target: { value: "finance" } });
    expect(screen.getByRole("region", { name: "收费概览" })).toBeVisible();
    expect(screen.getByRole("region", { name: "财务" })).toBeVisible();
    fireEvent.change(views, { target: { value: "approvals" } });
    expect(screen.getByRole("region", { name: "审批与用印" })).toBeVisible();
    fireEvent.change(views, { target: { value: "work" } });
    expect(screen.getByTestId("matter-nodes")).toBeInTheDocument();
    expect(screen.getByTestId("unified-formalities")).toBeInTheDocument();
    const log = screen.getByRole("region", { name: "记录" });
    expect(within(log).getByRole("button", { name: "记录沟通" })).toBeInTheDocument();
    expect(within(log).getByRole("button", { name: "文书送达" })).toBeInTheDocument();
    expect(log.closest(".dos-main")).toContainElement(screen.getByTestId("matter-nodes"));
    expect(within(log).getByText("法院联系")).toBeInTheDocument();
    expect(within(log).getByText("沟通记录3")).toBeInTheDocument();
    fireEvent.click(within(log).getAllByRole("button", { name: "据此新增期限" })[0]);
    expect(screen.getByTestId("basis")).toHaveTextContent(/2026-09-08 .*电话沟通/);
    fireEvent.click(within(log).getByRole("button", { name: "登记送达" }));
    expect(screen.getByTestId("source-express")).toHaveTextContent("SF1234");

    expect(procStrip.textContent).toContain("（2026）沪0105民初1234号");
    expect(procStrip.textContent).toContain("沪府复〔2026〕89号");
    expect(procStrip.textContent).toContain("上海市黄浦区人民法院");
    fireEvent.click(screen.getByRole("tab", { name: /一审/ }));
    expect(location.search).toContain("view=work");
    expect(screen.getByTestId("matter-nodes")).toBeVisible();
    fireEvent.change(views, { target: { value: "archive" } });
    expect(screen.getByTestId("matter-archive").getAttribute("data-proc")).toBe("proc_1");

    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    expect(screen.getByRole("dialog", { name: "归档前请先结案" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认结案并继续" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    // 点击「+ 新增程序」打开新增程序抽屉
    fireEvent.click(screen.getByRole("button", { name: /新增程序/ }));
    expect(screen.getByTestId("add-proc-sheet")).toBeInTheDocument();

  });

  it("逾期与归档态均不渲染左侧状态色条，逾期胶囊保留，归档态隐藏申请用印与新增程序", () => {
    const pastDue = new Date("2020-01-01T00:00:00.000Z");
    const overdueMatter = makeBaseMatter({
      status: "ON_HOLD",
      procedures: [
        {
          id: "proc_overdue",
          matterId: "m_opt_a",
          type: "ADMIN_RECONSIDERATION",
          customLabel: "行政复议",
          engagement: "ENGAGED",
          status: "IN_PROGRESS",
          order: 1,
          caseNumber: "沪府复〔2026〕89号",
          handlingAgency: "上海市人民政府（虚构）",
          presidingJudge: null,
          presidingJudgeContact: null,
          judgeAssistant: null,
          judgeAssistantContact: null,
          acceptedAt: pastDue,
          deadlines: [{ id: "d1", title: "复议期限", dueAt: pastDue, completed: false }],
          hearings: [],
            procedureParties: []
        }
      ]
    });

    const { rerender } = render(
      <MatterDetailTabs
        matter={overdueMatter as never}
        finance={emptyFinance}
        userOptions={[]}
        documents={[]}
        folders={[]}
        templates={[]}
        colleagues={[]}
        currentUserRole="PRINCIPAL_LAWYER"
        canAssociateThisMatter={true}
        canLeadThisMatter={true}
        canOwnThisMatter={true}
        sealContracts={[]}
        expresses={[]}
        latestArchive={null}
        customFieldDefs={[]}
        preservationCases={[]}
        notes={[]}
      />
    );

    expect(screen.getByRole("region", { name: "案卷头" }).hasAttribute("data-spine")).toBe(false);
    expect(screen.getByText("1 项逾期")).toBeInTheDocument();

    const archivedMatter = makeBaseMatter({ status: "ARCHIVED" });
    rerender(
      <MatterDetailTabs
        matter={archivedMatter as never}
        finance={emptyFinance}
        userOptions={[]}
        documents={[]}
        folders={[]}
        templates={[]}
        colleagues={[]}
        currentUserRole="PRINCIPAL_LAWYER"
        canAssociateThisMatter={true}
        canLeadThisMatter={true}
        canOwnThisMatter={true}
        sealContracts={[]}
        expresses={[]}
        latestArchive={{ id: "a1", archiveNo: "GD-001", status: "APPROVED", reviewedAt: new Date(), reviewNote: null, archivedBy: "叶森", missingItems: [] }}
        customFieldDefs={[]}
        preservationCases={[]}
        notes={[]}
      />
    );

    expect(screen.getByRole("region", { name: "案卷头" }).hasAttribute("data-spine")).toBe(false);
    expect(screen.queryByRole("button", { name: "快捷办理" })).toBeNull();
    expect(screen.queryByRole("button", { name: "申请用印" })).toBeNull();
    expect(screen.queryByRole("button", { name: /新增程序/ })).toBeNull();
  });

  it("案件档案突出显示并常驻法官/书记员行，当事人支持客户档案跳转与折叠联系槽位", async () => {
    const { MatterArchive } = await vi.importActual<typeof import("@/app/(app)/matters/[id]/_components/matter-archive")>(
      "@/app/(app)/matters/[id]/_components/matter-archive"
    );
    const base = makeBaseMatter({
      category: "CIVIL_COMMERCIAL",
      procedures: [
        {
          ...makeBaseMatter().procedures[0]!,
          presidingJudge: "吴法官",
          presidingJudgeContact: "021-63288101",
          judgeAssistant: null,
          judgeAssistantContact: null
        }
      ],
      parties: [
        {
          ...makeBaseMatter().parties[0]!,
          contactName: "阮秘书长",
          phone: "13800001122",
          address: "上海市浦东新区临港大道 100 号"
        },
        makeBaseMatter().parties[1]!
      ]
    });

    render(
      <MatterArchive
        matter={base as never}
        currentProcedure={base.procedures[0] as never}
        parties={base.parties as never}
        customFieldDefs={[]}
        customValues={{}}
        canEdit={true}
        canManageRelated={false}
        onEdit={vi.fn()}
      />
    );

    const archiveRegion = screen.getByRole("region", { name: "案件信息" });
    expect(archiveRegion).toHaveClass("dos-facts-highlight");
    expect(within(archiveRegion).getByText("主审法官")).toBeInTheDocument();
    expect(within(archiveRegion).getByText("021-63288101")).toBeInTheDocument();
    expect(within(archiveRegion).getByText("书记员")).toBeInTheDocument();
    expect(within(archiveRegion).getByText("是否反诉")).toBeInTheDocument();

    const partyRegion = screen.getByRole("region", { name: "当事人" });
    const clientLinks = within(partyRegion).getAllByRole("link", { name: /临港智造行业协会|客户档案/ });
    expect(clientLinks.length).toBeGreaterThanOrEqual(2);
    expect(clientLinks[0]).toHaveAttribute("href", "/clients/c1");

    // 默认折叠，点击展开后显示联系人、联系方式、地址三个固定槽位
    expect(within(partyRegion).queryByText("上海市浦东新区临港大道 100 号")).toBeNull();
    fireEvent.click(within(partyRegion).getByRole("button", { name: /联系与地址 ▸/ }));
    expect(within(partyRegion).getByText("阮秘书长")).toBeInTheDocument();
    expect(within(partyRegion).getByText("13800001122")).toBeInTheDocument();
    expect(within(partyRegion).getByText("上海市浦东新区临港大道 100 号")).toBeInTheDocument();

    // 未填联系信息的当事人同样有固定展开位置并明示「未登记」
    fireEvent.click(within(partyRegion).getByRole("button", { name: /联系与地址（待补）/ }));
    expect(within(partyRegion).getAllByText("未登记").length).toBeGreaterThanOrEqual(3);
  });
});
