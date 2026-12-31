// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RegistrationWorkspace } from "@/app/(app)/finance/reconciliation/_components/registration-workspace";
import { TeamEditorDialog } from "@/app/(app)/matters/[id]/_components/team-editor-dialog";

const { push, save, register } = vi.hoisted(() => ({
  push: vi.fn(), save: vi.fn(), register: vi.fn(async () => ({ ok: true }))
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("@/server/matters/actions", () => ({ saveMatterDetails: save }));
vi.mock("@/server/finance/ledger-actions", () => ({ registerReceipt: register }));
vi.mock("@/app/(app)/matters/_components/cause-combobox", () => ({ CauseCombobox: () => null }));
vi.mock("@/app/(app)/matters/[id]/_components/court-contact-input", () => ({ CourtContactInput: () => null }));
vi.mock("@/app/(app)/intakes/_components/jurisdiction-select", () => ({ JurisdictionSelect: () => null }));

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.clearAllMocks();
});

const data = {
  ready: true, matters: [{ id: "m1", internalCode: "DEMO", title: "演示", status: "IN_PROGRESS" }],
  invoices: [], pending: [], billings: [], receivables: []
};
const returnHref = "/matters/DEMO?view=finance&procedure=p1";
const receipt = <RegistrationWorkspace data={data as never} canWrite canConfirm={false}
  selectedMatterId="m1" fromMatter returnHref={returnHref} />;

it("登记实收直达本案，保存后回原程序；刷新不二次弹窗", async () => {
  history.replaceState(null, "", "/finance/reconciliation?matterId=m1&from=matter&action=receipt");
  const { unmount } = render(receipt);
  const dialog = within(await screen.findByRole("dialog", { name: "登记实收" }));
  expect(dialog.getByText("案件（案件入口锁定）")).toBeVisible();
  expect(location.search).not.toContain("action");
  fireEvent.change(dialog.getByLabelText(/本次实收/), { target: { value: "100" } });
  fireEvent.click(dialog.getByRole("button", { name: "确认保存" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith(returnHref));
  expect(register).toHaveBeenCalledWith(expect.objectContaining({ matterId: "m1", amount: "100" }));
  unmount();
  render(receipt);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("只读、无匹配案件或无收款权限时不自动打开登记", () => {
  for (const variant of [{ canWrite: false }, { data: { ...data, matters: [] } },
    { data: { ...data, matters: [{ id: "m1", status: "ARCHIVED" }] } }]) {
    history.replaceState(null, "", "/finance/reconciliation?matterId=m1&from=matter&action=receipt");
    const { unmount } = render(<RegistrationWorkspace data={(variant.data ?? data) as never}
      canWrite={variant.canWrite ?? true} canConfirm={false} selectedMatterId="m1" fromMatter returnHref={returnHref} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "登记实收" })).toBeNull();
    unmount();
  }
});

it("只改案名不提交团队或程序，主办变更引导交接", async () => {
  const props = {
    open: true, onOpenChange: vi.fn(), matterId: "m1", currentOwnerId: "u1",
    matterMeta: { category: "CIVIL_COMMERCIAL", title: "测试案件", claimAmount: null },
    parties: [], currentMembers: [{ userId: "u1", role: "LEAD", name: "甲" }],
    currentProcedure: { id: "p1", type: "FIRST_INSTANCE", procedureParties: [] },
    userOptions: [{ id: "u1", name: "甲", role: "LAWYER" }],
    canEditMatterInfo: true, canManageTeam: true, canManageProcedure: true
  } as unknown as React.ComponentProps<typeof TeamEditorDialog>;
  const { rerender } = render(<TeamEditorDialog {...props} />);
  expect(screen.getByRole("link", { name: /更换主办/ })).toHaveAttribute("href", "/schedule#handover");
  fireEvent.change(screen.getByDisplayValue("测试案件"), { target: { value: "改名" } });
  rerender(<TeamEditorDialog {...props} matterMeta={{ ...props.matterMeta }} />);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledWith({ basic: expect.objectContaining({ id: "m1", title: "改名" }) });
});
