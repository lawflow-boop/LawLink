import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IdentityForm } from "@/components/users/identity-form";
import { ChangePasswordForm } from "@/app/(app)/settings/profile/_components/change-password-form";
import { bindMyIdentity } from "@/server/users/profile-actions";
import { changeMyPassword } from "@/server/users/actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/server/users/actions", () => ({ changeMyPassword: vi.fn() }));
vi.mock("@/server/users/profile-actions", () => ({
  getProfileIdentity: async () => ({ number: null, photos: [] }),
  bindMyIdentity: vi.fn(),
}));
vi.mock("@/server/identity-documents/actions", () => ({ correctUserIdentityWithPhotos: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("证件选择、取消按钮和输入法确认不会调用证件登记", async () => {
  render(<IdentityForm />);
  fireEvent.click(await screen.findByRole("button", { name: "登记" }));
  fireEvent.keyDown(screen.getByLabelText("证件号码"), { key: "Enter", isComposing: true });
  fireEvent.keyDown(screen.getByRole("button", { name: "取消" }), { key: "Enter" });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "证件类型" }), { key: "Enter" });
  expect(bindMyIdentity).not.toHaveBeenCalled();
});

it("空密码在本地阻止提交，校验提示关联对应输入框", async () => {
  render(<ChangePasswordForm />);
  fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
  await screen.findByText("请输入当前密码");
  expect(screen.getByLabelText("当前密码")).toHaveAccessibleDescription("请输入当前密码");
  expect(screen.getByLabelText("新密码（至少 8 位）")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("确认新密码")).toBeVisible();
  expect(changeMyPassword).not.toHaveBeenCalled();
});
