import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const { save, saveSelfConfirm, refresh } = vi.hoisted(() => ({
  save: vi.fn().mockResolvedValue(undefined),
  saveSelfConfirm: vi.fn().mockResolvedValue(undefined),
  refresh: vi.fn()
}));
vi.mock("@/components/patterns/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/server/approval-permissions/actions", () => ({ saveApprovalSettings: save, savePermissionGroup: vi.fn(), saveSealPurpose: vi.fn() }));
vi.mock("@/server/approval-permissions/self-confirm-actions", () => ({ saveSelfConfirmListAdmin: saveSelfConfirm }));
import { PermissionAdministration } from "@/app/(admin)/admin/approval-permissions/permissions-view";
import { SelfConfirmCard } from "@/app/(admin)/admin/approval-permissions/_components/self-confirm-card";
afterEach(cleanup);
describe("事项审批设置页面", () => {
  it("直接按事项授权，只保存本人审批设置，不提供旧角色切换入口且不含法定代表人章旧文案", async () => {
    render(<PermissionAdministration data={{ groups: [], purposes: [], users: [], settings: { enabled: true, allowSelfApproval: false } }} />);
    expect(screen.getByRole("heading", { name: "按事项授权" })).toBeVisible();
    expect(screen.queryByText(/旧角色|启用新规则|准备启用|法定代表人章/)).not.toBeInTheDocument();
    expect(screen.getByText(/系统超级管理员也必须加入相应权限组/)).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox", { name: /允许审批本人申请/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存本人审批设置" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ allowSelfApproval: true }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it("自确认清单卡片正确回显已勾选状态、收案禁用且文案不含法定代表人章", async () => {
    render(<SelfConfirmCard initialItems={[{action:"DOCUMENT_APPROVE",categories:["CRIMINAL"]}]} />);
    expect(screen.queryByText(/法定代表人章|非法人章/)).not.toBeInTheDocument();
    const docBox = screen.getByRole("checkbox", { name: /文书送审/ });
    const sealBox = screen.getByRole("checkbox", { name: /用章申请/ });
    const intakeBox = screen.getByRole("checkbox", { name: /收案审批/ });
    expect(docBox).toBeChecked();
    expect(sealBox).not.toBeChecked();
    expect(intakeBox).not.toBeChecked();
    expect(intakeBox).toBeDisabled();

    fireEvent.click(sealBox);
    expect(saveSelfConfirm).not.toHaveBeenCalled();
    expect(screen.getByText(/保存后适用于.*主任章/)).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox", {name: "律师事务所公章"}));
    saveSelfConfirm.mockResolvedValueOnce([{action:"DOCUMENT_APPROVE",categories:["CRIMINAL"]},{action:"SEAL_APPROVE",sealTypes:["OFFICIAL_SEAL"]}]);
    fireEvent.click(screen.getByRole("button", {name:"保存范围"}));
    await waitFor(() => expect(saveSelfConfirm).toHaveBeenCalledWith({
      action:"SEAL_APPROVE", before:null, after:{categories:[],sealTypes:["OFFICIAL_SEAL"]}
    }));
    await waitFor(() => expect(sealBox).toBeChecked());
    expect(screen.getByText("刑事诉讼")).toBeVisible();
  });
});
